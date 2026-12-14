import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

type Recorded = { at: number; status: number; params: Record<string, string> };

const PAGE = '/tests/pages/index.html';

async function requests(request: APIRequestContext): Promise<Recorded[]> {
  return (await request.get('/__requests')).json();
}

/** Every event the server accepted, in arrival order. */
function events(reqs: Recorded[]): Array<{ key: string; timestamp: number; segmentation?: Record<string, unknown> }> {
  return reqs.filter((r) => r.status === 200 && r.params.events).flatMap((r) => JSON.parse(r.params.events));
}

async function untilRequests(request: APIRequestContext, done: (reqs: Recorded[]) => boolean) {
  let last: Recorded[] = [];
  await expect
    .poll(async () => {
      last = await requests(request);
      return done(last);
    })
    .toBe(true);
  return last;
}

async function open(page: Page, query: string) {
  await page.goto(`${PAGE}?${query}`);
  // app.js uses top-level await, which the load event does not wait for.
  await page.waitForFunction(() => 'ready' in window);
  return page.evaluate(() => (window as unknown as { ready: Promise<boolean> }).ready);
}

test.beforeEach(async ({ request }) => {
  await request.post('/__reset');
});

test('a call made before the tab is live is sent with the time it was made', async ({ page, request }) => {
  expect(await open(page, 'app=BUF&early=early_click')).toBe(true);
  const { calledAt, readyAt } = await page.evaluate(() => ({
    calledAt: (window as unknown as { calledAt: number }).calledAt,
    readyAt: (window as unknown as { readyAt: number }).readyAt,
  }));
  const reqs = await untilRequests(request, (r) => events(r).some((e) => e.key === 'early_click'));

  expect(reqs[0].params.begin_session).toBe('1');
  expect(reqs[0].params.app_key).toBe('BUF');
  expect(JSON.parse(reqs[0].params.metrics)._ua).toContain('Chrome');
  const early = events(reqs).find((e) => e.key === 'early_click')!;
  expect(early.segmentation).toEqual({ phase: 'load' });
  expect(early.timestamp).toBeGreaterThanOrEqual(calledAt);
  expect(early.timestamp).toBeLessThanOrEqual(readyAt);
});

test('only the imported plugins exist on the instance', async ({ page }) => {
  expect(await open(page, 'app=ONLY&features=events')).toBe(true);
  const shape = await page.evaluate(() => Object.keys((window as any).countly).sort());
  expect(shape).toEqual(['changeDeviceId', 'deviceId', 'events', 'flush', 'ready']);
});

test('sessions report duration while the page is active', async ({ page, request }) => {
  expect(await open(page, 'app=SESS&update=1')).toBe(true);
  const reqs = await untilRequests(request, (r) => r.some((x) => x.params.session_duration));
  expect(reqs[0].params.begin_session).toBe('1');
  expect(Number(reqs.find((x) => x.params.session_duration)!.params.session_duration)).toBeGreaterThanOrEqual(1);
});

test('below the browser floor the instance is inert and never throws', async ({ page, request }) => {
  const errors: string[] = [];
  const warnings: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'warning' && warnings.push(m.text()));
  expect(await open(page, 'app=OLD&nolocks=1&early=never')).toBe(false);
  await page.evaluate(() => {
    const c = (window as any).countly;
    c.events.add({ key: 'after_failure' });
    c.sessions.end();
    c.flush();
  });
  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
  expect(warnings.filter((w) => w.includes('[Countly] inactive'))).toHaveLength(1);
  expect(await requests(request)).toEqual([]);
});

test('with consent, nothing is tracked until the user agrees', async ({ page, request }) => {
  expect(await open(page, 'app=CONSENT&features=consent,sessions,events&early=before_consent')).toBe(true);
  await page.waitForTimeout(1500);
  expect(await requests(request)).toEqual([]);

  await page.evaluate(() => {
    const c = (window as any).countly;
    c.consent.add(['sessions', 'events']);
    c.events.add({ key: 'after_consent' });
  });
  const reqs = await untilRequests(
    request,
    (r) => r.some((x) => x.params.consent) && events(r).some((e) => e.key === 'after_consent'),
  );
  expect(events(reqs).map((e) => e.key)).toEqual(['after_consent']);
  expect(reqs.filter((r) => r.params.begin_session)).toHaveLength(1);
  expect(JSON.parse(reqs.find((r) => r.params.consent)!.params.consent)).toMatchObject({ sessions: true, events: true, views: false });
});

test('two tabs: one sender, every request once, and the other tab takes over', async ({ context, request }) => {
  const a = await context.newPage();
  const b = await context.newPage();
  const posts = new Map<Page, number>([
    [a, 0],
    [b, 0],
  ]);
  for (const p of [a, b]) p.on('request', (r) => r.url().endsWith('/i') && posts.set(p, posts.get(p)! + 1));
  expect(await open(a, 'app=TABS&early=from_a')).toBe(true);
  expect(await open(b, 'app=TABS&early=from_b')).toBe(true);
  for (let i = 0; i < 5; i++) {
    await a.evaluate((i) => (window as any).countly.events.add({ key: `a${i}` }), i);
    await b.evaluate((i) => (window as any).countly.events.add({ key: `b${i}` }), i);
  }
  const keys = ['from_a', 'from_b', ...[0, 1, 2, 3, 4].flatMap((i) => [`a${i}`, `b${i}`])];
  let reqs = await untilRequests(request, (r) => keys.every((k) => events(r).some((e) => e.key === k)));

  expect(reqs.filter((r) => r.params.begin_session)).toHaveLength(1);
  for (const k of keys) expect(events(reqs).filter((e) => e.key === k), k).toHaveLength(1);
  expect(new Set(reqs.map((r) => r.params.device_id)).size).toBe(1);

  // Exactly one tab sent everything.
  const [sender, other] = posts.get(a)! > 0 ? [a, b] : [b, a];
  expect(posts.get(sender)).toBe(reqs.length);
  expect(posts.get(other)).toBe(0);

  // Close the sender; the survivor must take over.
  await sender.close();
  await other.evaluate(() => (window as any).countly.events.add({ key: 'after_close' }));
  reqs = await untilRequests(request, (r) => events(r).some((e) => e.key === 'after_close'));
  expect(posts.get(other)).toBeGreaterThan(0);
  for (const k of [...keys, 'after_close']) expect(events(reqs).filter((e) => e.key === k), k).toHaveLength(1);
});

test('requests made while the server is down survive a reload', async ({ page, request }) => {
  const down = Array.from({ length: 20 }, () => ({ status: 503, body: 'down' }));
  await request.post('/__script', { data: down });
  expect(await open(page, 'app=OFFLINE&early=while_down')).toBe(true);
  await untilRequests(request, (r) => r.length >= 1);
  await page.evaluate(() => (window as any).countly.flush());
  // The queue must be on disk before the page goes away.
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('cly/OFFLINE/q/')))).toBe(true);

  // Same tab, fresh page (no `early`, so nothing new is recorded).
  await request.post('/__script', { data: [] });
  expect(await open(page, 'app=OFFLINE')).toBe(true);
  const reqs = await untilRequests(request, (r) => events(r).some((e) => e.key === 'while_down'));
  const ok = reqs.filter((r) => r.status === 200);
  expect(ok.filter((r) => r.params.begin_session)).toHaveLength(1);
  expect(events(reqs).filter((e) => e.key === 'while_down')).toHaveLength(1);
});

test('a request the server rejects with 4xx is dropped and the queue moves on', async ({ page, request }) => {
  await request.post('/__script', { data: [{ status: 400, body: '{"result":"Missing parameter"}' }] });
  const warnings: string[] = [];
  page.on('console', (m) => m.type() === 'warning' && warnings.push(m.text()));
  expect(await open(page, 'app=REJECT&early=after_reject')).toBe(true);
  const reqs = await untilRequests(request, (r) => events(r).some((e) => e.key === 'after_reject'));
  expect(reqs.filter((r) => r.params.begin_session)).toHaveLength(1);
  expect(reqs[0].status).toBe(400);
  expect(warnings.some((w) => w.includes('request dropped, server answered 400'))).toBe(true);
});

test('a device-id change in one tab is adopted by the other, after its pending events go out under the old id', async ({
  context,
  request,
}) => {
  const a = await context.newPage();
  const b = await context.newPage();
  expect(await open(a, 'app=CHID&features=events')).toBe(true);
  expect(await open(b, 'app=CHID&features=events')).toBe(true);
  const old = await a.evaluate(() => (window as any).countly.deviceId());
  // Batched in b, not yet flushed (event_flush_ms is 100) when a changes the id.
  await b.evaluate(() => (window as any).countly.events.add({ key: 'b_before' }));
  await a.evaluate(() => (window as any).countly.changeDeviceId('user-42', { merge: true }));
  await expect.poll(() => b.evaluate(() => (window as any).countly.deviceId())).toBe('user-42');
  await b.evaluate(() => (window as any).countly.events.add({ key: 'b_after' }));
  const reqs = await untilRequests(request, (r) => events(r).some((e) => e.key === 'b_after'));

  const idOf = (key: string) => reqs.find((r) => r.params.events?.includes(`"${key}"`))!.params.device_id;
  expect(idOf('b_before')).toBe(old);
  expect(idOf('b_after')).toBe('user-42');
  const merges = reqs.filter((r) => r.params.old_device_id);
  expect(merges.map((r) => [r.params.old_device_id, r.params.device_id])).toEqual([[old, 'user-42']]);
});

test('a view reports its visible duration when the page is hidden', async ({ page, request }) => {
  expect(await open(page, 'app=VIEWS&features=views')).toBe(true);
  await page.evaluate(() => (window as any).countly.views.track('home'));
  await page.waitForTimeout(1_200);
  // What a tab switch does: the page becomes hidden.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const reqs = await untilRequests(request, (r) => events(r).some((e) => e.key === '[CLY]_view' && 'dur' in e));
  const [view, dur] = events(reqs) as Array<{ id: string; dur?: number; segmentation: Record<string, unknown> }>;
  expect(view.segmentation).toMatchObject({ name: 'home', visit: 1, start: 1 });
  expect(dur.id).toBe(view.id);
  expect(dur.dur).toBeGreaterThanOrEqual(1);
});

test('server config is fetched once for two tabs and switches events off in both', async ({ context, request }) => {
  await request.post('/__sdk', { data: { cet: false } });
  const a = await context.newPage();
  const b = await context.newPage();
  expect(await open(a, 'app=SC&features=serverConfig,events')).toBe(true);
  expect(await open(b, 'app=SC&features=serverConfig,events')).toBe(true);
  await expect.poll(() => b.evaluate(() => (window as any).countly.serverConfig.get())).toEqual({ cet: false });
  expect(await (await request.get('/__sdk_fetches')).json()).toHaveLength(1);

  for (const p of [a, b]) await p.evaluate(() => (window as any).countly.events.add({ key: 'off' }));
  await a.waitForTimeout(1_000);
  expect(events(await requests(request))).toEqual([]);
});
