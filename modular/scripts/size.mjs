// Per-entry size report (D21). Budgets are fixed after slice 1 at the
// measured size + 10% (D24).

import { readFileSync } from 'node:fs';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

/**
 * Brotli bytes per entry, measured + 10% (D24): sessions, events, consent at
 * slice 1 (1035 / 530 / 496); the core and views, users, server-config at
 * phase 2 (4669 / 862 / 783 / 938); the core and views again, and crashes,
 * remote-config, clicks, scrolls, links, forms at phase 3 (4689 / 875 / 901 /
 * 834 / 339 / 432 / 218 / 1377).
 */
const BUDGETS = {
  index: 5158,
  sessions: 1139,
  events: 583,
  consent: 546,
  views: 963,
  users: 861,
  'server-config': 1032,
  crashes: 991,
  'remote-config': 917,
  clicks: 373,
  scrolls: 475,
  links: 240,
  forms: 1515,
};

const root = new URL('..', import.meta.url).pathname;
const brotli = (buf) => brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;

let over = false;
const rows = ['index', 'sessions', 'events', 'consent', 'views', 'users', 'server-config', 'crashes', 'remote-config', 'clicks', 'scrolls', 'links', 'forms'].map((name) => {
  const buf = readFileSync(`${root}dist/${name}.js`);
  const row = { entry: name, raw: buf.length, gzip: gzipSync(buf, { level: 9 }).length, brotli: brotli(buf) };
  const budget = BUDGETS[name];
  row.budget = budget ?? '(report only)';
  if (budget !== undefined && row.brotli > budget) over = true;
  return row;
});

console.table(rows);
if (over) {
  console.error('an entry is over its brotli budget');
  process.exit(1);
}
