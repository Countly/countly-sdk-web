/**
 * Just enough of a browser for `createCountly` in Node: storage, Web Locks,
 * page events and a recording `fetch`. One `FakeBrowser` is one tab; pass the
 * same `shared` storage to several to model tabs of one origin.
 */

import { vi } from 'vitest';

export class MemStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}

type LockCb = (lock: { name: string } | null) => unknown;

/** Web Locks with exclusive mode, `ifAvailable` and `query`. */
export class FakeLocks {
  held = new Set<string>();
  waiting = new Map<string, Array<() => void>>();

  request(name: string, optsOrCb: { ifAvailable?: boolean } | LockCb, maybeCb?: LockCb): Promise<unknown> {
    const opts = typeof optsOrCb === 'function' ? {} : optsOrCb;
    const cb = (typeof optsOrCb === 'function' ? optsOrCb : maybeCb)!;
    if (this.held.has(name) && opts.ifAvailable) return Promise.resolve(cb(null));
    return new Promise((resolve, reject) => {
      const grant = () => {
        this.held.add(name);
        Promise.resolve()
          .then(() => cb({ name }))
          .then(resolve, reject)
          .finally(() => {
            this.held.delete(name);
            const next = this.waiting.get(name)?.shift();
            next?.();
          });
      };
      if (this.held.has(name)) {
        const q = this.waiting.get(name) ?? [];
        q.push(grant);
        this.waiting.set(name, q);
      } else grant();
    });
  }

  query() {
    return Promise.resolve({ held: [...this.held].map((name) => ({ name })), pending: [] });
  }
}

export interface Sent {
  params: Record<string, string>;
  body: string;
}

export interface FakeBrowserOptions {
  storage?: MemStorage;
  locks?: FakeLocks;
  /** Answers for the next requests, in order; default 200 `{"result":"Success"}`. */
  answers?: Array<{ status: number; body: string }>;
  /** What `/o/sdk?method=sc` answers with as `c`; null answers 500. Default `{}`. */
  serverConfig?: Record<string, unknown> | null;
  /** The page's path (default `/`). */
  path?: string;
  referrer?: string;
  /** What `/o/sdk?method=rc` answers with; null answers 500. Default `{}`. */
  remoteConfig?: Record<string, unknown> | null;
}

export function installBrowser(opts: FakeBrowserOptions = {}) {
  const localStorage = opts.storage ?? new MemStorage();
  const sessionStorage = new MemStorage();
  const locks = opts.locks ?? new FakeLocks();
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  const docListeners = new Map<string, Array<(e: unknown) => void>>();
  const answers = opts.answers ?? [];
  const sent: Sent[] = [];
  const configFetches: URL[] = [];
  /** `/o/sdk` calls other than `method=sc` (remote config, A/B). */
  const sdkCalls: URL[] = [];
  const location = { pathname: opts.path ?? '/', hostname: 'shop.test' };
  const history = {
    pushState(_s: unknown, _t: string, url: string) {
      location.pathname = url;
    },
    replaceState(_s: unknown, _t: string, url: string) {
      location.pathname = url;
    },
  };
  const doc = {
    referrer: opts.referrer ?? '',
    visibilityState: 'visible' as 'visible' | 'hidden',
    focused: true,
    hasFocus() {
      return this.focused;
    },
    addEventListener(type: string, fn: (e: unknown) => void) {
      docListeners.set(type, [...(docListeners.get(type) ?? []), fn]);
    },
    body: { scrollWidth: 1200, offsetWidth: 1200, scrollHeight: 3000, offsetHeight: 3000, clientHeight: 3000, scrollTop: 0 },
    documentElement: { clientWidth: 1200, scrollWidth: 1200, offsetWidth: 1200, clientHeight: 800, scrollHeight: 3000, offsetHeight: 3000, scrollTop: 0 },
  };
  const on = (map: typeof listeners) => (type: string, fn: (e: unknown) => void) =>
    map.set(type, [...(map.get(type) ?? []), fn]);

  vi.stubGlobal('window', globalThis);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('sessionStorage', sessionStorage);
  vi.stubGlobal('navigator', { locks, userAgent: 'Mozilla/5.0 Chrome/140.0.0.0', language: 'en-US', onLine: true });
  vi.stubGlobal('scrollY', 0);
  vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('screen', { width: 1920, height: 1080 });
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal('addEventListener', on(listeners));
  vi.stubGlobal('location', location);
  vi.stubGlobal('history', history);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body: string }) => {
      if (url.includes('/o/sdk?') && !url.includes('method=sc')) {
        const u = new URL(url);
        sdkCalls.push(u);
        if (u.searchParams.get('method') === 'ab') return { ok: true, status: 200, json: async () => ({ result: 'ok' }) };
        const v = opts.remoteConfig === undefined ? {} : opts.remoteConfig;
        return v === null
          ? { ok: false, status: 500, json: async () => ({}) }
          : { ok: true, status: 200, json: async () => v };
      }
      if (url.includes('/o/sdk?')) {
        configFetches.push(new URL(url));
        const c = opts.serverConfig === undefined ? {} : opts.serverConfig;
        return c === null
          ? { ok: false, status: 500, json: async () => ({}) }
          : { ok: true, status: 200, json: async () => ({ v: 2, t: Date.now(), c }) };
      }
      sent.push({ body: init.body, params: Object.fromEntries(new URLSearchParams(init.body)) });
      const a = answers.shift() ?? { status: 200, body: '{"result":"Success"}' };
      return { status: a.status, text: async () => a.body };
    }),
  );

  return {
    sent,
    configFetches,
    sdkCalls,
    /** Dispatches `event` (with `type`) to window or document listeners. */
    dispatch(type: string, event: Record<string, unknown>, target: 'window' | 'document' = 'window') {
      for (const fn of (target === 'window' ? listeners : docListeners).get(type) ?? []) fn({ type, ...event });
    },
    /** Scrolls the window to `y` and fires `scroll`. */
    scrollTo(y: number) {
      vi.stubGlobal('scrollY', y);
      for (const fn of listeners.get('scroll') ?? []) fn({ type: 'scroll' });
    },
    location,
    history,
    localStorage,
    locks,
    document: doc,
    /** Dispatches a page event to window listeners (pagehide, blur, ...). */
    fire(type: string, target: 'window' | 'document' = 'window') {
      for (const fn of (target === 'window' ? listeners : docListeners).get(type) ?? []) fn({ type });
    },
    /** Another tab writes `key` (full key, prefix included). */
    otherTabWrites(key: string, newValue: string) {
      localStorage.setItem(key, newValue);
      for (const fn of listeners.get('storage') ?? []) fn({ storageArea: localStorage, key, newValue });
    },
    hide() {
      doc.visibilityState = 'hidden';
      this.fire('visibilitychange', 'document');
    },
    show() {
      doc.visibilityState = 'visible';
      this.fire('visibilitychange', 'document');
    },
    /** Events of every request sent, in order. */
    events(): Array<Record<string, unknown>> {
      return sent.filter((s) => s.params.events).flatMap((s) => JSON.parse(s.params.events));
    },
  };
}
