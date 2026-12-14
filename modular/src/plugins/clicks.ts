/**
 * Click heatmap data (`@countly/web/clicks`). Consent feature: `clicks`.
 *
 * Each click is a `[CLY]_action` event of type `click` with its page
 * coordinates and the document size (`track_clicks`, `:6674`), at most one per
 * second. The dashboard's heatmap overlay cannot draw them on a site using
 * this SDK (D34); the data is collected all the same.
 */

import type { Plugin } from '../types.js';

const THROTTLE_MS = 1000;

export interface ClicksOptions {
  /** Where to listen (default `document`). */
  root?: EventTarget;
  /** Add `domain` (default true, `:6711`). */
  track_domains?: boolean;
}

/** Document width and height as the reference measures them (`:1246`). */
function docSize(): { width: number; height: number } {
  const b = document.body;
  const d = document.documentElement;
  return {
    width: Math.max(b?.scrollWidth ?? 0, b?.offsetWidth ?? 0, d?.clientWidth ?? 0, d?.scrollWidth ?? 0, d?.offsetWidth ?? 0),
    height: Math.max(b?.scrollHeight ?? 0, b?.offsetHeight ?? 0, d?.clientHeight ?? 0, d?.scrollHeight ?? 0, d?.offsetHeight ?? 0),
  };
}

export function clicks(options: ClicksOptions = {}): Plugin<'clicks', Record<string, never>> {
  return {
    name: 'clicks',
    setup(host) {
      let last = -Infinity;
      host.on('start', () => {
        (options.root ?? document).addEventListener('click', (e) => {
          const now = host.now();
          if (now - last < THROTTLE_MS) return;
          last = now;
          const { pageX, pageY } = e as MouseEvent;
          host.addEvent(
            {
              key: '[CLY]_action',
              segmentation: {
                type: 'click',
                x: Math.round(pageX),
                y: Math.round(pageY),
                ...docSize(),
                view: location.pathname,
                ...((options.track_domains ?? true) && { domain: location.hostname }),
              },
            },
            'clicks',
          );
        });
      });
      return {};
    },
  };
}
