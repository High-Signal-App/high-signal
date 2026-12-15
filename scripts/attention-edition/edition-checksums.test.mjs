import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dueFeed } from './due-feed.ts';

test('published coverage, citation and signal changes affect editorial parity', (context) => {
  const temp = mkdtempSync(join(tmpdir(), 'high-signal-edition-'));
  const input = join(temp, 'input.json');
  context.after(() => {
    unlinkSync(input);
    rmdirSync(temp);
  });
  const script = fileURLToPath(
    new URL('../../apps/reader/scripts/edition-checksums.mjs', import.meta.url)
  );
  const original = {
    editionDate: '2026-12-04',
    region: 'global',
    publishStatus: 'published',
    generatedAt: '2026-12-04T04:00:00Z',
    news: [
      { id: 'news-a', title: 'One', source_references: [{ url: 'https://source.example/a' }] },
      { id: 'news-b', title: 'Two' },
    ],
    attentionLeaders: [
      {
        shortId: 'x',
        signalSlug: 'confirmed',
        sourceUrls: ['https://source.example/a'],
        retrievedAt: '2026-12-04T03:30:10Z',
        distinctAccountCount: 4,
      },
    ],
  };
  function signature(change = () => {}) {
    const brief = structuredClone(original);
    change(brief);
    writeFileSync(
      input,
      JSON.stringify({ editionDay: '2026-12-04', entries: [{ day: 'today', brief }] })
    );
    const line = execFileSync(process.execPath, [script, input], { encoding: 'utf8' }).trim();
    return JSON.parse(line.slice('edition-checksum-v1 '.length));
  }
  const baseline = signature();
  const later = signature((b) => {
    b.generatedAt = 'different';
    b.attentionLeaders[0].distinctAccountCount = 8;
    b.attentionLeaders[0].retrievedAt = 'later';
  });
  assert.equal(later.editorialSha256, baseline.editorialSha256);
  assert.notEqual(later.sha256, baseline.sha256);
  for (const change of [
    (b) => {
      b.news.reverse();
    },
    (b) => {
      b.attentionLeaders[0].signalSlug = 'another';
    },
    (b) => {
      b.news[0].source_references[0].url = 'https://source.example/wrong';
    },
    (b) => {
      b.publishStatus = 'pending';
    },
  ])
    assert.notEqual(signature(change).editorialSha256, baseline.editorialSha256);
});

test('replay follows per-feed refresh windows without masking missing acknowledgements', () => {
  const feed = { feedKey: 'situations', feedUrl: 'https://api.mts.now/situations' };
  const state = {
    ...feed,
    lastRetrievedAt: '2026-12-04T07:43:00Z',
    dueAt: '2026-12-04T08:08:00Z',
  };
  const received = '2026-12-04T08:03:05Z';
  assert.equal(dueFeed(feed, received, [state]), false);
  assert.equal(dueFeed(feed, state.dueAt, [state]), true);
  assert.equal(dueFeed(feed, received, [{ ...feed, lastRetrievedAt: null, dueAt: null }]), true);
  assert.throws(() => dueFeed(feed, state.lastRetrievedAt, [state]), /watermark/);
  assert.throws(() => dueFeed(feed, received, [{ ...state, feedUrl: 'unexpected' }]), /feed/);
  assert.throws(() => dueFeed(feed, received, [{ ...state, dueAt: null }]), /watermark/);
});
