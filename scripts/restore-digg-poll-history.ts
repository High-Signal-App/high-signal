// Pipe JSONL from a local digg_feed_snapshots export to this script. Each output
// record has the original digg_cluster_snapshots schema. Keep fallback rows from
// that table alongside the output. This command never writes to a database.
import { createInterface } from 'node:readline';
import { restorePollObservations } from '../workers/api/src/lib/digg-poll-history';

async function restore() {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const poll = {
      feedKind: row.feed_kind,
      feedUrl: row.feed_url,
      retrievedAt: row.retrieved_at,
      generatedAt: row.generated_at,
      rawPayloadHash: row.raw_payload_hash,
      rawPayload: JSON.parse(row.raw_payload),
    };
    for (const observation of await restorePollObservations(poll)) {
      if (!process.stdout.write(JSON.stringify(observation) + '\n')) {
        await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
      }
    }
  }
}
restore().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
