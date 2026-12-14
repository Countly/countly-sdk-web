/**
 * Scroll heatmap data (`@countly/web/scrolls`). Consent feature: `scrolls`.
 *
 * Records how far down the page the user got: the furthest scroll position
 * plus the viewport height (`_processScroll`, `:10897`). It is sent as one
 * `[CLY]_action` event of type `scroll` per view, at the first time the page is
 * hidden or when `views` announces a new view (`viewChanged`), whichever comes
 * first; then the next view is measured (`:6544`). Like clicks, the
 * dashboard's overlay cannot draw it (D34).
 */

import type { Plugin } from '../types.js';

export interface ScrollsOptions {
  /** What scrolls (default `window`). */
  root?: EventTarget;
  /** Add `domain` (default true). */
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

/** The visible height (`:1266`): the smallest of the reported heights. */
function viewportHeight(): number {
  const b = document.body;
  const d = document.documentElement;
  const heights = [b?.clientHeight, b?.offsetHeight, d?.clientHeight, d?.offsetHeight, innerHeight].filter(
    (h): h is number => typeof h === 'number' && h > 0,
  );
  return heights.length ? Math.min(...heights) : 0;
}

export function scrolls(options: ScrollsOptions = {}): Plugin<'scrolls', Record<string, never>> {
  return {
    name: 'scrolls',
    setup(host) {
      let top = 0;
      /** The path of the view being measured, or null once its depth was sent. */
      let path: string | null = null;

      const measure = () => {
        top = Math.max(top, scrollY || 0, document.body?.scrollTop ?? 0, document.documentElement?.scrollTop ?? 0);
      };

      /** Sends this view's depth, once. */
      const send = () => {
        if (path === null) return;
        const view = path;
        path = null;
        measure();
        host.addEvent(
          {
            key: '[CLY]_action',
            segmentation: {
              type: 'scroll',
              y: Math.round(top + viewportHeight()),
              ...docSize(),
              view,
              ...((options.track_domains ?? true) && { domain: location.hostname }),
            },
          },
          'scrolls',
        );
      };

      host.on('start', () => {
        (options.root ?? window).addEventListener('scroll', measure, { passive: true });
        path = location.pathname;
      });
      host.on('pageHidden', send);
      host.on('viewChanged', () => {
        send();
        top = 0;
        path = location.pathname;
      });
      return {};
    },
  };
}
