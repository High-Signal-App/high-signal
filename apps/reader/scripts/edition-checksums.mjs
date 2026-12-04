import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

function hash(object) {
  const canonical = JSON.stringify(object, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]])
        )
      : value
  );
  return createHash('sha256').update(canonical).digest('hex');
}

function editorial(value) {
  if (Array.isArray(value)) return value.map(editorial);
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, field] of Object.entries(value)) {
    if (
      /(?:At|_at|Count|_count)$/.test(key) ||
      [
        'generatedAt',
        'attentionDurationHours',
        'position',
        'positionDelta',
        'peakPosition',
        'matchConfidence',
        'newsReadingMinutes',
        'totalNews',
        'totalSignals',
        'nextExpectedPublishAt',
      ].includes(key)
    )
      continue;
    // A citation collection is a set. Source order inside each named story,
    // section, and the edition itself remains part of the editorial decision.
    result[key] =
      ['sourceUrls', 'evidenceUrls', 'source_references'].includes(key) && Array.isArray(field)
        ? field.map(editorial).sort((a, b) => {
            const x = typeof a === 'string' ? a : JSON.stringify([a.url, a.source, a.recordId]);
            const y = typeof b === 'string' ? b : JSON.stringify([b.url, b.source, b.recordId]);
            return x < y ? -1 : x > y ? 1 : 0;
          })
        : editorial(field);
  }
  return result;
}

const { editionDay, entries } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
for (const { day, brief } of entries) {
  const source = brief.publishStatus === 'pending' ? { ...brief, generatedAt: null } : brief;
  const {
    attentionLeaders = [],
    emergingBeforeMainstream = [],
    attentionEvidenceGaps = [],
    ...core
  } = source;
  const content = editorial(core);
  const attention = editorial({
    attentionLeaders,
    emergingBeforeMainstream,
    attentionEvidenceGaps,
  });
  console.log(
    'edition-checksum-v1 ' +
      JSON.stringify({
        editionDay,
        day,
        region: brief.region,
        generatedAt: source.generatedAt,
        sha256: hash(source),
        coreSha256: hash(content),
        editorialSha256: hash({ content, attention }),
      })
  );
}
