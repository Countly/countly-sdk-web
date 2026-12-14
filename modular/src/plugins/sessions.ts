/**
 * Sessions (`@countly/web/sessions`). Consent feature: `sessions`.
 *
 * One session is shared by every tab of the app, as with the reference's
 * session cookie (`:4538`): a reload or a new tab within `cookie_timeout`
 * continues it. Its state lives in this plugin's storage:
 *
 *   d  active time not yet reported (ms)
 *   a  when some tab last accounted for active time
 *   e  expiry: with no active tab until then, the next one starts a new session
 *
 * Every tab whose page is active (visible, focused, input within
 * `inactivity`) accounts the time since `a` once per tick, under a cross-tab
 * lock, so two active windows never count the same second twice. Hidden,
 * blurred or idle time is not counted, matching the reference's
 * `_stop_time` / `_start_time` (`:6419`).
 */

import type { Host, Plugin } from '../types.js';

export interface SessionsOptions {
  /** Start a session on load (default true). Otherwise call `begin()`. */
  auto?: boolean;
  /** Seconds between `session_duration` reports (default 60). */
  session_update?: number;
  /** Minutes a session survives with no active tab (default 30). */
  cookie_timeout?: number;
  /** Minutes without input before the page counts as idle (default 20). */
  inactivity?: number;
  /** Extra or overriding device metrics for `begin_session`. */
  metrics?: Record<string, string | number>;
}

export interface SessionsApi {
  begin(): void;
  end(): void;
}

interface State {
  d: number;
  a: number;
  e: number;
}

const TICK_MS = 1000;

export function sessions(options: SessionsOptions = {}): Plugin<'sessions', SessionsApi> {
  return {
    name: 'sessions',
    setup(host) {
      const updateMs = (options.session_update ?? 60) * 1000;
      const timeoutMs = (options.cookie_timeout ?? 30) * 60_000;
      const idleMs = (options.inactivity ?? 20) * 60_000;
      let started = false;
      let live = false;
      let lastInput = 0;

      const read = (): State | null => {
        try {
          const s = JSON.parse(host.storage.get('state') ?? 'null');
          return s && typeof s.d === 'number' && typeof s.a === 'number' && typeof s.e === 'number' ? s : null;
        } catch {
          return null;
        }
      };
      const write = (s: State) => host.storage.set('state', JSON.stringify(s));

      const active = () =>
        live &&
        document.visibilityState === 'visible' &&
        document.hasFocus() &&
        host.now() - lastInput < idleMs;

      /** Adds this tab's active time and reports it once a full period is due. */
      const account = (s: State, now: number, reportAll: boolean) => {
        // A gap with no active tab (all hidden, machine asleep) is not counted.
        s.d += Math.max(0, Math.min(now - s.a, 2 * TICK_MS));
        s.a = now;
        s.e = now + timeoutMs;
        if (s.d >= (reportAll ? 1000 : updateMs)) {
          const secs = Math.floor(s.d / 1000);
          if (host.enqueue({ session_duration: String(secs) }, 'sessions')) s.d -= secs * 1000;
        }
      };

      const step = (wasActive: boolean) => {
        const now = host.now();
        const s = read();
        if (!s || s.e <= now) {
          if (!started) return;
          const begun = host.enqueue({ begin_session: '1', metrics: JSON.stringify(metrics(host, options)) }, 'sessions');
          if (begun) {
            write({ d: 0, a: now, e: now + timeoutMs });
            host.emit('sessionBegan');
          }
          return;
        }
        if (!wasActive) return;
        account(s, now, false);
        write(s);
      };

      const tick = () => {
        const wasActive = active();
        void host.exclusive('session', () => step(wasActive));
      };

      host.on('start', () => {
        live = true;
        lastInput = host.now();
        // Time up to a change to inactive is still counted.
        const settle = () => {
          const s = read();
          if (s && s.e > host.now()) {
            account(s, host.now(), false);
            write(s);
          }
        };
        const input = () => {
          const wasIdle = host.now() - lastInput >= idleMs;
          lastInput = host.now();
          if (wasIdle) tick();
        };
        for (const type of ['mousemove', 'click', 'keydown', 'scroll'] as const) {
          addEventListener(type, input, { passive: true, capture: true });
        }
        addEventListener('blur', () => settle());
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'hidden') settle();
          else tick();
        });
        setInterval(tick, TICK_MS);
        if (options.auto ?? true) {
          started = true;
          tick();
        }
      });

      // Leaving: report what is pending now; the session itself survives the
      // unload for `cookie_timeout`, so a reload continues it (`:4585`).
      host.on('pageHidden', () => {
        const s = read();
        if (!s || s.e <= host.now()) return;
        account(s, host.now(), true);
        write(s);
      });

      const end = () => {
        started = false;
        return host.exclusive('session', () => {
          const now = host.now();
          const s = read();
          if (!s || s.e <= now) {
            host.log.debug('sessions.end: no session in progress');
            return;
          }
          if (active()) account(s, now, false);
          // Events recorded in the session go out before its end.
          host.flush();
          const ended = host.enqueue(
            { end_session: '1', session_duration: String(Math.floor(s.d / 1000)) },
            'sessions',
          );
          if (ended) host.storage.remove('state');
        });
      };

      // A new person on the device (`:4650`): the old session ends under the
      // old id, and a running session begins again under the new one.
      let resume = false;
      host.on('deviceIdChanging', ({ merge }) => {
        if (merge) return;
        resume = started;
        return end();
      });
      host.on('deviceIdChanged', ({ merge }) => {
        if (merge || !resume) return;
        started = true;
        tick();
      });

      return {
        begin() {
          started = true;
          tick();
        },
        end() {
          void end();
        },
      };
    },
  };
}

/** Device metrics for `begin_session` (reference `_getMetrics`, `:9908`). */
function metrics(host: Host, options: SessionsOptions): Record<string, string | number> {
  const ua = navigator.userAgent;
  const m: Record<string, string | number> = {
    _app_version: host.config.app_version ?? '0.0',
    _ua: ua,
    _resolution: `${screen.width}x${screen.height}`,
    _density: devicePixelRatio,
    _locale: navigator.language,
    _device_type: /iPad|Tablet/i.test(ua) ? 'tablet' : /Mobi|Android/i.test(ua) ? 'mobile' : 'desktop',
  };
  const safari = /Version\/([\d.]+).*Safari/.exec(ua);
  const browser =
    /(Edg)\/([\d.]+)/.exec(ua) ??
    /(OPR)\/([\d.]+)/.exec(ua) ??
    /(Chrome)\/([\d.]+)/.exec(ua) ??
    /(Firefox)\/([\d.]+)/.exec(ua) ??
    (safari && [safari[0], 'Safari', safari[1]]);
  if (browser) {
    m._browser = ({ Edg: 'Edge', OPR: 'Opera' } as Record<string, string>)[browser[1]] ?? browser[1];
    m._browser_version = browser[2];
  }
  const os = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
  if (os) m._os = os;
  return { ...m, ...options.metrics };
}
