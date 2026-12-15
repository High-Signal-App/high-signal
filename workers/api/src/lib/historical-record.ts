import { z } from 'zod';

/** A private object binding. Request parameters never select an object key. */
type ArchiveObject = { size: number; body: ReadableStream<Uint8Array> };
export type HistoricalRecordBindings = {
  HISTORICAL_RECORD_OBJECTS?: { get(key: string): Promise<ArchiveObject | null> };
  HISTORICAL_RECORD_GENERATION?: string;
};

export type RecordProofRow = {
  id: string;
  source: string;
  url: string;
  title: string | null;
  content: string | null;
  entity: string | null;
  entityName: string | null;
  publishedAt: number | Date;
  ingestedAt: number | Date;
  retainedText: string | null;
  documentFetchedAt: number | Date | null;
  documentHash: string | null;
  discussionUrl: unknown;
  canonicalUrl: string | null;
};

type Grant = {
  documentId: string | null;
  entityId: string | null;
  blockNumber: number;
  sha256: string;
  packedBytes: number;
  rawBytes: number;
};

const DIGEST = /^[a-f0-9]{64}$/;
const MAX_PACKED_BYTES = 2 * 1024 * 1024;
const MAX_RAW_BYTES = 10 * 1024 * 1024;

async function readExactly(stream: ReadableStream<Uint8Array>, size: number) {
  const bytes = new Uint8Array(size);
  const reader = stream.getReader();
  let offset = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (offset + next.value.byteLength > size) {
        await reader.cancel();
        throw new Error('Historical object exceeds declared size');
      }
      bytes.set(next.value, offset);
      offset += next.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (offset !== size) throw new Error('Incomplete historical object');
  return bytes;
}

function validSize(value: number, max: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= max;
}

const text = z.string().nullable();
const detailTuple = z.tuple([
  z.string(),
  z.string(),
  z.string(),
  text,
  text,
  text,
  text,
  z.int(),
  z.int(),
  text,
  z.int().nullable(),
  text,
  z.unknown(),
  text,
  text,
]);

function recordFromBlock(block: unknown, requestedId: string, grant: Grant): RecordProofRow {
  if (!Array.isArray(block) || !block.length || block.length > 96) {
    throw new Error('Invalid historical detail block');
  }
  const matching = block.filter((row) => Array.isArray(row) && row[0] === requestedId);
  if (matching.length !== 1) throw new Error('Invalid record location');
  const [
    id,
    source,
    url,
    title,
    content,
    entity,
    entityName,
    publishedAt,
    ingestedAt,
    retainedText,
    documentFetchedAt,
    documentHash,
    discussionUrl,
    canonicalUrl,
    documentId,
  ] = detailTuple.parse(matching[0]);
  if (documentId !== grant.documentId || entity !== grant.entityId)
    throw new Error('Historical grant provenance mismatch');
  return {
    id,
    source,
    url,
    title,
    content,
    entity,
    entityName,
    publishedAt,
    ingestedAt,
    retainedText,
    documentFetchedAt,
    documentHash,
    discussionUrl,
    canonicalUrl,
  };
}

const grantQuery = `
  SELECT g.document_id AS documentId, g.entity_id AS entityId, b.block_number AS blockNumber, b.sha256, b.packed_bytes AS packedBytes, b.raw_bytes AS rawBytes
  FROM historical_record_grants g JOIN historical_record_blocks b ON b.id=g.block_id
  WHERE g.id=? AND b.generation=?
`;

/** Called after a successful live D1 miss. Unknown and revoked IDs never touch storage. */
export async function readHistoricalRecord(
  env: HistoricalRecordBindings & { DB: D1Database },
  id: string
) {
  const store = env.HISTORICAL_RECORD_OBJECTS;
  const generation = env.HISTORICAL_RECORD_GENERATION;
  if (!generation || !store) return undefined;
  if (!DIGEST.test(generation)) throw new Error('Invalid immutable generation');
  const currentGrant = () => env.DB.prepare(grantQuery).bind(id, generation).first<Grant>();
  const grant = await currentGrant();
  if (!grant) return undefined;
  const { blockNumber, sha256, packedBytes, rawBytes } = grant;
  if (
    !Number.isSafeInteger(blockNumber) ||
    blockNumber < 0 ||
    !DIGEST.test(sha256) ||
    !validSize(packedBytes, MAX_PACKED_BYTES) ||
    !validSize(rawBytes, MAX_RAW_BYTES)
  ) {
    throw new Error('Invalid historical grant');
  }
  const obj = await store.get(`${generation}/detail/${blockNumber}.gz`);
  if (!obj || obj.size !== packedBytes) throw new Error('Missing or changed historical object');
  const bytes = await readExactly(obj.body, packedBytes);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== sha256) throw new Error('Historical digest mismatch');
  const decoded = await readExactly(
    new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip')),
    rawBytes
  );
  const result = recordFromBlock(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded)),
    id,
    grant
  );
  // The grant may have changed while fetching the object. Never serve the previous proof.
  const confirmed = await currentGrant();
  if (!confirmed) return undefined;
  if (
    confirmed.blockNumber !== blockNumber ||
    confirmed.sha256 !== sha256 ||
    confirmed.documentId !== grant.documentId ||
    confirmed.entityId !== grant.entityId
  )
    throw new Error('Historical grant changed');
  return result;
}
