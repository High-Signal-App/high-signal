import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { unstable_readConfig as readConfig, unstable_startWorker as startWorker } from 'wrangler';

const config =
  process.argv[2] ?? fileURLToPath(new URL('../../reader/wrangler.daily.toml', import.meta.url));
const publication = readConfig({ config });
assert.equal(publication.main, undefined, 'The public Daily Brief must have no Worker entrypoint');
for (const pattern of ['highsignal.app/daily', 'highsignal.app/daily/*']) {
  assert.ok(
    publication.routes.some((route) => (route.pattern ?? route) === pattern),
    `Missing assets-only route: ${pattern}`
  );
}
const staged = resolve(dirname(config), publication.assets.directory);
const worker = await startWorker({
  config,
  dev: { server: { hostname: '127.0.0.1', port: 0 } },
  build: { watch: false },
});
let browser;
try {
  const origin = await worker.url;
  browser = await chromium.launch({ channel: 'chrome' });
  const broken = new Set();
  const pages = [
    ['/daily/', 'daily/index.html'],
    ['/daily/today/europe', 'daily/today/europe.html'],
    ['/daily/yesterday/global', 'daily/yesterday/global.html'],
    ['/daily/index.md', 'daily/index.md'],
    ['/daily/published.json', 'daily/published.json'],
    ['/daily/favicon.svg', 'daily/favicon.svg'],
  ];
  for (const userAgent of [
    undefined,
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  ]) {
    const context = await browser.newContext({ userAgent, serviceWorkers: 'block' });
    const page = await context.newPage();
    const headers = { 'User-Agent': await page.evaluate(() => navigator.userAgent) };
    for (const method of ['GET', 'HEAD']) {
      const bare = await fetch(new URL('/daily', origin), { method, headers, redirect: 'manual' });
      assert.ok(
        [301, 302, 307, 308].includes(bare.status),
        `${method} /daily must resolve to the static root`
      );
      assert.equal(
        new URL(bare.headers.get('location'), origin).href,
        new URL('/daily/', origin).href
      );
    }
    for (const [path, file] of pages) await verifyAsset(origin, path, file, headers);
    const missing = await fetch(new URL('/daily/absent-cost-check', origin), {
      headers,
      redirect: 'manual',
    });
    assert.equal(missing.status, 404, 'Missing files must terminate at the static publisher');

    await context.route('**/*', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (
        url.origin === origin.origin &&
        url.pathname.startsWith('/daily/') &&
        request.method() === 'GET'
      )
        return route.continue();
      broken.add(`${request.method()} ${url.origin}${url.pathname}`);
      return route.abort();
    });
    await page.exposeFunction('recordDailyPolicyViolation', (directive, target) =>
      broken.add(`${directive}: ${target}`)
    );
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) =>
        window.recordDailyPolicyViolation(event.effectiveDirective, event.blockedURI)
      );
    });
    page.on('response', (response) => {
      if (response.status() >= 400) broken.add(`${response.status()} ${response.url()}`);
    });
    await page.goto(new URL('/daily/', origin).href, { waitUntil: 'networkidle' });
    const previewImages = await page
      .locator('meta[property="og:image"], meta[name="twitter:image"]')
      .evaluateAll((tags) => tags.map((tag) => tag.content));
    assert.equal(previewImages.length, 2, 'Publish both social preview images');
    for (const address of new Set(previewImages)) {
      const image = new URL(address);
      assert.ok(
        image.origin === 'https://highsignal.app' && image.pathname.startsWith('/daily/'),
        `Social image must use the static publisher: ${address}`
      );
      await verifyAsset(origin, image.pathname, `.${image.pathname}`, headers, /^image\//);
    }
    await page.locator('footer').scrollIntoViewIfNeeded();
    await page.waitForLoadState('networkidle');
    await page.goto(new URL('/daily/?day=yesterday&region=europe', origin).href);
    await page.waitForURL('**/daily/yesterday/europe', { waitUntil: 'networkidle' });
    await page.locator('[data-region="europe"]').waitFor({ state: 'attached' });
    await page.goto('about:blank');
    await context.close();
  }
  assert.deepEqual(
    [...broken],
    [],
    'Daily Brief assets and telemetry must never escape the static publisher'
  );
  console.log(
    'Static Daily Brief passed GET, HEAD and Chromium subrequest checks for a browser and a crawler.'
  );
} finally {
  await browser?.close();
  await worker.dispose();
}

async function verifyAsset(origin, path, file, headers, expectedType) {
  const expected = await readFile(resolve(staged, file));
  for (const method of ['GET', 'HEAD']) {
    const response = await fetch(new URL(path, origin), { method, headers, redirect: 'manual' });
    assert.equal(response.status, 200, `${method} ${path} must resolve at the static publisher`);
    assert.match(
      response.headers.get('content-security-policy') ?? '',
      /(?:^|;)\s*connect-src 'none'\s*(?:;|$)/,
      path
    );
    if (expectedType) assert.match(response.headers.get('content-type') ?? '', expectedType, path);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(
      method === 'HEAD' ? bytes.length === 0 : bytes.equals(expected),
      `Unexpected ${method} body: ${path}`
    );
  }
}
