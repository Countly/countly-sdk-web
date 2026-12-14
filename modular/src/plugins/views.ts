/**
 * Page views (`@countly/web/views`). Consent feature: `views`.
 *
 * A view is a `[CLY]_view` event (`track_pageview`, `:6533`); its duration is a
 * second `[CLY]_view` event with the same `id` and `dur` (`:8970`). Only time
 * the page is visible counts. Leaving the page reports what is pending, and the
 * clock restarts when the page is visible again, so one view can report its
 * duration in several parts; the server adds them up.
 *
 * `start: 1` marks the first view of a visit: no view in any tab for
 * `visit_timeout` minutes, or the first view after another plugin emitted
 * `sessionBegan`.
 *
 * Emits `viewChanged` when a view replaces another, before the new view's event.
 */

import type { Plugin, SegmentValue } from '../types.js';

const MAX_KEY = 128;
const MAX_VALUE = 256;
const MAX_SEGMENTS = 100;
const VIEW = '[CLY]_view';

export interface ViewsOptions {
  /**
   * Track the page at start and on every history change (`pushState`,
   * `replaceState` to another path, `popstate`) (D30). Default false.
   */
  auto?: boolean;
  /** Add `domain` to view segments (default true, `:6592`). */
  track_domains?: boolean;
  /** Minutes without a view after which the next one starts a visit (default 30). */
  visit_timeout?: number;
}

export interface ViewsApi {
  /** Records a view; `name` defaults to the page path. Ends the previous view. */
  track(name?: string, segments?: Record<string, SegmentValue>): void;
}

interface Current {
  name: string;
  /** The page path when it was tracked: auto tracking compares against it. */
  path: string;
  id: string;
  /** Visible time not yet reported (ms). */
  pending: number;
  /** Since when the page has been visible, or null while hidden. */
  since: number | null;
}

export function views(options: ViewsOptions = {}): Plugin<'views', ViewsApi> {
  return {
    name: 'views',
    setup(host) {
      const timeoutMs = (options.visit_timeout ?? 30) * 60_000;
      let current: Current | null = null;
      let sessionBegan = false;

      const newId = () =>
        Math.floor(Math.random() * 0x1_0000_0000)
          .toString(16)
          .padStart(8, '0') + host.now();

      const visible = () => document.visibilityState === 'visible';

      /** Sends the current view's visible time not yet reported. */
      const report = (minMs: number) => {
        if (!current) return;
        const now = host.now();
        if (current.since !== null) {
          current.pending += now - current.since;
          current.since = visible() ? now : null;
        }
        const secs = Math.floor(current.pending / 1000);
        if (current.pending < minMs || secs < 1) return;
        current.pending -= secs * 1000;
        host.addEvent({ key: VIEW, dur: secs, segmentation: { name: current.name }, id: current.id }, 'views');
      };

      const track = (name?: string, segments?: Record<string, SegmentValue>) => {
        const page = (typeof name === 'string' ? name : location.pathname).slice(0, MAX_KEY);
        if (!page) return host.log.warn('views.track: a view needs a name');
        report(0);
        // Lets per-view plugins (scrolls) wrap up the view that is ending.
        if (current) host.emit('viewChanged');
        const now = host.now();
        const last = Number(host.storage.get('last') ?? 0);
        const seg: Record<string, SegmentValue> = {};
        let n = 0;
        if (segments && typeof segments === 'object') {
          for (const [k, v] of Object.entries(segments)) {
            if (n >= MAX_SEGMENTS) break;
            if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') continue;
            seg[k.slice(0, MAX_KEY)] = typeof v === 'string' ? v.slice(0, MAX_VALUE) : v;
            n++;
          }
        }
        // Built-ins win over the caller's segments (`:6637`).
        Object.assign(seg, { name: page, visit: 1, view: location.pathname.slice(0, MAX_VALUE) });
        if (options.track_domains ?? true) seg.domain = location.hostname;
        if (sessionBegan || now - last > timeoutMs) seg.start = 1;
        const referrer = document.referrer;
        try {
          if (referrer && new URL(referrer).hostname !== location.hostname) seg.referrer = referrer.slice(0, MAX_VALUE);
        } catch {
          /* not a URL */
        }
        const id = newId();
        const sent = host.addEvent(
          { key: VIEW, segmentation: seg, id, ...(current && { pvid: current.id }) },
          'views',
        );
        if (sent) {
          sessionBegan = false;
          host.storage.set('last', String(now));
        }
        // Tracked even when dropped, so the next view still ends this one.
        current = { name: page, path: location.pathname, id, pending: 0, since: visible() ? now : null };
      };

      host.on('sessionBegan', () => {
        sessionBegan = true;
      });

      // A view counts as seen while it is on screen, in any tab.
      const touch = () => current && host.storage.set('last', String(host.now()));
      host.on('pageHidden', () => {
        report(0);
        touch();
      });
      host.on('deviceIdChanging', () => report(0));

      host.on('start', () => {
        document.addEventListener('visibilitychange', () => {
          if (visible() && current && current.since === null) current.since = host.now();
        });
        if (!options.auto) return;
        // Runs inside the page's own history calls: it must never throw there.
        const changed = () => {
          try {
            if (location.pathname !== current?.path) track();
          } catch (err) {
            host.log.error('views: tracking a history change failed', err);
          }
        };
        for (const method of ['pushState', 'replaceState'] as const) {
          const original = history[method];
          history[method] = function (this: History, ...args: Parameters<History['pushState']>) {
            const out = original.apply(this, args);
            changed();
            return out;
          };
        }
        addEventListener('popstate', changed);
        track();
      });

      return { track };
    },
  };
}
