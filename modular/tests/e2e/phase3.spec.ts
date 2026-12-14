import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';

// This workspace's Countly (`countly-up --with-ingestor`); see ingest.spec.ts.
const SERVER = process.env.COUNTLY_URL ?? 'http://websdk-rust-wasm.localhost:3001';
const APP_KEY = process.env.COUNTLY_APP_KEY ?? 'cbcbe0fb5712ed42bf53705093065be6de9fb782';
const APP_ID = process.env.COUNTLY_APP_ID ?? '6b1bd47c091a9f76ce30b550';
const CLICKHOUSE = process.env.CLICKHOUSE_URL ?? 'http://localhost:8123';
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

async function open(page: Page, features: string, deviceId: string, opts?: object) {
  const answers: Array<{ status: number; body: string }> = [];
  page.on('response', async (res) => {
    if (res.url() === `${SERVER}/i`) answers.push({ status: res.status(), body: await res.text() });
  });
  const query = new URLSearchParams({ app: APP_KEY, url: SERVER, features, device_id: deviceId });
  if (opts) query.set('opts', JSON.stringify(opts));
  await page.goto(`/tests/pages/index.html?${query}`);
  await page.waitForFunction(() => 'ready' in window);
  expect(await page.evaluate(() => (window as any).ready)).toBe(true);
  return answers;
}

const rows = (did: string) =>
  clickhouse(`SELECT e, n FROM countly_drill.drill_events WHERE a = '${APP_ID}' AND did = '${did}' ORDER BY ts, e`);

test('a thrown error reaches the server as a crash', async ({ page }) => {
  const did = `e2e3crash_${Date.now()}`;
  const answers = await open(page, 'crashes', did);
  await page.evaluate((did) => {
    setTimeout(() => {
      throw new Error(`boom ${did}`);
    });
  }, did);
  await expect.poll(() => answers.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  for (const a of answers) expect(a.status, a.body).toBe(200);
  await expect.poll(() => rows(did), { timeout: 30_000 }).toEqual([['[CLY]_crash', expect.any(String)]]);
});

test('a parameter created for the app is returned by remote config', async ({ page }) => {
  const key = `e2e3_rc_${Date.now()}`;
  const coll = `remoteconfig_parameters${APP_ID}`;
  mongo(
    'countly_out',
    `db.getCollection('${coll}').insertOne({parameter_key: '${key}', default_value: 'teal', conditions: [], status: 'Running'})`,
  );
  try {
    await open(page, 'remoteConfig', `${key}_device`);
    await page.evaluate(() => (window as any).countly.remoteConfig.ready);
    expect(await page.evaluate((key) => (window as any).countly.remoteConfig.get(key), key)).toBe('teal');
  } finally {
    mongo('countly_out', `db.getCollection('${coll}').deleteMany({parameter_key: '${key}'})`);
  }
});

test('a click on a link and a form submit reach drill_events', async ({ page }) => {
  const did = `e2e3ui_${Date.now()}`;
  const answers = await open(page, 'clicks,links,forms', did, { forms: { values: true } });
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      'beforeend',
      `<a id="go" href="#go" style="display:block;width:200px;height:40px">Go</a>
       <form id="f" action="/join"><input name="email" value="ada@example.com"><input name="password" type="password" value="x">
       <button id="send">Send</button></form>`,
    );
    document.getElementById('f')!.addEventListener('submit', (e) => e.preventDefault());
  });
  await page.click('#go');
  await page.waitForTimeout(1_100);
  await page.click('#send');
  await page.evaluate(() => (window as any).countly.flush());
  await expect.poll(() => answers.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  for (const a of answers) expect(a.status, a.body).toBe(200);

  await expect
    .poll(async () => (await rows(did)).map(([e]) => e).sort(), { timeout: 30_000 })
    .toEqual(['[CLY]_action', '[CLY]_action', '[CLY]_custom', '[CLY]_custom']);
  const custom = Object.fromEntries(
    (
      await clickhouse(
        `SELECT n, toJSONString(sg) FROM countly_drill.drill_events WHERE a = '${APP_ID}' AND did = '${did}' AND e = '[CLY]_custom'`,
      )
      // TSV doubles every backslash in the JSON text.
    ).map(([n, sg]) => [n, JSON.parse(sg.replace(/\\\\/g, '\\'))]),
  );
  expect(custom.formSubmit).toMatchObject({ action: '/join', id: 'f', 'input:email': 'ada@example.com' });
  expect(custom.formSubmit).not.toHaveProperty('input:password');
  // Segment values are cut to 256 characters; the test page's URL is longer.
  const href = `${page.url().split('#')[0]}#go`.slice(0, 256);
  expect(custom.linkClick).toMatchObject({ id: 'go', text: 'Go', href });
  const action = await clickhouse(
    `SELECT toString(sg.type), toString(sg.view) FROM countly_drill.drill_events WHERE a = '${APP_ID}' AND did = '${did}' AND e = '[CLY]_action'`,
  );
  expect(action).toEqual([['click', '/tests/pages/index.html'], ['click', '/tests/pages/index.html']]);
});
