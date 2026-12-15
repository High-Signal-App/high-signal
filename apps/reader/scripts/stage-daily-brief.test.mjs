import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./stage-daily-brief.mjs', import.meta.url));

for (const fixture of [
  { name: 'calendar rollover', editionDay: '2026-02-30', error: /Invalid Brief edition date/ },
  {
    name: 'expired contents on a current route',
    editionDate: '2026-10-22',
    error: /outside the public publication window/,
  },
  {
    name: 'a previous edition in a current view',
    editionDate: '2026-10-23',
    error: /outside the public publication window/,
  },
  {
    name: 'an embedded telemetry script',
    html: '<script src="https://ingest.sassmaker.com/posthog/script.js"></script>',
    error: /Telemetry script in static Brief/,
  },
]) {
  test(`staging rejects ${fixture.name} before creating output`, (t) => {
    const scratch = mkdtempSync(join(tmpdir(), 'stage-daily-brief-'));
    const source = join(scratch, 'input.json');
    const index = join(scratch, 'index.html');
    const output = join(scratch, 'publication');
    const regions = [
      'global',
      'north-america',
      'europe',
      'south-asia',
      'east-asia',
      'southeast-asia',
      'latam',
      'mena',
      'africa',
      'oceania',
    ];
    const entries = regions.flatMap((region) => [
      { day: 'today', brief: { region, editionDate: '2026-10-24' } },
      { day: 'yesterday', brief: { region, editionDate: '2026-10-23' } },
    ]);
    entries[0].brief.editionDate = fixture.editionDate ?? '2026-10-24';
    writeFileSync(
      source,
      JSON.stringify({ editionDay: fixture.editionDay ?? '2026-10-24', entries })
    );
    writeFileSync(
      index,
      `<main data-edition-date="2026-10-24" data-region="global">${fixture.html ?? ''}</main>`
    );
    t.after(() => {
      unlinkSync(source);
      unlinkSync(index);
      if (!existsSync(output)) rmdirSync(scratch);
    });
    const result = spawnSync(process.execPath, [script, scratch, output, source], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, fixture.error);
    assert.equal(existsSync(output), false);
  });
}

test('the Brief sitemap lists only the indexable global edition', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'brief-sitemap-'));
  t.after(() => {
    for (const file of readdirSync(root, { recursive: true, withFileTypes: true }).reverse()) {
      const path = join(file.parentPath, file.name);
      if (file.isDirectory()) rmdirSync(path);
      else unlinkSync(path);
    }
    rmdirSync(root);
  });
  const output = join(root, 'public');
  const source = join(root, 'input.json');
  for (const folder of [
    'today',
    'yesterday',
    '_astro',
    'footer-art',
    'reader-artifacts/brief/today',
  ]) {
    mkdirSync(join(root, folder), { recursive: true });
  }
  for (const asset of [
    'favicon.svg',
    'apple-touch-icon.png',
    'reader-artifacts/brief/today/global.md',
  ]) {
    writeFileSync(join(root, asset), '');
  }
  const entries = [];
  for (const day of ['today', 'yesterday']) {
    const editionDate = day === 'today' ? '2026-10-24' : '2026-10-23';
    for (const region of ['global', ...'abcdefghi']) {
      entries.push({ day, brief: { region, editionDate } });
      const file = day === 'today' && region === 'global' ? 'index.html' : `${day}/${region}.html`;
      writeFileSync(
        join(root, file),
        `<main data-edition-date="${editionDate}" data-region="${region}"></main>`
      );
    }
  }
  writeFileSync(source, JSON.stringify({ editionDay: '2026-10-24', entries }));
  const result = spawnSync(process.execPath, [script, root, output, source], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const sitemap = readFileSync(join(output, 'daily/sitemap.xml'), 'utf8');
  assert.deepEqual(sitemap.match(/<loc>.*?<\/loc>/g), ['<loc>https://highsignal.app/daily/</loc>']);
  assert.ok(sitemap.includes('<lastmod>2026-10-24</lastmod>'));
  assert.ok(existsSync(join(output, 'daily/yesterday/global.html')));
});
