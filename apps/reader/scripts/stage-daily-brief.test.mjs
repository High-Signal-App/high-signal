import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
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
    name: 'an incorrect current global date',
    editionDate: '2026-10-23',
    error: /Latest Brief and publication marker dates disagree/,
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
