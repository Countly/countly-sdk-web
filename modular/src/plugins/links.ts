/**
 * Link clicks (`@countly/web/links`). Consent feature: `clicks`, as the
 * reference (`track_links`, `:6751`).
 *
 * A click on or inside an `<a>` sends a `linkClick` event with the link's
 * `href`, `text` and `id`. It is a custom event, so the server's event lists
 * apply to it.
 */

import type { Plugin } from '../types.js';

const MAX_VALUE = 256;

export interface LinksOptions {
  /** Where to listen (default `document`). */
  root?: EventTarget;
}

export function links(options: LinksOptions = {}): Plugin<'links', Record<string, never>> {
  return {
    name: 'links',
    setup(host) {
      host.on('start', () => {
        (options.root ?? document).addEventListener('click', (e) => {
          const target = e.target as Element | null;
          const a = target && typeof target.closest === 'function' ? target.closest('a') : null;
          if (!a) return;
          host.addEvent(
            {
              key: 'linkClick',
              segmentation: {
                href: a.href.slice(0, MAX_VALUE),
                text: (a.innerText ?? '').slice(0, MAX_VALUE),
                id: a.id,
                view: location.pathname,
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
