import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCountly } from '../../src/index.js';
import { consent } from '../../src/plugins/consent.js';
import { events } from '../../src/plugins/events.js';
import { serverConfig } from '../../src/plugins/server-config.js';
import { sessions } from '../../src/plugins/sessions.js';
import { users } from '../../src/plugins/users.js';
import { views } from '../../src/plugins/views.js';
import { installBrowser, MemStorage } from './fake-browser.js';

const cfg = { app_key: 'APP', url: 'https://countly.test', event_flush_ms: 100, device_id: 'old' };

beforeEach(() => {
  vi.useFakeTimers({ now: 1_796_949_000_000 });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Sent = { params: Record<string, string> };
const kind = (p: Record<string, string>) =>
  p.begin_session
    ? 'begin'
    : p.end_session
      ? 'end'
      : p.session_duration
        ? 'duration'
        : p.events
          ? `events:${JSON.parse(p.events)
              .map((e: { key: string }) => e.key)
              .join(',')}`
          : p.old_device_id
            ? `merge:${p.old_device_id}`
            : p.consent
              ? 'consent'
              : p.user_details
                ? 'user'
                : 'other';
/** `kind@device_id` per request sent. */
const trail = (sent: Sent[]) => sent.map((s) => `${kind(s.params)}@${s.params.device_id}`);

describe('changeDeviceId', () => {
  it('with merge: earlier data keeps the old id, then one old_device_id request under the new id, even without consent', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [consent(), events()] });
    await c.ready;
    c.consent.add('events');
    await vi.advanceTimersByTimeAsync(1_100);
    c.events.add({ key: 'before' });
    c.consent.remove('events');
    await c.changeDeviceId('u42', { merge: true });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(trail(b.sent)).toEqual(['consent@old', 'events:before@old', 'merge:old@u42', 'consent@u42']);
    expect(b.sent[2].params.t).toBe('0');
    expect(c.deviceId()).toBe('u42');
    expect(b.localStorage.getItem('cly/APP/id')).toBe('0 u42');
  });

  it('without merge: the old user is wrapped up under the old id, consent is cleared, the session begins again once allowed', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [consent(), sessions(), events()] });
    await c.ready;
    c.consent.add(['sessions', 'events']);
    await vi.advanceTimersByTimeAsync(2_000);
    c.events.add({ key: 'pending' });
    await c.changeDeviceId('u42');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(trail(b.sent)).toEqual(['begin@old', 'consent@old', 'events:pending@old', 'end@old']);
    expect(c.consent.has('sessions')).toBe(false);

    c.consent.add('sessions');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(trail(b.sent).slice(4)).toEqual(['begin@u42', 'consent@u42']);
  });

  it('a change made in another tab is adopted after this tab sends its batched events under the old id', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [events()] });
    await c.ready;
    c.events.add({ key: 'mine' });
    b.otherTabWrites('cly/APP/id', '0 elsewhere');
    c.events.add({ key: 'after' });
    await vi.advanceTimersByTimeAsync(500);
    expect(trail(b.sent)).toEqual(['events:mine@old', 'events:after@elsewhere']);
    expect(c.deviceId()).toBe('elsewhere');
  });

  it('ignores an empty or unchanged id', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [events()] });
    await c.ready;
    await c.changeDeviceId('  ');
    await c.changeDeviceId('old', { merge: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(b.sent).toEqual([]);
    expect(c.deviceId()).toBe('old');
  });
});

describe('views', () => {
  const viewEvents = (b: ReturnType<typeof installBrowser>) =>
    b.events().filter((e) => e.key === '[CLY]_view') as Array<{
      id: string;
      pvid?: string;
      dur?: number;
      segmentation: Record<string, unknown>;
    }>;

  it('sends a view, then its visible duration under the same id when the next view starts', async () => {
    const b = installBrowser({ path: '/home', referrer: 'https://search.test/q' });
    const c = createCountly({ ...cfg, features: [views()] });
    await c.ready;
    c.views.track(undefined, { plan: 'pro', name: 'not-this' });
    await vi.advanceTimersByTimeAsync(5_000);
    b.hide();
    await vi.advanceTimersByTimeAsync(60_000);
    b.show();
    await vi.advanceTimersByTimeAsync(3_000);
    c.views.track('/cart');
    await vi.advanceTimersByTimeAsync(500);

    const [first, part1, part2, second] = viewEvents(b);
    expect(first.segmentation).toEqual({
      plan: 'pro',
      name: '/home',
      visit: 1,
      view: '/home',
      domain: 'shop.test',
      start: 1,
      referrer: 'https://search.test/q',
    });
    expect(first.pvid).toBeUndefined();
    // Hiding reports the 5 s so far; the hidden minute never counts.
    expect([part1, part2].map((e) => [e.id, e.dur, e.segmentation])).toEqual([
      [first.id, 5, { name: '/home' }],
      [first.id, 3, { name: '/home' }],
    ]);
    expect(second.segmentation).toMatchObject({ name: '/cart', visit: 1 });
    expect(second.segmentation.start).toBeUndefined();
    expect(second.pvid).toBe(first.id);
    expect(second.id).not.toBe(first.id);
  });

  it('starts a new visit after visit_timeout without views, or after a session begins', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [sessions({ cookie_timeout: 1 }), views({ visit_timeout: 30 })] });
    await c.ready;
    await vi.advanceTimersByTimeAsync(1_000);
    c.views.track('a'); // first ever: start
    c.views.track('b'); // same visit
    c.sessions.end();
    await vi.advanceTimersByTimeAsync(1_000);
    c.sessions.begin();
    await vi.advanceTimersByTimeAsync(1_000);
    c.views.track('c'); // after a new session: start
    vi.setSystemTime(Date.now() + 31 * 60_000);
    c.views.track('d'); // after 31 min without a view: start
    await vi.advanceTimersByTimeAsync(500);
    const starts = viewEvents(b)
      .filter((e) => e.dur === undefined)
      .map((e) => [e.segmentation.name, e.segmentation.start ?? 0]);
    expect(starts).toEqual([
      ['a', 1],
      ['b', 0],
      ['c', 1],
      ['d', 1],
    ]);
  });

  it('auto tracks the first page and history changes to another path', async () => {
    const b = installBrowser({ path: '/' });
    const c = createCountly({ ...cfg, features: [views({ auto: true })] });
    await c.ready;
    history.pushState(null, '', '/products');
    history.replaceState(null, '', '/products');
    b.location.pathname = '/';
    b.fire('popstate');
    await vi.advanceTimersByTimeAsync(500);
    expect(viewEvents(b).filter((e) => e.dur === undefined).map((e) => e.segmentation.name)).toEqual([
      '/',
      '/products',
      '/',
    ]);
  });

  it('is dropped without views consent', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [consent(), views()] });
    await c.ready;
    c.views.track('x');
    await vi.advanceTimersByTimeAsync(500);
    expect(b.events()).toEqual([]);
  });
});

describe('users', () => {
  const details = (b: ReturnType<typeof installBrowser>) =>
    b.sent.filter((s) => s.params.user_details).map((s) => JSON.parse(s.params.user_details));

  it('details sends the standard fields truncated, after the pending events', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [events(), users()] });
    await c.ready;
    c.events.add({ key: 'first' });
    c.users.details({
      name: 'n'.repeat(300),
      email: 'a@b.test',
      picture: 'p'.repeat(5000),
      byear: 1990,
      custom: { plan: 'pro', tags: ['a', 'b'], bad: {} as never },
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(trail(b.sent)).toEqual(['events:first@old', 'user@old']);
    const [u] = details(b);
    expect(u.name).toHaveLength(256);
    expect(u.picture).toHaveLength(4096);
    expect(u).toMatchObject({ email: 'a@b.test', byear: 1990, custom: { plan: 'pro', tags: ['a', 'b'] } });
    expect(u.custom.bad).toBeUndefined();
  });

  it('operators accumulate per key and go out on save, or when the page is hidden', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [users()] });
    await c.ready;
    c.users.set('plan', 'pro');
    c.users.increment('visits');
    c.users.incrementBy('visits', 5);
    c.users.push('tags', 'a');
    c.users.push('tags', 'b');
    c.users.pushUnique('tags', 'c');
    c.users.max('score', 10);
    c.users.unset('old');
    c.users.save();
    c.users.setOnce('first_seen', 'today');
    b.fire('pagehide');
    c.users.save(); // nothing pending
    await vi.advanceTimersByTimeAsync(500);
    expect(details(b)).toEqual([
      {
        custom: {
          plan: 'pro',
          visits: { $inc: 5 },
          tags: { $push: ['a', 'b'], $addToSet: ['c'] },
          score: { $max: 10 },
          old: '',
        },
      },
      { custom: { first_seen: { $setOnce: 'today' } } },
    ]);
  });

  it('pending operators are saved under the old id before a device-id change', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [users()] });
    await c.ready;
    c.users.set('plan', 'pro');
    await c.changeDeviceId('u42', { merge: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(trail(b.sent)).toEqual(['user@old', 'merge:old@u42']);
  });
});

describe('serverConfig', () => {
  it('fetches /o/sdk?method=sc at start, once per 4 h across tabs and reloads', async () => {
    const storage = new MemStorage();
    let b = installBrowser({ storage, serverConfig: { tracking: true } });
    const c = createCountly({ ...cfg, app_version: '2.1', features: [serverConfig()] });
    await c.ready;
    await vi.advanceTimersByTimeAsync(10);
    expect(b.configFetches.map((u) => [u.pathname, Object.fromEntries(u.searchParams)])).toEqual([
      ['/o/sdk', { method: 'sc', app_key: 'APP', device_id: 'old', av: '2.1' }],
    ]);
    expect(c.serverConfig.get()).toEqual({ tracking: true });
    vi.unstubAllGlobals();

    b = installBrowser({ storage });
    await createCountly({ ...cfg, features: [serverConfig()] }).ready;
    await vi.advanceTimersByTimeAsync(3 * 3_600_000);
    expect(b.configFetches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(b.configFetches).toHaveLength(1);
  });

  it('tracking:false drops every event and request', async () => {
    const b = installBrowser({ serverConfig: { tracking: false } });
    const c = createCountly({ ...cfg, features: [serverConfig(), events(), users()] });
    await c.ready;
    await vi.advanceTimersByTimeAsync(10);
    c.events.add({ key: 'x' });
    c.users.details({ name: 'n' });
    await vi.advanceTimersByTimeAsync(500);
    expect(b.sent).toEqual([]);
  });

  it('per-feature switches drop only their feature; lists filter custom events, segments and user properties', async () => {
    const b = installBrowser({
      serverConfig: {
        cet: true,
        vt: false,
        eb: ['blocked'],
        ew: ['ignored-because-a-blacklist-exists'],
        sw: ['keep', 'per-event'],
        esb: { buy: ['per-event'] },
        upb: ['email', 'secret'],
      },
    });
    const c = createCountly({ ...cfg, features: [serverConfig(), events(), views(), users()] });
    await c.ready;
    await vi.advanceTimersByTimeAsync(10);
    c.views.track('home');
    c.events.add({ key: 'blocked' });
    c.events.add({ key: 'buy', segmentation: { keep: 1, drop: 2, 'per-event': 3 } });
    c.events.add({ key: 'other', segmentation: { keep: 1, 'per-event': 3 } });
    c.users.details({ name: 'n', email: 'e@x.test', custom: { plan: 'pro', secret: 's' } });
    await vi.advanceTimersByTimeAsync(500);
    expect(b.events().map((e) => [e.key, e.segmentation])).toEqual([
      ['buy', { keep: 1 }],
      ['other', { keep: 1, 'per-event': 3 }],
    ]);
    const user = JSON.parse(b.sent.find((s) => s.params.user_details)!.params.user_details);
    expect(user).toEqual({ name: 'n', custom: { plan: 'pro' } });
  });

  it('a failed fetch filters nothing and is retried at the next check', async () => {
    const b = installBrowser({ serverConfig: null });
    const c = createCountly({ ...cfg, features: [serverConfig(), events()] });
    await c.ready;
    await vi.advanceTimersByTimeAsync(10);
    c.events.add({ key: 'x' });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(b.events().map((e) => e.key)).toEqual(['x']);
    expect(b.configFetches).toHaveLength(2);
    expect(c.serverConfig.get()).toBeNull();
  });
});
