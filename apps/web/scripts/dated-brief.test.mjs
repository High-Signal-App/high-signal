import assert from 'node:assert/strict';
import { test } from 'node:test';
import { datedBriefResponse } from '../dated-brief.mjs';

const midnight = new Date('2026-12-04T18:30:00Z');
const origin = 'https://highsignal.app';
function publication(edition) {
  const previous = new Date(edition);
  previous.setUTCDate(previous.getUTCDate() - 1);
  const calls = [];
  return {
    calls,
    fetch(request) {
      calls.push(request);
      const date = new URL(request.url).pathname.includes('/yesterday/')
        ? previous.toISOString().slice(0, 10)
        : edition;
      return new Response(request.method === 'HEAD' ? null : date, {
        headers: { 'X-Brief-Edition': date },
      });
    },
  };
}

test('dated Briefs use a stamped static edition for HTML, HEAD and all Markdown aliases', async () => {
  for (const [path, options, expected] of [
    ['/brief/2026-12-05', {}, '/daily/'],
    ['/brief/2026-12-04/?region=%20Europe%20', { method: 'HEAD' }, '/daily/yesterday/europe'],
    ['/brief/2026-12-05.md', {}, '/daily/index.md'],
    ['/api/md/brief/2026-12-04', {}, '/daily/yesterday/global.md'],
    ['/brief/2026-12-04', { headers: { accept: 'text/markdown' } }, '/daily/yesterday/global.md'],
    ['/brief/2026-12-05', { headers: { accept: 'text/html, text/markdown;q=0.4' } }, '/daily/'],
  ]) {
    const published = publication('2026-12-05');
    const req = new Request(new URL(path, origin), options);
    const res = await datedBriefResponse(req, published, midnight);
    assert.equal(res.status, 200);
    assert.equal(published.calls.length, 1);
    assert.equal(new URL(published.calls[0].url).pathname, expected);
    assert.equal(published.calls[0].method, req.method);
    assert.match(res.headers.get('Cache-Control'), /no-store/);
    assert.equal(res.headers.get('Vary'), 'Accept');
    assert.equal(
      res.headers.get('Access-Control-Allow-Origin'),
      expected.endsWith('.md') ? '*' : null
    );
    assert.equal(await res.text(), req.method === 'HEAD' ? '' : path.match(/2026-12-0[45]/)[0]);
  }
});

test('a late publication can satisfy yesterday only with an exact stamp', async () => {
  for (const [date, expected, reads] of [
    ['2026-12-05', 404, 1],
    ['2026-12-04', 200, 2],
  ]) {
    const published = publication('2026-12-04');
    const req = new Request(origin + '/brief/' + date, {
      headers: { 'x-example': 'private' },
    });
    const res = await datedBriefResponse(req, published, midnight);
    assert.equal(res.status, expected);
    assert.equal(published.calls.length, reads);
    assert.equal(await res.text(), expected === 200 ? date : '');
    assert.ok(
      published.calls.every(
        (req) => !req.headers.has('cookie') && !req.headers.has('authorization')
      )
    );
  }
  const old = publication('2026-12-02');
  const missed = await datedBriefResponse(new Request(origin + '/brief/2026-12-04'), old, midnight);
  assert.equal(missed.status, 404);
  assert.equal(old.calls.length, 2);
});

test('protected history, non-reader routes and unsupported methods never access static assets', async () => {
  const fail = () => assert.fail('unexpected static lookup');
  for (const [path, method] of [
    ['/brief/2026-12-03', 'GET'],
    ['/brief/2026-12-03.md', 'GET'],
    ['/api/md/brief/2026-12-03', 'HEAD'],
    ['/brief/archive', 'GET'],
    ['/brief/2026-12-05', 'POST'],
    ['/brief/2026-12-05', 'OPTIONS'],
  ]) {
    assert.equal(
      await datedBriefResponse(new Request(origin + path, { method }), { fetch: fail }, midnight),
      null
    );
  }
  for (const req of [
    new Request(origin + '/brief/2026-12-05', { headers: { rsc: '1' } }),
    new Request(origin + '/brief/2026-12-05', { headers: { authorization: 'Bearer private' } }),
    new Request(origin + '/brief/2026-12-05?mode=agent'),
  ])
    assert.equal(datedBriefResponse(req, { fetch: fail }, midnight), null);
  assert.equal(
    datedBriefResponse(new Request(origin + '/brief/2026-12-05'), undefined, midnight),
    null
  );
  for (const date of ['2026-02-30', '2026-12-06'])
    assert.equal(
      (await datedBriefResponse(new Request(origin + '/brief/' + date), { fetch: fail }, midnight))
        .status,
      404
    );
});

test('a failed origin or missing edition stamp never substitutes unverified contents', async () => {
  for (const [fetchAsset, status] of [
    [() => new Response('unverified'), 404],
    [() => new Response('invalid', { status: 502 }), 503],
    [
      () => {
        throw new Error('unavailable');
      },
      503,
    ],
  ]) {
    const res = await datedBriefResponse(
      new Request(origin + '/brief/2026-12-05'),
      { fetch: fetchAsset },
      midnight
    );
    assert.equal(res.status, status);
    assert.equal(await res.text(), '');
  }
});
