import { sql } from 'drizzle-orm';
import type { DB } from '../db';

export const BRIEF_ARCHIVE_PREFIX = '{"hsBriefArchiveV1":';
const BYTE_LIMIT = 2_000_000;
const HASH = /^[0-9a-f]{64}$/;

export class BriefArchiveUnavailable extends Error {}

function requireFormat(condition: unknown): asserts condition {
  if (!condition) throw new BriefArchiveUnavailable('Historical Brief failed its archive checks');
}

export function briefArchivePointer(text: string, date: string, region: string) {
  if (!text.startsWith(BRIEF_ARCHIVE_PREFIX)) return null;
  let fields: unknown;
  try {
    const pointer = JSON.parse(text);
    requireFormat(Array.isArray(pointer.references));
    fields = pointer.hsBriefArchiveV1;
  } catch {
    throw new BriefArchiveUnavailable('Invalid historical Brief pointer');
  }
  requireFormat(Array.isArray(fields) && fields.length === 7);
  const [digest, day, edition, rowHash, byteLength, publicItemCount, citedItemCount] = fields;
  requireFormat(day === date && edition === region);
  requireFormat(typeof digest === 'string' && HASH.test(digest));
  requireFormat(typeof rowHash === 'string' && HASH.test(rowHash));
  requireFormat(Number.isSafeInteger(byteLength) && byteLength > 0 && byteLength <= BYTE_LIMIT);
  requireFormat(Number.isSafeInteger(publicItemCount) && publicItemCount >= 0);
  requireFormat(
    Number.isSafeInteger(citedItemCount) && citedItemCount >= 0 && citedItemCount <= publicItemCount
  );
  return { digest, rowHash, byteLength, publicItemCount, citedItemCount };
}

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}

async function inflate(bytes: Uint8Array<ArrayBuffer>) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > BYTE_LIMIT) {
        await reader.cancel();
        throw new BriefArchiveUnavailable('Historical Brief day exceeds its decoding limit');
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/** Read the stored JSON bytes before applying any existing publication or access policy. */
export async function resolveBriefJson(database: DB, text: string, date: string, region: string) {
  const pointer = briefArchivePointer(text, date, region);
  if (!pointer) return text;
  try {
    const row = await database.get<{ gzip_base64: string }>(sql`
      SELECT gzip_base64 FROM brief_history_days
      WHERE digest = ${pointer.digest} AND length(gzip_base64) <= ${BYTE_LIMIT}
    `);
    requireFormat(row && typeof row.gzip_base64 === 'string');
    const compressed = Uint8Array.from(atob(row.gzip_base64), (char) => char.charCodeAt(0));
    requireFormat((await sha256(compressed)) === pointer.digest);
    const [format, day, dictionary, regions] = JSON.parse(await inflate(compressed));
    requireFormat(format === 1 && day === date && Array.isArray(dictionary));
    requireFormat(regions && Object.hasOwn(regions, region) && Array.isArray(regions[region]));
    let chars = 0;
    const parts = [];
    for (const i of regions[region]) {
      requireFormat(Number.isInteger(i) && i >= 0 && i < dictionary.length);
      const piece = dictionary[i];
      requireFormat(typeof piece === 'string' && piece.length > 0);
      chars += piece.length;
      requireFormat(chars <= pointer.byteLength);
      parts.push(piece);
    }
    const original = parts.join('');
    const bytes = new TextEncoder().encode(original);
    requireFormat(
      bytes.byteLength === pointer.byteLength && (await sha256(bytes)) === pointer.rowHash
    );
    return original;
  } catch {
    throw new BriefArchiveUnavailable('Historical Brief storage is unavailable');
  }
}
