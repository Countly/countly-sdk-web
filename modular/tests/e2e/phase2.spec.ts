import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';

// This workspace's Countly (`countly-up --with-ingestor`); see ingest.spec.ts.
const SERVER = process.env.COUNTLY_URL ?? 'http://websdk-rust-wasm.localhost:3001';
const APP_KEY = process.env.COUNTLY_APP_KEY ?? 'cbcbe0fb5712ed42bf53705093065be6de9fb782';
const APP_ID = process.env.COUNTLY_APP_ID ?? '6b1bd47c091a9f76ce30b550';
const CLICKHOUSE = process.env.CLICKHOUSE_URL ?? 'http://localhost:8123';
// The stack's MongoDB container: profiles and the app's SDK settings live there.
const MONGO = process.env.MONGO_CONTAINER ?? 'mongodb';

async function clickhouse(sql: string): Promise<string[][]> {
  const res = await fetch(CLICKHOUSE, { method: 'POST', body: `${sql} FORMAT TSV` });
  return (await res.text())
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'));
}

function mongo(db: string, script: string): string {
  return execFileSync('docker', ['exec', MONGO, 'mongosh', '--quiet', db, '--eval', script], { encoding: 'utf8' }).trim();
}

/** The profile of a device id, as `{did, custom}` JSON, or null. */
function profile(did: string): { did: string; name?: string; custom?: Record<string, unknown> } | null {
  const out = mongo(
    'countly',
    `JSON.stringify(db.getCollection('app_users${APP_ID}').findOne({did: ${JSON.stringify(did)}}, {did: 1, name: 1, custom: 1}))`,
  );
  return JSON.parse(out);
}

async function open(page: Page, features: string, deviceId: string) {
  const answers: Array<{ status: number; body: string }> = [];
  page.on('response', async (res) => {
    if (res.url() === `${SERVER}/i`) answers.push({ status: res.status(), body: await res.text() });
  });
  const query = new URLSearchParams({ app: APP_KEY, url: SERVER, features, device_id: deviceId });
  await page.goto(`/tests/pages/index.html?${query}`);
  await page.waitForFunction(() => 'ready' in window);
  expect(await page.evaluate(() => (window as any).ready)).toBe(true);
  return answers;
}

test('a view and its duration, user properties and a merge reach the server', async ({ page }) => {
  const run = `e2e2_${Date.now()}`;
  const first = `${run}_anon`;
  const known = `${run}_user`;
  const answers = await open(page, 'views,users,events', first);

  await page.evaluate((run) => {
    const c = (window as any).countly;
    c.views.track(`${run}_home`);
    c.users.details({ name: 'Ada', custom: { plan: 'pro' } });
    c.users.increment('visits');
    c.users.save();
  }, run);
  await page.waitForTimeout(1_500);
  // The next view ends the first one and reports its duration.
  await page.evaluate((run) => (window as any).countly.views.track(`${run}_cart`), run);
  await page.evaluate((known) => (window as any).countly.changeDeviceId(known, { merge: true }), known);
  await page.evaluate((run) => (window as any).countly.events.add({ key: `${run}_after_merge` }), run);
  await page.evaluate(() => (window as any).countly.flush());

  await expect.poll(() => answers.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(4);
  for (const a of answers) expect(a.status, a.body).toBe(200);

  // Views, under the first device id. The server stores a view's duration as
  // its own `[CLY]_view_update` row.
  await expect
    .poll(
      async () =>
        clickhouse(
          `SELECT e, n, toString(sg.start), toString(dur) FROM countly_drill.drill_events ` +
            `WHERE a = '${APP_ID}' AND e IN ('[CLY]_view', '[CLY]_view_update') AND did = '${first}' ORDER BY ts, e DESC`,
        ),
      { timeout: 30_000 },
    )
    .toEqual([
      ['[CLY]_view', `${run}_home`, '1', '0'],
      // Sent just before the next view, sometimes in the same millisecond.
      ['[CLY]_view_update', `${run}_home`, '', expect.stringMatching(/^[1-9]\d*$/)],
      ['[CLY]_view', `${run}_cart`, '', '0'],
    ]);

  // Users and merge: one profile, under the new id, with the properties set before the merge.
  await expect.poll(() => profile(first), { timeout: 30_000 }).toBeNull();
  const merged = profile(known);
  expect(merged).toMatchObject({ did: known, name: 'Ada', custom: { plan: 'pro', visits: 1 } });
  await expect
    .poll(
      async () =>
        clickhouse(
          `SELECT n FROM countly_drill.drill_events WHERE a = '${APP_ID}' AND did = '${known}' AND e = '[CLY]_custom'`,
        ),
      { timeout: 30_000 },
    )
    .toEqual([[`${run}_after_merge`]]);
});

test('server config from the real /o/sdk: tracking off stops every event', async ({ page }) => {
  const run = `e2e2sc_${Date.now()}`;
  const set = (config: object | null) =>
    mongo(
      'countly_out',
      config
        ? `db.sdk_configs.updateOne({_id: '${APP_ID}'}, {$set: {config: ${JSON.stringify(config)}}}, {upsert: true})`
        : `db.sdk_configs.updateOne({_id: '${APP_ID}'}, {$unset: {config: ''}})`,
    );
  set({ tracking: false });
  try {
    await open(page, 'serverConfig,events', `${run}_device`);
    await expect.poll(() => page.evaluate(() => (window as any).countly.serverConfig.get())).toEqual({ tracking: false });
    await page.evaluate((run) => (window as any).countly.events.add({ key: `${run}_dropped` }), run);
    await page.evaluate(() => (window as any).countly.flush());
    await page.waitForTimeout(3_000);
    expect(
      await clickhouse(`SELECT n FROM countly_drill.drill_events WHERE a = '${APP_ID}' AND did = '${run}_device'`),
    ).toEqual([]);
  } finally {
    set(null);
  }
});
