import assert from 'node:assert/strict';

const source = process.argv[2] ?? process.env.GITHUB_SHA;
if (!/^[a-f0-9]{40}$/.test(source ?? '')) throw new Error('Expected reader source SHA is required');
const read = (path) =>
  fetch(`https://highsignal.app${path}`, {
    headers: { Accept: 'text/html', 'User-Agent': 'HighSignal-reader-smoke/1 (undici)' },
    signal: AbortSignal.timeout(30_000),
  });
const metadata = await read('/api/reader-build');
assert.equal(metadata.status, 200);
const build = await metadata.json();
assert.equal(build.source, source);
assert.ok(build.profiles > 0);
for (const slug of ['openai', 'index']) {
  const response = await read(`/case-studies/${slug}`);
  assert.equal(response.status, 200, slug);
  assert.equal(response.headers.get('x-reader-renderer'), 'astro', slug);
  const body = await response.text();
  assert.match(body, /company-profile-v1/);
  assert.doesNotMatch(body, /_next\/static|__next_f/);
}
assert.equal((await read('/_private/reader/profiles/openai.reader')).status, 404);
// Raw records age out of the searchable collection. Exercise a permalink that the
// live public news API currently advertises, including its availability in the reader.
const news = await fetch('https://api.highsignal.app/data/news?limit=1', {
  headers: { Accept: 'application/json', 'User-Agent': 'HighSignal-reader-smoke/1 (undici)' },
  signal: AbortSignal.timeout(15_000),
});
assert.equal(news.status, 200, 'Public news listing must be available');
const recordId = (await news.json()).items?.[0]?.id;
assert.ok(
  typeof recordId === 'string' && recordId.length > 0,
  'Public news must list one retained record'
);
const recordPath = '/data/records/' + encodeURIComponent(recordId);
const record = await read(`${recordPath}?utm_source=reader-smoke-${source}`);
assert.equal(record.status, 200);
assert.equal(record.headers.get('x-reader-renderer'), 'astro-record');
const recordBody = await record.text();
assert.match(
  recordBody,
  /data-record-state="available"/,
  `Record HTML must show available evidence at ${recordPath}; inspect its public API availability before attributing this failure to rendering.`
);
assert.ok(recordBody.includes(`https://highsignal.app${recordPath}`));
assert.doesNotMatch(recordBody, /__record_template__|_next\/static|__next_f/);
assert.equal((await read('/_private/reader/record-shell.reader')).status, 404);
console.log(
  `Reader source ${source}: compiled profiles, record HTML and internal-asset boundaries verified.`
);
