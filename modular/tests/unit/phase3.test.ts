import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCountly } from '../../src/index.js';
import { clicks } from '../../src/plugins/clicks.js';
import { consent } from '../../src/plugins/consent.js';
import { crashes, errorText } from '../../src/plugins/crashes.js';
import { isSensitiveFieldName, looksLikeCardNumber, looksLikeSsn } from '../../src/plugins/forms.js';
import { links } from '../../src/plugins/links.js';
import { remoteConfig } from '../../src/plugins/remote-config.js';
import { scrolls } from '../../src/plugins/scrolls.js';
import { serverConfig } from '../../src/plugins/server-config.js';
import { views } from '../../src/plugins/views.js';
import { installBrowser, MemStorage } from './fake-browser.js';

const cfg = { app_key: 'APP', url: 'https://countly.test', event_flush_ms: 100, device_id: 'dev1', app_version: '3.2' };

beforeEach(() => {
  vi.useFakeTimers({ now: 1_796_949_000_000 });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type B = ReturnType<typeof installBrowser>;
const crashesSent = (b: B) => b.sent.filter((s) => s.params.crash).map((s) => JSON.parse(s.params.crash));
const actions = (b: B, type: string) =>
  b.events().filter((e) => e.key === '[CLY]_action' && (e.segmentation as { type: string }).type === type);

describe('crashes', () => {
  it('an uncaught error is fatal, an unhandled rejection non-fatal, with the reference fields', async () => {
    const b = installBrowser({ path: '/cart' });
    const c = createCountly({ ...cfg, features: [crashes({ segments: { tier: 'gold' } })] });
    await c.ready;
    await vi.advanceTimersByTimeAsync(4_000);
    const boom = new Error('boom');
    boom.stack = 'Error: boom\n    at pay (app.js:10:5)';
    b.dispatch('error', { error: boom });
    const why = new TypeError('nope');
    why.stack = '    at load (app.js:2:1)';
    b.dispatch('unhandledrejection', { reason: why });
    await vi.advanceTimersByTimeAsync(1_000);

    const [fatal, rejected] = crashesSent(b);
    expect(fatal).toEqual({
      _error: 'Error: boom\n    at pay (app.js:10:5)',
      _nonfatal: false,
      _javascript: true,
      _not_os_specific: true,
      _app_version: '3.2',
      _resolution: '1920x1080',
      _run: 4,
      _online: true,
      _background: false,
      _view: '/cart',
      _custom: { tier: 'gold' },
    });
    expect(rejected._nonfatal).toBe(true);
    expect(rejected._error).toMatch(/^Error: Unhandled rejection \(reason: TypeError: nope\n {4}at load \(app\.js:2:1\)\)\./);
    // The core stamps the user agent: the server derives `_os` from it.
    expect(JSON.parse(b.sent.find((s) => s.params.crash)!.params.metrics)._ua).toContain('Chrome');
  });

  it('an error event without an error object is reported from its message and position', async () => {
    const b = installBrowser();
    await createCountly({ ...cfg, features: [crashes()] }).ready;
    b.dispatch('error', { message: 'Script error.', filename: 'https://cdn.test/x.js', lineno: 3, colno: 7 });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(crashesSent(b)[0]._error).toBe('Script error.\nat https://cdn.test/x.js:3:7\n');
  });

  it('a long stack is cut to 30 lines of 200 characters; a short one is kept whole', () => {
    const line = 'x'.repeat(300);
    const long = errorText({ stack: Array.from({ length: 40 }, () => line).join('\n') });
    expect(long.split('\n')).toHaveLength(30);
    expect(long.split('\n').every((l) => l.length === 200)).toBe(true);
    const short = Array.from({ length: 40 }, () => 'at a').join('\n');
    expect(errorText({ stack: short })).toBe(short);
    expect(errorText('plain')).toBe('plain');
    expect(errorText({ name: 'E', message: 'm', fileName: 'f.js', lineNumber: 1, columnNumber: 2 })).toBe('E:m\nin f.js\non 1:2');
  });

  it('breadcrumbs: the last 100 go with the next report, then are cleared', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [crashes()] });
    await c.ready;
    for (let i = 0; i < 105; i++) c.crashes.log(`step ${i}`);
    c.crashes.report(new Error('first'));
    c.crashes.report('second', { fatal: true });
    await vi.advanceTimersByTimeAsync(1_000);
    const [first, second] = crashesSent(b);
    expect(first._logs.split('\n')).toHaveLength(100);
    expect(first._logs.split('\n')[0]).toBe('step 5');
    expect(first._nonfatal).toBe(true);
    expect(second).not.toHaveProperty('_logs');
    expect(second._nonfatal).toBe(false);
    expect(second._error).toBe('second');
  });

  it('beforeSend can change or drop a report, and an error raised while reporting does not report itself', async () => {
    const b = installBrowser();
    const c = createCountly({
      ...cfg,
      features: [
        crashes({
          beforeSend(r) {
            if (r._error === 'drop me') return null;
            b.dispatch('error', { error: new Error('raised inside') });
            return { ...r, _custom: { scrubbed: true } };
          },
        }),
      ],
    });
    await c.ready;
    c.crashes.report('drop me');
    c.crashes.report('keep me');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(crashesSent(b).map((r) => [r._error, r._custom])).toEqual([['keep me', { scrubbed: true }]]);
  });

  it('nothing is sent without crashes consent', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [consent(), crashes()] });
    await c.ready;
    b.dispatch('error', { error: new Error('x') });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(crashesSent(b)).toEqual([]);
  });
});

describe('remoteConfig', () => {
  const rc = (b: B) => b.sdkCalls.map((u) => Object.fromEntries(u.searchParams));

  it('fetches at start with oi=1; another tab reads the stored values without fetching', async () => {
    const storage = new MemStorage();
    let b = installBrowser({ storage, remoteConfig: { color: 'red', limit: 3 } });
    const c = createCountly({ ...cfg, features: [remoteConfig()] });
    await c.remoteConfig.ready;
    const [call] = rc(b);
    expect(call).toMatchObject({ method: 'rc', oi: '1', app_key: 'APP', device_id: 'dev1', av: '3.2' });
    expect(JSON.parse(call.metrics)).toMatchObject({ _app_version: '3.2', _resolution: '1920x1080' });
    expect(c.remoteConfig.get('color')).toBe('red');
    expect(c.remoteConfig.get()).toEqual({ color: 'red', limit: 3 });

    vi.unstubAllGlobals();
    b = installBrowser({ storage });
    const other = createCountly({ ...cfg, features: [remoteConfig({ auto: false })] });
    await other.remoteConfig.ready;
    expect(b.sdkCalls).toHaveLength(0);
    expect(other.remoteConfig.get('limit')).toBe(3);
  });

  it('without remote-config consent nothing is fetched; once given, no metrics without sessions consent', async () => {
    const b = installBrowser({ remoteConfig: { color: 'blue' } });
    const c = createCountly({ ...cfg, features: [consent(), remoteConfig()] });
    await c.remoteConfig.ready;
    expect(b.sdkCalls).toHaveLength(0);
    expect(c.remoteConfig.get()).toEqual({});
    await c.remoteConfig.enroll(['color']);
    expect(b.sdkCalls).toHaveLength(0);

    c.consent.add('remote-config');
    await c.remoteConfig.fetch();
    expect(rc(b)[0]).not.toHaveProperty('metrics');
    expect(c.remoteConfig.get('color')).toBe('blue');
  });

  it('server config tracking:false blocks the fetch', async () => {
    const storage = new MemStorage();
    storage.setItem('cly/APP/serverConfig/config', JSON.stringify({ at: Date.now(), c: { tracking: false } }));
    const b = installBrowser({ storage });
    const c = createCountly({ ...cfg, features: [serverConfig(), remoteConfig()] });
    await c.remoteConfig.ready;
    expect(b.sdkCalls).toHaveLength(0);
  });

  it('named keys are merged into the stored values; a plain fetch replaces them', async () => {
    const b = installBrowser({ remoteConfig: { a: 1, b: 2 } });
    const c = createCountly({ ...cfg, features: [remoteConfig()] });
    await c.remoteConfig.ready;
    b.sdkCalls.length = 0;
    vi.mocked(fetch).mockImplementationOnce(async () => ({ ok: true, status: 200, json: async () => ({ b: 20 }) }) as Response);
    await c.remoteConfig.fetch(['b']);
    expect(rc(b)).toEqual([]);
    expect(c.remoteConfig.get()).toEqual({ a: 1, b: 20 });
    vi.mocked(fetch).mockImplementationOnce(async () => ({ ok: true, status: 200, json: async () => ({ c: 3 }) }) as Response);
    await c.remoteConfig.fetch();
    expect(c.remoteConfig.get()).toEqual({ c: 3 });
  });

  it('a failed fetch keeps the stored values', async () => {
    const storage = new MemStorage();
    storage.setItem('cly/APP/remoteConfig/values', JSON.stringify({ kept: true }));
    installBrowser({ storage, remoteConfig: null });
    const c = createCountly({ ...cfg, features: [remoteConfig()] });
    await c.remoteConfig.ready;
    expect(c.remoteConfig.get()).toEqual({ kept: true });
  });

  it('a device-id change refetches for the new id; without merge the old values are wiped first', async () => {
    // The server fails after the first answer, so what is left is what was kept.
    const server: { remoteConfig: Record<string, unknown> | null } = { remoteConfig: { v: 'old' } };
    const b = installBrowser(server);
    const c = createCountly({ ...cfg, features: [remoteConfig()] });
    await c.remoteConfig.ready;
    server.remoteConfig = null;
    await c.changeDeviceId('u2');
    await vi.advanceTimersByTimeAsync(10);
    expect(c.remoteConfig.get()).toEqual({});
    expect(rc(b).at(-1)).toMatchObject({ method: 'rc', device_id: 'u2' });

    server.remoteConfig = { v: 'old' };
    await c.remoteConfig.fetch();
    server.remoteConfig = null;
    await c.changeDeviceId('u3', { merge: true });
    await vi.advanceTimersByTimeAsync(10);
    expect(c.remoteConfig.get()).toEqual({ v: 'old' });
    expect(rc(b).at(-1)).toMatchObject({ device_id: 'u3' });
  });

  it('enroll sends method=ab with the keys', async () => {
    const b = installBrowser();
    const c = createCountly({ ...cfg, features: [remoteConfig({ auto: false })] });
    await c.ready;
    await c.remoteConfig.enroll(['color', 'size']);
    expect(rc(b)).toEqual([expect.objectContaining({ method: 'ab', keys: '["color","size"]', device_id: 'dev1' })]);
  });

  it('an inert instance still settles ready', async () => {
    const c = createCountly({ app_key: '', url: '', features: [remoteConfig()] });
    await expect(c.remoteConfig.ready).resolves.toBeUndefined();
  });
});

describe('clicks', () => {
  it('sends [CLY]_action click with coordinates and document size, at most one per second', async () => {
    const b = installBrowser({ path: '/home' });
    await createCountly({ ...cfg, features: [clicks()] }).ready;
    b.dispatch('click', { pageX: 10.4, pageY: 20 }, 'document');
    b.dispatch('click', { pageX: 99, pageY: 99 }, 'document');
    await vi.advanceTimersByTimeAsync(1_000);
    b.dispatch('click', { pageX: 30, pageY: 40 }, 'document');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(actions(b, 'click').map((e) => e.segmentation)).toEqual([
      { type: 'click', x: 10, y: 20, width: 1200, height: 3000, view: '/home', domain: 'shop.test' },
      { type: 'click', x: 30, y: 40, width: 1200, height: 3000, view: '/home', domain: 'shop.test' },
    ]);
  });

  it('without clicks consent nothing is sent', async () => {
    const b = installBrowser();
    await createCountly({ ...cfg, features: [consent(), clicks()] }).ready;
    b.dispatch('click', { pageX: 1, pageY: 1 }, 'document');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(actions(b, 'click')).toEqual([]);
  });
});

describe('scrolls', () => {
  it('the furthest depth plus the viewport is sent once when the page is hidden', async () => {
    const b = installBrowser({ path: '/article' });
    await createCountly({ ...cfg, features: [scrolls()] }).ready;
    b.scrollTo(1000);
    b.scrollTo(400);
    b.fire('pagehide');
    b.fire('pagehide');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(actions(b, 'scroll').map((e) => e.segmentation)).toEqual([
      { type: 'scroll', y: 1800, width: 1200, height: 3000, view: '/article', domain: 'shop.test' },
    ]);
  });

  it('a new view sends the previous view depth under its own path and starts measuring again', async () => {
    const b = installBrowser({ path: '/a' });
    const c = createCountly({ ...cfg, features: [views({ auto: true }), scrolls()] });
    await c.ready;
    b.scrollTo(500);
    b.history.pushState(null, '', '/b');
    b.scrollTo(0);
    b.fire('pagehide');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(actions(b, 'scroll').map((e) => [(e.segmentation as { view: string }).view, (e.segmentation as { y: number }).y])).toEqual([
      ['/a', 1300],
      ['/b', 800],
    ]);
  });
});

describe('links', () => {
  it('a click inside an anchor sends linkClick under the clicks consent feature', async () => {
    const b = installBrowser({ path: '/p' });
    const c = createCountly({ ...cfg, features: [consent(), links()] });
    await c.ready;
    const anchor = { href: 'https://other.test/x', innerText: 'Go', id: 'go' };
    const target = { closest: (sel: string) => (sel === 'a' ? anchor : null) };
    b.dispatch('click', { target }, 'document');
    c.consent.add('clicks');
    b.dispatch('click', { target }, 'document');
    b.dispatch('click', { target: { closest: () => null } }, 'document');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(b.events().filter((e) => e.key === 'linkClick').map((e) => e.segmentation)).toEqual([
      { href: 'https://other.test/x', text: 'Go', id: 'go', view: '/p' },
    ]);
  });
});

describe('forms filters', () => {
  it('sensitive names match parts anywhere and short words only whole', () => {
    for (const n of ['password', 'user_passwd', 'cardNumber', 'cc', 'cvv', 'pin_code', 'otp', 'IBAN', 'authToken', 'csrf_token'])
      expect(isSensitiveFieldName(n), n).toBe(true);
    for (const n of ['email', 'shipping', 'company', 'expected', 'username', '', undefined])
      expect(isSensitiveFieldName(n), String(n)).toBe(false);
  });

  it('card numbers pass Luhn and are not after a plus; SSNs need matching separators', () => {
    expect(looksLikeCardNumber('4111 1111 1111 1111')).toBe(true);
    expect(looksLikeCardNumber('pay with 4111-1111-1111-1111 now')).toBe(true);
    expect(looksLikeCardNumber('4111 1111 1111 1112')).toBe(false);
    expect(looksLikeCardNumber('+4111111111111111')).toBe(false);
    expect(looksLikeSsn('123-45-6789')).toBe(true);
    expect(looksLikeSsn('123456789')).toBe(true);
    expect(looksLikeSsn('12345-6789')).toBe(false);
    expect(looksLikeSsn('123-45 6789')).toBe(false);
  });
});

describe('serverConfig (phase 3)', () => {
  it('the event block list applies to linkClick, sent under the clicks feature', async () => {
    const storage = new MemStorage();
    storage.setItem('cly/APP/serverConfig/config', JSON.stringify({ at: Date.now(), c: { eb: ['linkClick'] } }));
    const b = installBrowser({ storage });
    await createCountly({ ...cfg, features: [serverConfig(), links()] }).ready;
    const anchor = { href: 'https://x.test', innerText: 'x', id: '' };
    b.dispatch('click', { target: { closest: () => anchor } }, 'document');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(b.events().filter((e) => e.key === 'linkClick')).toEqual([]);
  });
});
