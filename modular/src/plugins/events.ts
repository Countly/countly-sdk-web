/**
 * Custom events (`@countly/web/events`). Consent feature: `events`.
 *
 * Validation and truncation follow the reference's `truncateObject` (`:458`):
 * keys 128 chars, string values 256, at most 100 segments; values that are not
 * primitives (or arrays of them) are dropped.
 */

import type { CountlyEvent, Plugin, SegmentValue } from '../types.js';

const MAX_KEY = 128;
const MAX_VALUE = 256;
const MAX_SEGMENTS = 100;

export interface EventsApi {
  add(event: CountlyEvent): void;
  /** Starts timing `key`; `end(key)` records it with `dur` in seconds. */
  start(key: string): void;
  end(key: string, event?: Omit<CountlyEvent, 'key' | 'dur'>): void;
}

function primitive(v: unknown): string | number | boolean | undefined {
  if (typeof v === 'string') return v.slice(0, MAX_VALUE);
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'boolean') return v;
  return undefined;
}

function segmentation(seg: unknown): Record<string, SegmentValue> | undefined {
  if (!seg || typeof seg !== 'object' || Array.isArray(seg)) return undefined;
  const out: Record<string, SegmentValue> = {};
  let n = 0;
  for (const [k, v] of Object.entries(seg)) {
    if (n >= MAX_SEGMENTS) break;
    const value = Array.isArray(v)
      ? (v.map(primitive).filter((x) => x !== undefined) as Array<string | number | boolean>)
      : primitive(v);
    if (value === undefined) continue;
    out[k.slice(0, MAX_KEY)] = value;
    n++;
  }
  return n ? out : undefined;
}

const finite = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? n : undefined);

export function events(): Plugin<'events', EventsApi> {
  return {
    name: 'events',
    setup(host) {
      const timed = new Map<string, number>();
      const add = (e: CountlyEvent) => {
        const key = typeof e?.key === 'string' ? e.key.trim().slice(0, MAX_KEY) : '';
        if (!key) {
          host.log.warn('events.add: key is required, event ignored');
          return;
        }
        // Copied now, so later mutation of the caller's object is not recorded.
        const out: CountlyEvent = { key, count: finite(e.count) ?? 1 };
        const sum = finite(e.sum);
        const dur = finite(e.dur);
        const seg = segmentation(e.segmentation);
        if (sum !== undefined) out.sum = sum;
        if (dur !== undefined) out.dur = dur;
        if (seg) out.segmentation = seg;
        host.addEvent(out, 'events');
      };
      return {
        add,
        start(key) {
          if (timed.has(key)) host.log.warn(`events.start: "${key}" is already being timed`);
          else timed.set(key, host.now());
        },
        end(key, event) {
          const began = timed.get(key);
          if (began === undefined) {
            host.log.warn(`events.end: "${key}" was not started`);
            return;
          }
          timed.delete(key);
          add({ ...event, key, dur: Math.round((host.now() - began) / 1000) });
        },
      };
    },
  };
}
