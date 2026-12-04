import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const { editionDay, entries } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
for (const { day, brief } of entries) {
  // Pending views use the capture time as generatedAt. All published fields,
  // array ordering and source links are included in the content comparison.
  const source = brief.publishStatus === 'pending' ? { ...brief, generatedAt: null } : brief;
  const canonical = JSON.stringify(source, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]])
        )
      : value
  );
  const sha256 = createHash('sha256').update(canonical).digest('hex');
  console.log(
    'edition-checksum-v1 ' +
      JSON.stringify({
        editionDay,
        day,
        region: brief.region,
        generatedAt: source.generatedAt,
        sha256,
      })
  );
}
