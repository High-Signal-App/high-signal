// Offline, synthetic QA only. Render the real signal component with a local API
// and no history grant. No analytics, external access, or user counts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { require as tsxRequire } from 'tsx/cjs/api';
import ts from 'typescript';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
globalThis.React = React;
const route = new URL('../src/app/signals/[slug]/page.tsx', import.meta.url);
const urls = ['https://example.org/first', 'https://example.net/second'];
const signal = {
  slug: 'illustration',
  bodyMd: '# Evidence fixture\n\nTwo independent reports document a public launch.',
  reviewStatus: 'published',
  publishedAt: Date.now(),
  primaryEntityId: 'demo',
  direction: 'up',
  confidence: 'high',
  signalType: 'launch',
  qualityScore: 90,
  predictedWindowDays: 30,
  independentSourceCount: 2,
  evidenceUrls: urls,
  spilloverEntityIds: [],
  inferenceEvidenceUrls: [],
};
class ApiError extends Error {
  status = 403;
}
const api = {
  signal: async (slug) => {
    if (slug === 'locked') throw new ApiError();
    return {
      signal: {
        ...signal,
        slug,
        ...(slug === 'sample'
          ? { evidenceUrls: ['https://play.google.com/store/apps/details?id=demo&reviewId=1'] }
          : {}),
      },
      scores: [],
      evidence: urls.map((url, id) => ({
        id: String(id),
        url,
        sourceType: 'news',
        excerpt: 'Illustrative excerpt.',
      })),
    };
  },
  claimsBySignal: async () => ({ claims: [] }),
};
// Follow the record HTML contract test. Stub only the API, access check and
// router-dependent challenge. Keep the real signal branches and proof markup.
const { outputText } = ts.transpileModule(readFileSync(route, 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
    target: ts.ScriptTarget.ES2022,
  },
});
const component = {};
new Function('require', 'exports', outputText)((name) => {
  if (name === '@/components/history/HistoryGate')
    return { HistoryGate: ({ title }) => React.createElement('h2', null, title) };
  if (name === '@/lib/api') return { api, ApiError };
  if (name === '@/lib/history-access') return { verifiedHistoryGrant: async () => null };
  return tsxRequire(
    name.startsWith('@/')
      ? fileURLToPath(new URL('../src/' + name.slice(2), import.meta.url))
      : name,
    fileURLToPath(route)
  );
}, component);

async function render(slug) {
  const result = await component.default({ params: Promise.resolve({ slug }) });
  // App Router segment keys can omit dynamic parameter values. Each signal must remount.
  if (slug !== 'locked') assert.equal(result.key, slug);
  return renderToStaticMarkup(result);
}
const pageHtml = await render('illustration');
const gateHtml = await render('locked');
const sampleHtml = await render('sample');
assert.ok(!gateHtml.includes('data-signal-proof'));
const exposure = ts
  .transpileModule(
    readFileSync(new URL('../src/app/signals/[slug]/exposure.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }
  )
  .outputText.replace('export function observeSignalExposure', 'function observeSignalExposure');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 640 },
    userAgent: 'Mozilla/5.0 Chrome/140',
  });
  page.setDefaultTimeout(1800);
  const requests = [];
  await page.route('**/*', (route) => {
    requests.push(route.request().resourceType());
    return route.abort();
  });
  const title = page.getByRole('heading', { level: 1, name: 'Evidence fixture' });
  const proof = page
    .getByRole('heading', { name: 'source data used as proof' })
    .locator('..')
    .getByRole('link', { name: 'example.org', exact: true });
  await page.setContent(gateHtml);
  assert.ok(
    await page
      .getByRole('heading', { name: 'verify to inspect this signal and its proof' })
      .isVisible()
  );
  assert.equal(await title.count(), 0);
  assert.equal(await proof.count(), 0);
  await page.setContent(sampleHtml);
  assert.equal(await page.locator('[data-signal-proof]').count(), 0);
  await page.setContent(pageHtml);
  await page.addScriptTag({ content: exposure });
  const start = () =>
    page.evaluate(() => {
      const main = document.querySelector('main');
      const cleanup = window.observeSignalExposure(main, () => {
        window.exposures = (window.exposures ?? 0) + 1;
      });
      return Boolean(cleanup);
    });
  assert.equal(await start(), false);
  await page.evaluate(() => Object.defineProperty(navigator, 'webdriver', { value: false }));
  assert.equal(await start(), true);
  await title.scrollIntoViewIfNeeded();
  await expect(title).toBeInViewport({ ratio: 0.5 });
  await page.waitForTimeout(1150);
  assert.equal(await page.locator('main').evaluate((main) => main.signalProofExposed), undefined);
  await proof.scrollIntoViewIfNeeded();
  await expect(proof).toBeInViewport({ ratio: 0.5 });
  assert.equal(await proof.getAttribute('href'), urls[0]);
  await page.waitForFunction(() => document.querySelector('main').signalProofExposed === true);
  assert.equal(await page.evaluate(() => window.exposures), 1);
  assert.deepEqual(requests, []);
  console.log(
    'Public signal heading and proof visible; gated response excluded. Synthetic QA only.'
  );
} finally {
  await browser.close();
}
