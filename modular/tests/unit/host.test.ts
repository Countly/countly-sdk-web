import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCountly, type Plugin } from '../../src/index.js';
import { consent } from '../../src/plugins/consent.js';
import { events } from '../../src/plugins/events.js';
import { installBrowser } from './fake-browser.js';

const cfg = { app_key: 'APP', url: 'https://countly.test/', event_flush_ms: 100 };

beforeEach(() => {
  vi.useFakeTimers({ now: 1_796_949_000_000 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A plugin that records through the host, for testing the chain. */
function probe(name = 'probe', requires?: string[]): Plugin<string, { send(feature: string): boolean }> {
  return {
    name,
    requires,
    setup: (host) => ({ send: (feature: string) => host.addEvent({ key: `${name}_${feature}` }, feature) }),
  };
}

describe('plugin host', () => {
  it('exposes each plugin API under its name and sends through the queue', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [events()] });
    expect(await c.ready).toBe(true);
    c.events.add({ key: 'buy', count: 2, sum: 9.5, segmentation: { plan: 'pro' } });
    await vi.advanceTimersByTimeAsync(200);
    expect(b.events()).toMatchObject([{ key: 'buy', count: 2, sum: 9.5, segmentation: { plan: 'pro' } }]);
    expect(b.sent[0].params).toMatchObject({ app_key: 'APP', sdk_name: 'javascript_modular' });
    expect(c.deviceId()).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('skips a plugin whose requirement is missing and logs one error (D18)', async () => {
    installBrowser();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const c = createCountly({ ...cfg, features: [probe('needy', ['views']), events()] }) as Record<string, unknown>;
    expect(c.needy).toBeUndefined();
    expect(c.events).toBeDefined();
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][1])).toContain('"needy" requires "views"');
  });

  it('skips transitively: a plugin requiring a skipped plugin is skipped too', () => {
    installBrowser();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const c = createCountly({ ...cfg, features: [probe('a', ['missing']), probe('b', ['a'])] }) as Record<string, unknown>;
    expect(c.a).toBeUndefined();
    expect(c.b).toBeUndefined();
  });

  it('a plugin that throws in setup or in its API never reaches the page', async () => {
    installBrowser();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken: Plugin<'broken', void> = {
      name: 'broken',
      setup() {
        throw new Error('boom');
      },
    };
    const throwing: Plugin<'throwing', { go(): void }> = {
      name: 'throwing',
      setup: () => ({
        go() {
          throw new Error('bang');
        },
      }),
    };
    const c = createCountly({ ...cfg, features: [broken, throwing, events()] });
    expect(await c.ready).toBe(true);
    expect(() => c.throwing.go()).not.toThrow();
    expect(c.events).toBeDefined();
  });

  it('runs interceptors by order: modify, then drop (D17)', async () => {
    const b = installBrowser();
    const tagger: Plugin<'tagger', void> = {
      name: 'tagger',
      setup(host) {
        host.intercept({ event: (e) => (e.key === 'secret' ? null : e) }, 20);
        host.intercept({ event: (e) => ({ ...e, segmentation: { tagged: 'yes' } }) }, 5);
      },
    };
    const c = createCountly({ ...cfg, features: [tagger, probe()] });
    await c.ready;
    expect(c.probe.send('x')).toBe(true);
    const dropped = createCountly({ ...cfg, features: [tagger, events()] });
    dropped.events.add({ key: 'secret' });
    await vi.advanceTimersByTimeAsync(200);
    expect(b.events().map((e) => [e.key, e.segmentation])).toEqual([['probe_x', { tagged: 'yes' }]]);
  });

  it('is inert without Web Locks: APIs exist, nothing is sent, nothing throws', async () => {
    const b = installBrowser();
    vi.stubGlobal('navigator', { userAgent: 'old', language: 'en' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = createCountly({ ...cfg, features: [events()] });
    expect(await c.ready).toBe(false);
    c.events.add({ key: 'x' });
    c.flush();
    await vi.advanceTimersByTimeAsync(1000);
    expect(b.sent).toEqual([]);
    expect(c.deviceId()).toBeUndefined();
    expect(warn.mock.calls.filter((call) => String(call[1]).startsWith('inactive'))).toHaveLength(1);
  });

  it('is inert and silent outside a browser', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = createCountly({ ...cfg, features: [events()] });
    expect(await c.ready).toBe(false);
    c.events.add({ key: 'x' });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('consent', () => {
  it('drops events until consent is given, then sends them and a debounced snapshot', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [consent(), events()] });
    await c.ready;
    c.events.add({ key: 'before' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(b.sent).toEqual([]);

    c.consent.add('events');
    c.consent.add(['events', 'views']);
    c.events.add({ key: 'after' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(b.events().map((e) => e.key)).toEqual(['after']);
    const snapshots = b.sent.filter((s) => s.params.consent).map((s) => JSON.parse(s.params.consent));
    expect(snapshots).toHaveLength(1);
    expect(Object.keys(snapshots[0])).toHaveLength(16);
    expect(snapshots[0]).toMatchObject({ events: true, views: true, sessions: false });
  });

  it('keeps the choice across a reload', async () => {
    const b = installBrowser();
    const first = createCountly({ ...cfg, features: [consent(), events()] });
    await first.ready;
    first.consent.add('events');
    const again = createCountly({ ...cfg, features: [consent(), events()] });
    expect(again.consent.has('events')).toBe(true);
    expect(again.consent.has('sessions')).toBe(false);
    expect(b.localStorage.getItem('cly/APP/consent/given')).toBe('["events"]');
  });

  it('removing consent stops the feature again', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [consent(), events()] });
    await c.ready;
    c.consent.add('events');
    c.consent.remove('events');
    c.events.add({ key: 'after_remove' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(b.events()).toEqual([]);
  });
});
