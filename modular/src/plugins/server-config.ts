/**
 * SDK behaviour settings from the server (`@countly/web/server-config`).
 *
 * Fetches `/o/sdk?method=sc` (`_getAndSetServerConfig`, `:2690`) at start and
 * whenever the stored copy is older than `scui` hours (at least 4), one tab at
 * a time. The copy lives in this plugin's storage, so every tab applies the
 * same settings and a reload applies them before the next fetch.
 *
 * It is an interceptor at order 10, after consent (D17), and it can only drop
 * or filter, never add (D15). Only keys an interceptor can enforce are honoured
 * (D29): `tracking`; `st`, `vt`, `cet`, `crt` per feature; the event allow and
 * block lists `eb`/`ew` and segmentation lists `sb`/`sw`/`esb`/`esw` on every
 * key outside `[CLY]_` (`:5363`); the user-property lists `upb`/`upw` (`:5426`). Every other
 * key, `cr` included (D23), is ignored. Until the first fetch, nothing is
 * filtered.
 */

import type { CountlyEvent, Params, Plugin, SegmentValue } from '../types.js';

type Config = Record<string, unknown>;

export interface ServerConfigApi {
  /** The settings last fetched, or null before the first fetch. */
  get(): Config | null;
}

const CHECK_MS = 15 * 60_000;
const TIMEOUT_MS = 30_000;
/** The setting that switches each feature off. */
const GATES: Record<string, string> = { sessions: 'st', views: 'vt', events: 'cet', crashes: 'crt' };

/** Blacklist wins: a non-empty one ignores the whitelist (`:5363`). */
function allowed(key: string, black: unknown, white: unknown): boolean {
  if (Array.isArray(black) && black.length) return !black.includes(key);
  if (Array.isArray(white) && white.length) return white.includes(key);
  return true;
}

function only<T>(obj: Record<string, T>, black: unknown, white: unknown): Record<string, T> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => allowed(k, black, white)));
}

const record = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

export function serverConfig(): Plugin<'serverConfig', ServerConfigApi> {
  return {
    name: 'serverConfig',
    setup(host) {
      let raw: string | null = null;
      let cached: { at: number; c: Config } | null = null;
      // Re-read on use: another tab may have fetched a newer copy.
      const read = () => {
        const now = host.storage.get('config');
        if (now !== raw) {
          raw = now;
          try {
            const parsed = JSON.parse(now ?? 'null');
            cached = parsed && typeof parsed.at === 'number' && record(parsed.c) ? parsed : null;
          } catch {
            cached = null;
          }
        }
        return cached;
      };

      /** Drops the write if tracking or its feature is off. */
      const gate = (c: Config, feature: string) =>
        c.tracking !== false && !(GATES[feature] && c[GATES[feature]] === false);

      host.intercept(
        {
          event(e: CountlyEvent, { feature }) {
            const c = read()?.c;
            if (!c) return e;
            if (!gate(c, feature)) return null;
            // The lists apply to every key outside `[CLY]_`, whichever plugin sent
            // it (`linkClick`, `formSubmit`), as `_add_cly_events` does (`:5312`).
            if (e.key.startsWith('[CLY]_')) return e;
            if (!allowed(e.key, c.eb, c.ew)) return null;
            if (!e.segmentation) return e;
            let seg: Record<string, SegmentValue> = only(e.segmentation, c.sb, c.sw);
            seg = only(seg, record(c.esb)?.[e.key], record(c.esw)?.[e.key]);
            return { ...e, segmentation: seg };
          },
          request(p: Params, { feature }) {
            const c = read()?.c;
            if (!c) return p;
            if (!gate(c, feature)) return null;
            if (!p.user_details) return p;
            let user: Record<string, unknown>;
            try {
              user = JSON.parse(p.user_details);
            } catch {
              return p;
            }
            const out = only(user, c.upb, c.upw);
            const custom = record(user.custom);
            // `custom` is a container, not a property: its keys are filtered instead.
            if (custom) out.custom = only(custom, c.upb, c.upw);
            return { ...p, user_details: JSON.stringify(out) };
          },
        },
        10,
      );

      const base = host.config.url.trim().replace(/\/+$/, '');
      const refresh = (force: boolean) =>
        host.exclusive('server-config', async () => {
          const stored = read();
          const everyMs = Math.max(4, Number(stored?.c.scui) || 4) * 3_600_000;
          if (!force && stored && host.now() - stored.at < everyMs) return;
          const query = new URLSearchParams({
            method: 'sc',
            app_key: host.config.app_key,
            device_id: host.deviceId(),
            av: host.config.app_version ?? '0.0',
          });
          const abort = new AbortController();
          const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
          try {
            const res = await fetch(`${base}/o/sdk?${query}`, { credentials: 'omit', signal: abort.signal });
            const c = record(res.ok ? ((await res.json()) as Config)?.c : undefined);
            if (!c) throw new Error(`answered ${res.status} without settings`);
            host.storage.set('config', JSON.stringify({ at: host.now(), c }));
          } catch (err) {
            // Kept: the stored copy (if any) stays in force; the next check retries.
            host.log.warn('serverConfig: could not fetch settings', err);
          } finally {
            clearTimeout(timer);
          }
        });

      host.on('start', () => {
        void refresh(false);
        setInterval(() => void refresh(false), CHECK_MS);
      });
      // Settings can be per user (`:4697`).
      host.on('deviceIdChanged', () => void refresh(true));

      return {
        get: () => {
          const c = read()?.c;
          return c ? { ...c } : null;
        },
      };
    },
  };
}
