/**
 * Remote config and A/B variants (`@countly/web/remote-config`). Consent
 * feature: `remote-config`.
 *
 * Values come from `GET /o/sdk?method=rc&oi=1` (D35): `oi=1` enrolls the user
 * in the A/B tests behind the values returned (`:6294`). They are fetched at
 * start and after any device-id change unless `auto: false` (D36), and kept in
 * this plugin's storage, so every tab reads the same values and a reload has
 * them before its own fetch. `get` never waits for the network.
 */

import type { Plugin } from '../types.js';

type Values = Record<string, unknown>;

export interface RemoteConfigOptions {
  /** Fetch at start and after a device-id change (default true, D36). */
  auto?: boolean;
}

export interface RemoteConfigApi {
  /** One value, or all of them; from storage. */
  get(key?: string): unknown;
  /**
   * Fetches again. With `keys`, only those are fetched and merged into the
   * stored values; with `omit`, all but those; with neither, the stored values
   * are replaced (`:6347`). Resolves when done; a failure keeps what is stored.
   */
  fetch(keys?: string[], omit?: string[]): Promise<void>;
  /** Enrolls the user in the A/B tests behind `keys` (`method=ab`, `:6378`). */
  enroll(keys: string[]): Promise<void>;
  /** Settles once the first fetch has finished, whether or not it succeeded. */
  readonly ready: Promise<void>;
}

const TIMEOUT_MS = 30_000;

const record = (v: unknown): Values | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Values) : undefined;

const strings = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.length ? v.filter((k): k is string => typeof k === 'string') : undefined;

export function remoteConfig(options: RemoteConfigOptions = {}): Plugin<'remoteConfig', RemoteConfigApi> {
  return {
    name: 'remoteConfig',
    setup(host) {
      const base = host.config.url.trim().replace(/\/+$/, '');
      let raw: string | null = null;
      let values: Values = {};
      // Re-read on use: another tab may have fetched newer values.
      const read = (): Values => {
        const now = host.storage.get('values');
        if (now !== raw) {
          raw = now;
          try {
            values = record(JSON.parse(now ?? 'null')) ?? {};
          } catch {
            values = {};
          }
        }
        return values;
      };

      const call = async (params: Record<string, string>): Promise<unknown> => {
        const query = new URLSearchParams({
          ...params,
          app_key: host.config.app_key,
          device_id: host.deviceId(),
          av: host.config.app_version ?? '0.0',
        });
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
        try {
          const res = await fetch(`${base}/o/sdk?${query}`, { credentials: 'omit', signal: abort.signal });
          if (!res.ok) throw new Error(`answered ${res.status}`);
          return await res.json();
        } finally {
          clearTimeout(timer);
        }
      };

      const fetchValues = async (keys?: string[], omit?: string[]): Promise<void> => {
        if (!host.allowed('remote-config')) return host.log.debug('remoteConfig: no consent; stored values kept');
        const k = strings(keys);
        const o = strings(omit);
        const params: Record<string, string> = { method: 'rc', oi: '1' };
        if (k) params.keys = JSON.stringify(k);
        if (o) params.omit_keys = JSON.stringify(o);
        // Targeting by device metrics only with sessions consent (`:6306`).
        if (host.allowed('sessions')) {
          params.metrics = JSON.stringify({
            _app_version: host.config.app_version ?? '0.0',
            _ua: navigator.userAgent,
            _resolution: `${screen.width}x${screen.height}`,
            _locale: navigator.language,
          });
        }
        try {
          const got = record(await call(params));
          if (!got) throw new Error('answered without values');
          const next = k || o ? { ...read(), ...got } : got;
          host.storage.set('values', JSON.stringify(next));
        } catch (err) {
          host.log.warn('remoteConfig: could not fetch values', err);
        }
      };

      let resolveReady!: () => void;
      const ready = new Promise<void>((r) => (resolveReady = r));
      if (options.auto === false || !host.live) resolveReady();

      host.on('start', () => {
        if (options.auto === false) return;
        void fetchValues().finally(resolveReady);
      });
      host.on('deviceIdChanged', ({ merge }) => {
        // The values were the old user's (`:4703`).
        if (!merge) host.storage.remove('values');
        if (options.auto !== false) void fetchValues();
      });

      return {
        get(key) {
          const all = read();
          return key === undefined ? { ...all } : all[key];
        },
        fetch: (keys, omit) => fetchValues(keys, omit),
        async enroll(keys) {
          const k = strings(keys);
          if (!k) return host.log.warn('remoteConfig.enroll: keys are required');
          if (!host.allowed('remote-config')) return;
          try {
            await call({ method: 'ab', keys: JSON.stringify(k) });
          } catch (err) {
            host.log.warn('remoteConfig: could not enroll', err);
          }
        },
        ready,
      };
    },
  };
}
