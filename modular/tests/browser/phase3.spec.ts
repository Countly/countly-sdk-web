import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

type Recorded = { at: number; status: number; params: Record<string, string> };

const PAGE = '/tests/pages/index.html';

async function requests(request: APIRequestContext): Promise<Recorded[]> {
  return (await request.get('/__requests')).json();
}

function events(reqs: Recorded[]): Array<{ key: string; segmentation?: Record<string, unknown> }> {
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
  await page.waitForFunction(() => 'ready' in window);
  return page.evaluate(() => (window as unknown as { ready: Promise<boolean> }).ready);
}

test.beforeEach(async ({ request }) => {
  await request.post('/__reset');
});

test('a thrown error and a rejected promise each produce one crash report', async ({ page, request }) => {
  expect(await open(page, 'app=CRASH&features=crashes')).toBe(true);
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('real boom');
    });
    void Promise.reject(new RangeError('real reject'));
  });
  const reqs = await untilRequests(request, (r) => r.filter((x) => x.params.crash).length >= 2);
  await page.waitForTimeout(500);
  const crashes = (await requests(request)).filter((r) => r.params.crash).map((r) => JSON.parse(r.params.crash));
  expect(crashes).toHaveLength(2);
  const fatal = crashes.find((c) => !c._nonfatal);
  const rejected = crashes.find((c) => c._nonfatal);
  expect(fatal._error).toMatch(/^Error: real boom\n/);
  expect(rejected._error).toContain('Unhandled rejection (reason: RangeError: real reject');
  expect(fatal).toMatchObject({ _javascript: true, _not_os_specific: true, _view: '/tests/pages/index.html' });
  expect(JSON.parse(reqs.find((r) => r.params.crash)!.params.metrics)._ua).toContain('Chrome');
});

test('remote config is fetched once at start and another tab reads the stored values', async ({ context, request }) => {
  await request.post('/__rc', { data: { color: 'red' } });
  const a = await context.newPage();
  expect(await open(a, 'app=RC&features=remoteConfig')).toBe(true);
  await a.evaluate(() => (window as any).countly.remoteConfig.ready);
  expect(await a.evaluate(() => (window as any).countly.remoteConfig.get('color'))).toBe('red');

  const b = await context.newPage();
  expect(await open(b, `app=RC&features=remoteConfig&opts=${encodeURIComponent('{"remoteConfig":{"auto":false}}')}`)).toBe(true);
  expect(await b.evaluate(() => (window as any).countly.remoteConfig.get())).toEqual({ color: 'red' });

  const fetches: Array<{ params: Record<string, string> }> = await (await request.get('/__sdk_fetches')).json();
  expect(fetches.map((f) => [f.params.method, f.params.oi])).toEqual([['rc', '1']]);
});

test('a click on a link sends a click action and a linkClick', async ({ page, request }) => {
  expect(await open(page, 'app=CLK&features=clicks,links')).toBe(true);
  await page.evaluate(() => {
    const a = document.createElement('a');
    a.href = '/tests/pages/index.html#next';
    a.id = 'next-link';
    a.innerHTML = '<span>Next page</span>';
    a.style.cssText = 'display:block;position:absolute;left:50px;top:300px;width:200px;height:40px';
    document.body.append(a);
  });
  await page.click('#next-link span');
  const reqs = await untilRequests(request, (r) => events(r).some((e) => e.key === 'linkClick'));
  const all = events(reqs);
  expect(all.find((e) => e.key === 'linkClick')!.segmentation).toEqual({
    href: 'http://127.0.0.1:4517/tests/pages/index.html#next',
    text: 'Next page',
    id: 'next-link',
    view: '/tests/pages/index.html',
  });
  const click = all.find((e) => e.key === '[CLY]_action')!.segmentation!;
  expect(click).toMatchObject({ type: 'click', view: '/tests/pages/index.html', domain: '127.0.0.1' });
  expect(click.x).toBeGreaterThanOrEqual(50);
  expect(click.y).toBeGreaterThanOrEqual(300);
});

const FORM = `
  <form id="signup" name="signup" action="/join" method="post">
    <input name="email" value="ada@example.com">
    <input name="password" type="password" value="hunter2">
    <input name="shown" type="password" value="toggled">
    <input name="note" value="card 4111 1111 1111 1111">
    <input name="pin_code" value="1234">
    <input name="pin_code_ok" class="cly_form_allow" value="5678">
    <input name="ssn_free" value="123-45-6789">
    <input name="token" type="hidden" value="abc">
    <input name="otp_box" autocomplete="one-time-code" value="999111">
    <div class="cly_user_ignore"><input name="secret_area" value="private"></div>
    <select name="plan"><option value="free">Free</option><option value="pro" selected>Pro</option></select>
    <input name="news" type="checkbox" value="yes" checked>
    <button type="submit" name="go" value="submit">Join</button>
  </form>`;

async function submitForm(page: Page) {
  await page.evaluate((html) => {
    document.body.insertAdjacentHTML('beforeend', html);
    const form = document.getElementById('signup') as HTMLFormElement;
    form.addEventListener('submit', (e) => e.preventDefault());
    // A "show password" toggle.
    (form.elements.namedItem('shown') as HTMLInputElement).type = 'text';
  }, FORM);
  // The type change is reported to the observer asynchronously.
  await page.waitForTimeout(50);
  await page.click('#signup button');
}

test('a form submit sends formSubmit without field values by default', async ({ page, request }) => {
  expect(await open(page, 'app=FRM&features=forms')).toBe(true);
  await submitForm(page);
  const reqs = await untilRequests(request, (r) => events(r).some((e) => e.key === 'formSubmit'));
  expect(events(reqs).find((e) => e.key === 'formSubmit')!.segmentation).toEqual({
    id: 'signup',
    name: 'signup',
    action: '/join',
    method: 'post',
    view: '/tests/pages/index.html',
  });
});

test('with values on, only fields that pass every filter are sent', async ({ page, request }) => {
  expect(await open(page, `app=FRM&features=forms&opts=${encodeURIComponent('{"forms":{"values":true}}')}`)).toBe(true);
  await submitForm(page);
  const reqs = await untilRequests(request, (r) => events(r).some((e) => e.key === 'formSubmit'));
  expect(events(reqs).find((e) => e.key === 'formSubmit')!.segmentation).toEqual({
    id: 'signup',
    name: 'signup',
    action: '/join',
    method: 'post',
    view: '/tests/pages/index.html',
    'input:email': 'ada@example.com',
    'input:pin_code_ok': '5678',
    'input:plan': 'pro',
    'input:news': 'yes',
    'input:go': 'submit',
  });
});
