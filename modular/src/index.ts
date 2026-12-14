/**
 * `@countly/web` core (D16): device id, storage, request queue with
 * multi-tab delivery, the event pipeline, the interceptor chain (D17) and the
 * plugin host (D18). Everything a user can turn off is a plugin under
 * `@countly/web/<name>`, and the core imports none of them.
 *
 * `createCountly` is synchronous (D3). Outside a browser, or below the support
 * floor (D8), the instance is inert: plugin APIs exist and do nothing, and
 * nothing is thrown into the page.
 */

import { Delivery, type Env } from './core/delivery.js';
import type {
  CoreConfig,
  CountlyEvent,
  Feature,
  HookName,
  Host,
  Interceptor,
  Logger,
  Params,
  Plugin,
  PluginApis,
  PluginStorage,
} from './types.js';

export type * from './types.js';

const SDK_NAME = 'javascript_modular';
const SDK_VERSION = '0.1.0';
const REQUEST_TIMEOUT_MS = 30_000;
const ALIVE_POLL_MS = 5_000;
/**
 * Keys the core keeps under `cly/<app_key>/`, and the instance's own methods;
 * no plugin may take these names.
 */
const RESERVED = ['id', 'q', 'ack', 'ev', 'tab', 'deviceId', 'changeDeviceId', 'flush', 'ready'];

export interface CountlyConfig<P extends readonly Plugin[]> extends CoreConfig {
  /** The features this build ships (D14). Nothing else exists at runtime. */
  features?: P;
}

export type Countly<P extends readonly Plugin[] = []> = PluginApis<P> & {
  /** The device id, or undefined while inert. */
  deviceId(): string | undefined;
  /**
   * Switches to your own device id (`change_id`, `:4632`). Requests already
   * queued keep the old id. With `merge`, the server folds the old profile into
   * the new one. Without it, the old user's pending data goes out under the old
   * id first, and plugins reset (the session ends, consent is cleared).
   * Resolves once the switch is done.
   */
  changeDeviceId(id: string, options?: { merge?: boolean }): Promise<void>;
  /** Batches pending events into the queue now. */
  flush(): void;
  /** True once this tab is live; false if the instance is inert. */
  readonly ready: Promise<boolean>;
};

function makeLog(debug: boolean): Logger {
  return {
    debug: (...a) => debug && console.debug('[Countly]', ...a),
    warn: (...a) => console.warn('[Countly]', ...a),
    error: (...a) => console.error('[Countly]', ...a),
  };
}

/** Why this environment can't run the SDK, or null if it can. */
function unsupported(): string | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'not a browser';
  if (!navigator.locks) return 'Web Locks are unavailable';
  if (!globalThis.crypto?.subtle || !crypto.randomUUID) return 'Web Crypto is unavailable';
  try {
    localStorage.getItem('cly');
  } catch {
    return 'localStorage is unavailable';
  }
  return null;
}

/** Wraps every function of a plugin API so a plugin bug never reaches the page. */
function guard<T>(api: T, name: string, log: Logger): T {
  if (!api || typeof api !== 'object') return api;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(api)) {
    out[k] =
      typeof v === 'function'
        ? (...args: unknown[]) => {
            try {
              return v.apply(api, args);
            } catch (err) {
              log.error(`${name}.${k} failed`, err);
              return undefined;
            }
          }
        : v;
  }
  return out as T;
}

/** Plugins whose `requires` are met, transitively; the rest are reported (D18). */
function resolvePlugins(plugins: readonly Plugin[], log: Logger): Plugin[] {
  let kept = plugins.filter((p, i) => {
    if (!p || typeof p.name !== 'string' || typeof p.setup !== 'function') {
      log.error(`features[${i}] is not a plugin; skipped`);
      return false;
    }
    if (RESERVED.includes(p.name)) {
      log.error(`plugin name "${p.name}" is reserved; skipped`);
      return false;
    }
    if (plugins.findIndex((q) => q?.name === p.name) !== i) {
      log.error(`plugin "${p.name}" is listed twice; the first one is used`);
      return false;
    }
    return true;
  });
  for (let changed = true; changed; ) {
    changed = false;
    const names = new Set(kept.map((p) => p.name));
    kept = kept.filter((p) => {
      const missing = (p.requires ?? []).filter((r) => !names.has(r));
      if (!missing.length) return true;
      log.error(`plugin "${p.name}" requires ${missing.map((m) => `"${m}"`).join(', ')}, which is not installed; skipped`);
      changed = true;
      return false;
    });
  }
  return kept;
}

export function createCountly<const P extends readonly Plugin[] = []>(config: CountlyConfig<P>): Countly<P> {
  const log = makeLog(!!config?.debug);
  const reason = unsupported();
  const invalid =
    !config || typeof config.app_key !== 'string' || !config.app_key.trim() || typeof config.url !== 'string' || !config.url.trim();
  const live = !reason && !invalid;
  if (reason && reason !== 'not a browser') log.warn(`inactive: ${reason}`);
  else if (!reason && invalid) log.warn('inactive: app_key and url are required');

  const app = live ? config.app_key : '';
  const prefix = `cly/${app}/`;
  const url = live ? config.url.trim().replace(/\/+$/, '') + '/i' : '';

  // ---- storage -------------------------------------------------------------

  const memory = new Map<string, string>();
  const store = {
    get(key: string): string | null {
      if (!live) return memory.get(key) ?? null;
      try {
        return localStorage.getItem(prefix + key);
      } catch {
        return null;
      }
    },
    set(key: string, value: string) {
      if (!live) return void memory.set(key, value);
      try {
        localStorage.setItem(prefix + key, value);
      } catch (err) {
        log.warn('could not persist', key, err);
      }
    },
    remove(key: string) {
      if (!live) return void memory.delete(key);
      try {
        localStorage.removeItem(prefix + key);
      } catch {
        /* nothing to undo */
      }
    },
  };
  const snapshot = (): Array<[string, string]> => {
    const out: Array<[string, string]> = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const value = key?.startsWith(prefix) ? localStorage.getItem(key) : null;
      if (key && value !== null) out.push([key.slice(prefix.length), value]);
    }
    return out;
  };

  // ---- device id (stored → config → generated, `:3308`) --------------------

  let deviceId = '';
  let deviceIdType = 1;
  if (live) {
    const stored = store.get('id');
    const space = stored?.indexOf(' ') ?? -1;
    if (stored && space > 0 && space < stored.length - 1) {
      deviceIdType = Number(stored.slice(0, space));
      deviceId = stored.slice(space + 1);
    } else {
      const own = typeof config.device_id === 'string' ? config.device_id.trim() : '';
      [deviceId, deviceIdType] = own ? [own, 0] : [crypto.randomUUID(), 1];
      store.set('id', `${deviceIdType} ${deviceId}`);
    }
  }

  // ---- delivery --------------------------------------------------------------

  const uaMetrics = live ? JSON.stringify({ _ua: navigator.userAgent }) : '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const env: Env = {
    now: () => Date.now(),
    ...store,
    send(body) {
      const abort = new AbortController();
      const timeout = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
      return fetch(url, {
        method: 'POST',
        // CORS-safelisted: no preflight to the ingestor.
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: abort.signal,
        credentials: 'omit',
        // Lets a request started during pagehide complete (64 KB budget).
        keepalive: body.length < 60_000,
      })
        .then(async (res) => {
          let hasResult = false;
          try {
            const json = JSON.parse(await res.text());
            hasResult = !!json && typeof json === 'object' && !!json.result;
          } catch {
            /* not JSON */
          }
          return { status: res.status, hasResult };
        })
        .finally(() => clearTimeout(timeout));
    },
    wake(at) {
      clearTimeout(timer);
      timer = setTimeout(() => delivery.tick(), Math.max(0, at - Date.now()));
    },
    random: Math.random,
    log,
  };
  const delivery = new Delivery(
    env,
    {
      salt: typeof config?.salt === 'string' ? config.salt : undefined,
      queueSize: Math.max(1, config?.queue_size ?? 1000),
      maxEvents: Math.max(1, config?.max_events ?? 100),
      eventFlushMs: config?.event_flush_ms ?? 500,
    },
    () => ({
      app_key: app,
      device_id: deviceId,
      t: String(deviceIdType),
      sdk_name: SDK_NAME,
      sdk_version: SDK_VERSION,
      av: config.app_version ?? '0.0',
      metrics: uaMetrics,
    }),
  );

  // ---- interceptor chain (D17) ---------------------------------------------

  const chain: Array<{ i: Interceptor; order: number; seq: number }> = [];
  const run = <T>(kind: 'event' | 'request', value: T, feature: Feature): T | null => {
    let v: T | null = value;
    for (const { i } of chain) {
      const fn = i[kind] as ((x: T, ctx: { feature: Feature }) => T | null) | undefined;
      if (!fn) continue;
      try {
        v = fn(v, { feature });
      } catch (err) {
        // Fail closed: an interceptor that breaks may be the consent gate.
        log.error('interceptor failed; dropped', err);
        return null;
      }
      if (v === null) return null;
    }
    return v;
  };

  // ---- plugin host -------------------------------------------------------------

  type Handler = (...args: unknown[]) => unknown;
  const hooks = new Map<string, Handler[]>();
  /** Runs every handler; resolves when the promises they returned settle. */
  const fire = (hook: string, ...args: unknown[]): Promise<unknown> => {
    const pending: unknown[] = [];
    for (const fn of hooks.get(hook) ?? []) {
      try {
        pending.push(
          Promise.resolve(fn(...args)).catch((err: unknown) => log.error(`${hook} handler failed`, err)),
        );
      } catch (err) {
        log.error(`${hook} handler failed`, err);
      }
    }
    return Promise.all(pending);
  };
  const CORE_HOOKS: readonly string[] = ['start', 'pageHidden', 'deviceIdChanging', 'deviceIdChanged'] satisfies HookName[];

  /** The two write paths; both run the interceptor chain (critical rule). */
  const write = {
    request(params: Params, feature: Feature): boolean {
      if (!live) return false;
      const out = run<Params>('request', { ...params }, feature);
      if (out) delivery.enqueue(out);
      return !!out;
    },
    event(e: CountlyEvent, feature: Feature): boolean {
      if (!live) return false;
      const out = run<CountlyEvent>('event', { ...e }, feature);
      if (out) delivery.addEvent({ ...out, count: out.count ?? 1 });
      return !!out;
    },
  };

  const makeHost = (name: string): Host => {
    const scoped: PluginStorage = {
      get: (k) => store.get(`${name}/${k}`),
      set: (k, v) => store.set(`${name}/${k}`, v),
      remove: (k) => store.remove(`${name}/${k}`),
    };
    return {
      config,
      storage: scoped,
      enqueue: write.request,
      addEvent: write.event,
      flush() {
        if (live) delivery.flush();
      },
      intercept(i, order) {
        chain.push({ i, order, seq: chain.length });
        chain.sort((a, b) => a.order - b.order || a.seq - b.seq);
      },
      on(hook, fn) {
        const list = hooks.get(hook) ?? [];
        list.push(fn as Handler);
        hooks.set(hook, list);
      },
      emit(signal) {
        if (CORE_HOOKS.includes(signal)) log.error(`plugin "${name}" cannot emit core hook "${signal}"`);
        else void fire(signal);
      },
      async exclusive(lock, fn) {
        if (!live) return;
        await navigator.locks.request(`countly-${lock}:${app}`, () => fn());
      },
      deviceId: () => deviceId,
      allowed: (feature) => live && run<Params>('request', {}, feature) !== null,
      live,
      now: () => Date.now(),
      log,
    };
  };

  const instance: Record<string, unknown> = {};
  for (const plugin of resolvePlugins(config?.features ?? [], log)) {
    try {
      instance[plugin.name] = guard(plugin.setup(makeHost(plugin.name)), plugin.name, log);
    } catch (err) {
      log.error(`plugin "${plugin.name}" failed to set up; skipped`, err);
    }
  }

  // ---- device id change (`change_id`, `:4632`) ------------------------------

  /** Another tab changed the id: this tab's batched events go out under the old one first. */
  const adoptId = (stored: string | null) => {
    const space = stored?.indexOf(' ') ?? -1;
    if (!stored || space < 1) return;
    const id = stored.slice(space + 1);
    if (!id || id === deviceId) return;
    delivery.flush();
    deviceIdType = Number(stored.slice(0, space));
    deviceId = id;
    log.debug('device id changed in another tab');
  };

  // Changes run one after another, so overlapping calls can't interleave hooks.
  let changing = Promise.resolve();
  const changeDeviceId = (id: string, options?: { merge?: boolean }): Promise<void> =>
    (changing = changing
      .then(async () => {
        const next = typeof id === 'string' ? id.trim() : '';
        if (!live) return;
        if (!next) return log.warn('changeDeviceId: an id is required');
        if (next === deviceId) return;
        const change = { merge: !!options?.merge };
        // Wrap-up under the old id: hooks first (a session's end), then the events.
        await fire('deviceIdChanging', change);
        delivery.flush();
        const old = deviceId;
        [deviceId, deviceIdType] = [next, 0];
        store.set('id', `0 ${next}`);
        // Not a feature: consent never blocks it (`:4685`). Stamped with the new id.
        if (change.merge) write.request({ old_device_id: old }, '');
        await fire('deviceIdChanged', change);
      })
      .catch((err) => log.error('changeDeviceId failed', err)));

  // ---- start -------------------------------------------------------------------

  let resolveReady!: (ok: boolean) => void;
  const ready = new Promise<boolean>((r) => (resolveReady = r));

  if (!live) resolveReady(false);
  else {
    fire('start');
    claimTabId(app)
      .then((tab) => {
        delivery.setTab(tab);
        addEventListener('storage', (e) => {
          if (e.storageArea !== localStorage || !e.key?.startsWith(prefix)) return;
          const key = e.key.slice(prefix.length);
          if (key === 'id') adoptId(e.newValue);
          else delivery.storageChanged(key, e.newValue);
        });
        const hidden = () => {
          fire('pageHidden');
          delivery.flush();
        };
        addEventListener('pagehide', hidden);
        document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && hidden());

        // The one sender for this app across tabs (D6), held until the tab dies.
        navigator.locks.request(`countly-sender:${app}`, () => {
          delivery.setLeader(true, snapshot());
          const poll = () =>
            navigator.locks.query().then((state) => {
              const lockPrefix = `countly-tab:${app}:`;
              const alive = (state.held ?? [])
                .map((l) => l.name ?? '')
                .filter((n) => n.startsWith(lockPrefix))
                .map((n) => n.slice(lockPrefix.length));
              delivery.tabsAlive(alive);
            });
          poll();
          setInterval(poll, ALIVE_POLL_MS);
          return new Promise<never>(() => {});
        });
        resolveReady(true);
      })
      .catch((err) => {
        log.error('could not start', err);
        resolveReady(false);
      });
  }

  return Object.assign(instance, {
    deviceId: () => (live ? deviceId : undefined),
    changeDeviceId,
    flush: () => live && delivery.flush(),
    ready,
  }) as unknown as Countly<P>;
}

/**
 * A per-tab id that survives reloads (sessionStorage) but not tab
 * duplication: a duplicated tab copies sessionStorage, so the id is kept only
 * if this tab can take its lock. The lock, held for the tab's lifetime, tells
 * the sender which tabs are alive.
 */
async function claimTabId(app: string): Promise<string> {
  const storeKey = `cly/${app}/tab`;
  let id: string | null = null;
  try {
    id = sessionStorage.getItem(storeKey);
  } catch {
    /* no sessionStorage: a fresh id per load */
  }
  for (;;) {
    const candidate = id || crypto.randomUUID().slice(0, 8);
    const mine = await new Promise<boolean>((resolve) => {
      navigator.locks.request(`countly-tab:${app}:${candidate}`, { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        return lock ? new Promise<never>(() => {}) : undefined;
      });
    });
    if (mine) {
      try {
        sessionStorage.setItem(storeKey, candidate);
      } catch {
        /* see above */
      }
      return candidate;
    }
    id = null;
  }
}
