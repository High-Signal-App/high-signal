import assert from 'node:assert/strict';
import { test } from 'node:test';
import { datedBriefResponse } from '../dated-brief.mjs';

const boundary = new Date('2026-12-04T18:30:00Z'); // Midnight in India on December 5.
const resolve = (path, options, now = boundary) =>
  datedBriefResponse(new Request(new URL(path, 'https://highsignal.app'), options), now);

test('redirects dated HTML to the verified region and date without a binding', () => {
  for (const method of ['GET', 'HEAD']) {
    const response = resolve('/brief/2026-12-04/?region=%20EUROPE%20&utm_source=foo', { method });
    assert.equal(response.status, 307);
    assert.equal(response.headers.get('Location'), '/daily/edition/2026-12-04/europe');
    assert.equal(response.body, null);
    assert.match(response.headers.get('Cache-Control'), /no-store/);
    assert.equal(
      resolve('/brief/2026-12-05?region=invalid', { method }).headers.get('Location'),
      '/daily/edition/2026-12-05/global'
    );
  }
});

test('keeps explicit Markdown aliases and Accept negotiation readable', () => {
  for (const [path, headers] of [
    ['/brief/2026-12-04.md', {}],
    ['/api/md/brief/2026-12-04', {}],
    ['/brief/2026-12-04', { accept: 'text/markdown' }],
  ]) {
    const response = resolve(path, { headers });
    assert.equal(response.headers.get('Location'), '/daily/edition/2026-12-04/global.md');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  }
  assert.equal(
    resolve('/brief/2026-12-04', {
      headers: { accept: 'text/html, text/markdown;q=0.4' },
    }).headers.get('Location'),
    '/daily/edition/2026-12-04/global'
  );
});

test('preserves the history gate across midnight and rejects future and impossible dates', () => {
  assert.ok(resolve('/brief/2026-12-03', {}, new Date('2026-12-04T18:29:59.999Z')));
  for (const path of ['/brief/2026-12-03', '/brief/2026-12-03.md', '/api/md/brief/2026-12-03']) {
    for (const headers of [{}, { cookie: 'high-signal-history=private' }]) {
      assert.equal(resolve(path, { headers }), null);
    }
  }
  for (const date of ['2026-02-30', '2026-12-06']) {
    assert.equal(resolve('/brief/' + date).status, 404);
  }
  for (const path of [
    '/brief/archive',
    '/api/history/access',
    '/brief',
    '/brief/daily',
    '/signals/example',
  ]) {
    assert.equal(resolve(path), null);
  }
  for (const method of ['OPTIONS', 'POST'])
    assert.equal(resolve('/brief/2026-12-04', { method }), null);
});
