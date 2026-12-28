import assert from 'node:assert/strict';
import { reportProof } from '../src/app/signals/[slug]/report-proof';

const origin = 'https://highsignal.app';
const sample = origin + '/signals/private-example?query=private';
const attempts: Request[] = [];

function setup({
  href = sample,
  agent = 'Mozilla/5.0 Chrome/140',
  ignored = false,
  initial = href,
  preferences = {},
} = {}) {
  const scope = {};
  for (const [name, value] of Object.entries({
    document: { hidden: false },
    window: { self: scope, top: scope },
    location: new URL(href),
    navigator: { userAgent: agent, ...preferences },
    performance: { getEntriesByType: () => [{ name: initial }] },
    localStorage: { getItem: () => (ignored ? '1' : null) },
    fetch(url: string, options: RequestInit) {
      attempts.push(new Request(url, options));
      return Promise.reject(new Error('offline'));
    },
  })) {
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
}

async function run() {
  for (const agent of [
    'Googlebot',
    'HeadlessChrome',
    'lighthouse',
    'curl/8',
    'facebookexternalhit',
    'Playwright',
  ]) {
    setup({ agent });
    reportProof();
  }
  for (const preferences of [
    { webdriver: true },
    { doNotTrack: '1' },
    { globalPrivacyControl: true },
  ]) {
    setup({ preferences });
    reportProof();
  }
  for (const marker of ['probe', 'fleet_qa', 'fleet_internal']) {
    setup({ initial: origin + '/?' + marker });
    reportProof();
    setup({ href: sample + '&' + marker });
    reportProof();
  }
  for (const href of ['https://preview.test/signals/slug', origin, origin + '/signals']) {
    setup({ href });
    reportProof();
  }
  setup({ ignored: true });
  reportProof();
  assert.equal(attempts.length, 0);
  setup();
  reportProof();
  await new Promise((resolve) => setTimeout(resolve, 0));
  reportProof();
  assert.equal(attempts.length, 1);
  const request = attempts[0]!;
  assert.equal(request.url, 'https://ingest.sassmaker.com/v1/browser');
  assert.equal(request.credentials, 'omit');
  assert.equal(request.referrerPolicy, 'no-referrer');
  assert.equal(request.redirect, 'error');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.get('content-type'), 'text/plain');
  const body = await request.json();
  assert.deepEqual(Object.keys(body).sort(), [
    'batch_id',
    'events',
    'public_key',
    'schema_version',
    'session_id',
  ]);
  assert.equal(body.schema_version, 1);
  assert.match(body.public_key, /^ahk_pub_/);
  assert.equal(body.events.length, 1);
  const event = body.events[0];
  assert.deepEqual(event, {
    event_id: event.event_id,
    timestamp: event.timestamp,
    type: 'event',
    name: 'signal.proof_exposed',
    path: '/signals/:slug',
    referrer: '',
  });
  assert.equal(new Set([body.batch_id, body.session_id, event.event_id]).size, 3);
  assert.ok(!JSON.stringify(body).includes('private'));
}

void run();
