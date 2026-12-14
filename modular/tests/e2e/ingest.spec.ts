import { expect, test } from '@playwright/test';

// This workspace's Countly, started with `countly-up --with-ingestor`.
const SERVER = process.env.COUNTLY_URL ?? 'http://websdk-rust-wasm.localhost:3001';
// App "websdk-rust-wasm e2e" in the dev stack.
const APP_KEY = process.env.COUNTLY_APP_KEY ?? 'cbcbe0fb5712ed42bf53705093065be6de9fb782';
const APP_ID = process.env.COUNTLY_APP_ID ?? '6b1bd47c091a9f76ce30b550';
// The stack's ClickHouse, where the ingestor's events land.
const CLICKHOUSE = process.env.CLICKHOUSE_URL ?? 'http://localhost:8123';

async function drillEvents(prefix: string): Promise<string[]> {
  const sql =
    `SELECT n FROM countly_drill.drill_events WHERE a = '${APP_ID}' ` +
    `AND startsWith(n, '${prefix}') ORDER BY ts FORMAT TSV`;
  const res = await fetch(CLICKHOUSE, { method: 'POST', body: sql });
  return (await res.text()).split('\n').filter(Boolean);
}

test('consent, a session and events reach drill_events through the real ingestor', async ({ page }) => {
  const answers: Array<{ params: URLSearchParams; status: number; body: string }> = [];
  page.on('response', async (res) => {
    if (res.url() !== `${SERVER}/i`) return;
    answers.push({ params: new URLSearchParams(res.request().postData() ?? ''), status: res.status(), body: await res.text() });
  });

  const run = `e2e_${Date.now()}`;
  const query = new URLSearchParams({ app: APP_KEY, url: SERVER, features: 'consent,sessions,events', early: `${run}_before_consent` });
  await page.goto(`/tests/pages/index.html?${query}`);
  await page.waitForFunction(() => 'ready' in window);
  expect(await page.evaluate(() => (window as any).ready)).toBe(true);
  await page.waitForTimeout(1500);
  expect(answers).toEqual([]);

  await page.evaluate((run) => {
    const c = (window as any).countly;
    c.consent.add(['sessions', 'events']);
    c.events.add({ key: `${run}_purchase`, count: 2, sum: 19.9, dur: 3, segmentation: { plan: 'pro', trial: false } });
  }, run);
  await expect.poll(() => answers.some((a) => a.params.get('begin_session') === '1')).toBe(true);
  await page.evaluate(() => (window as any).countly.sessions.end());

  await expect.poll(() => answers.some((a) => a.params.get('end_session') === '1')).toBe(true);
  await expect.poll(() => answers.some((a) => a.params.get('consent'))).toBe(true);
  for (const a of answers) {
    expect(a.status, a.body).toBe(200);
    expect(JSON.parse(a.body).result).toBe('Success');
  }

  await expect.poll(() => drillEvents(run), { timeout: 30_000 }).toEqual([`${run}_purchase`]);
  console.log(`run=${run} device_id=${await page.evaluate(() => (window as any).countly.deviceId())}`);
});
