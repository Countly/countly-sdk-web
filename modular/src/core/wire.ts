/** Wire encoding for `/i`: form encoding, key order, checksum, local time. */

import type { Params } from '../types.js';

/**
 * `k=encodeURIComponent(v)` pairs sorted by key and joined with `&`. Keys are
 * SDK constants and are not encoded, as in the reference (`prepareParams`,
 * `:729`); the server-side checksum is computed over this exact string.
 */
export function form(params: Params): string {
  return Object.keys(params)
    .sort()
    .map((k) => `${k}=${encodeURIComponent(params[k])}`)
    .join('&');
}

/**
 * Adds `rr` (the queue length at send time) to an encoded, sorted body,
 * keeping key order, and appends `checksum256` when a salt is configured.
 * Both are only known at send time, so they are applied here.
 */
export async function finalize(body: string, rr: number, salt?: string): Promise<string> {
  const parts = body.split('&').filter(Boolean);
  parts.push(`rr=${rr}`);
  const key = (p: string) => p.slice(0, p.indexOf('='));
  parts.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const data = parts.join('&');
  if (salt === undefined) return data;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data + salt));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${data}&checksum256=${hex.toUpperCase()}`;
}

/** Local hour (0-23) and day of week (0 = Sunday) of an instant. */
export function hourDow(ms: number): { hour: number; dow: number } {
  const d = new Date(ms);
  return { hour: d.getHours(), dow: d.getDay() };
}
