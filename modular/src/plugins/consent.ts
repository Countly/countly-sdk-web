/**
 * Consent (`@countly/web/consent`). Installing it means consent is required
 * (D23): every feature starts opted out, and the gate at interceptor order 0
 * drops any event or request whose feature is not opted in (D17).
 *
 * A change queues a `consent=` request with the state of every reference
 * feature, debounced by 1 s (`_updateConsent`, `:4014`). The choice is stored,
 * so it holds across reloads and tabs that load after it.
 */

import type { Plugin } from '../types.js';

/** The reference's consent features (`featureEnums`, `:270`), alphabetical. */
export const FEATURES = [
  'apm',
  'attribution',
  'clicks',
  'content',
  'crashes',
  'events',
  'feedback',
  'forms',
  'location',
  'push',
  'remote-config',
  'scrolls',
  'sessions',
  'star-rating',
  'users',
  'views',
] as const;

export type ConsentFeature = (typeof FEATURES)[number];

export interface ConsentApi {
  add(features: ConsentFeature | ConsentFeature[]): void;
  remove(features: ConsentFeature | ConsentFeature[]): void;
  has(feature: ConsentFeature): boolean;
}

const DEBOUNCE_MS = 1000;

export function consent(): Plugin<'consent', ConsentApi> {
  return {
    name: 'consent',
    setup(host) {
      const read = (): Set<string> => {
        try {
          const v = JSON.parse(host.storage.get('given') ?? '[]');
          return new Set(Array.isArray(v) ? v.filter((f) => typeof f === 'string') : []);
        } catch {
          return new Set();
        }
      };
      // Re-read on every check: another tab may have changed it.
      const allowed = (feature: string) => feature === '' || read().has(feature);

      host.intercept(
        {
          event: (e, { feature }) => (allowed(feature) ? e : null),
          request: (p, { feature }) => (allowed(feature) ? p : null),
        },
        0,
      );

      let timer: ReturnType<typeof setTimeout> | undefined;
      const changed = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const given = read();
          const state = Object.fromEntries(FEATURES.map((f) => [f, given.has(f)]));
          host.enqueue({ consent: JSON.stringify(state) }, '');
        }, DEBOUNCE_MS);
      };

      const update = (features: ConsentFeature | ConsentFeature[], on: boolean) => {
        const given = read();
        let diff = false;
        for (const f of Array.isArray(features) ? features : [features]) {
          if (!(FEATURES as readonly string[]).includes(f)) {
            host.log.warn(`consent: unknown feature "${f}"`);
            continue;
          }
          if (given.has(f) === on) continue;
          if (on) given.add(f);
          else given.delete(f);
          diff = true;
        }
        if (!diff) return;
        host.storage.set('given', JSON.stringify([...given].sort()));
        changed();
      };

      // A new person on the device consents again (D31, `:4662`). No request:
      // the server has nothing on the new id to withdraw.
      host.on('deviceIdChanged', ({ merge }) => {
        if (merge) return;
        clearTimeout(timer);
        host.storage.remove('given');
      });

      return {
        add: (f) => update(f, true),
        remove: (f) => update(f, false),
        has: (f) => read().has(f),
      };
    },
  };
}
