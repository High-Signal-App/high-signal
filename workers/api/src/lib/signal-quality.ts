import { sourceDocumentText } from './source-document-text';
import {
  assessSignalQuality,
  canonicalSourceUrl,
  isContextOnlyEvidenceSource,
  judgePublishability,
  oppositeDirectionConflictIds,
  rollupEvidence,
  type ClaimEvidenceLink,
  type BriefSnapshot,
} from '@high-signal/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, schema } from '../db';

interface PublicationContext {
  oppositeDirectionConflict?: boolean;
  unresolvedContradictions?: number;
  semanticOrigins?: string[];
  requireSemanticOrigins?: boolean;
}

const D1_IN_QUERY_CHUNK_SIZE = 90;

export function d1QueryChunks<T>(values: T[]): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += D1_IN_QUERY_CHUNK_SIZE) {
    result.push(values.slice(index, index + D1_IN_QUERY_CHUNK_SIZE));
  }
  return result;
}

export function serializeClaimEvidenceLink(
  link: typeof schema.claimEvidenceLinks.$inferSelect
): ClaimEvidenceLink {
  return {
    id: link.id,
    claimId: link.claimId,
    evidenceUrl: link.evidenceUrl,
    sourceDocumentId: link.sourceDocumentId ?? null,
    originatingEvidenceId: link.originatingEvidenceId ?? null,
    semanticAlignment: link.semanticAlignment,
    role: link.role,
    weight: link.weight,
    notes: link.notes ?? null,
    addedAt: link.addedAt.toISOString(),
    addedBy: link.addedBy ?? null,
  };
}

/** Preserve stored audit rows while enforcing the linked document's evidence policy. */
export async function sourceAwareEvidenceLinks(
  database: ReturnType<typeof db>,
  links: Array<typeof schema.claimEvidenceLinks.$inferSelect>
) {
  const ids = [
    ...new Set(links.flatMap((link) => (link.sourceDocumentId ? [link.sourceDocumentId] : []))),
  ];
  const contextReasons = new Map<string, string>();
  const canonicalUrls = new Map<string, string>();
  for (const chunk of d1QueryChunks(ids)) {
    const documents = await database
      .select({
        id: schema.sourceDocuments.id,
        canonicalUrl: schema.sourceDocuments.canonicalUrl,
        source: schema.sourceDocuments.source,
        rawText: sourceDocumentText,
        parsedFields: sql<string | null>`${schema.sourceDocuments.parsedFields}`,
      })
      .from(schema.sourceDocuments)
      .where(inArray(schema.sourceDocuments.id, chunk));
    for (const document of documents) {
      canonicalUrls.set(document.id, document.canonicalUrl);
      if (isContextOnlyEvidenceSource(document.source, document.rawText, document.parsedFields))
        contextReasons.set(
          document.id,
          isContextOnlyEvidenceSource(document.source, document.rawText)
            ? 'source:techmeme'
            : 'source:context_only'
        );
    }
  }
  return links.map((link) => {
    const contextReason = contextReasons.get(link.sourceDocumentId ?? '');
    const canonical = canonicalUrls.get(link.sourceDocumentId ?? '');
    const mismatched =
      typeof canonical === 'string' &&
      canonicalSourceUrl(canonical) !== canonicalSourceUrl(link.evidenceUrl);
    if (!contextReason && !mismatched) return link;
    return {
      ...link,
      role: 'context' as const,
      semanticAlignment: 'unverified' as const,
      notes: `${link.notes ?? ''} alignment:unverified ${contextReason ?? 'citation:url_mismatch'}`,
    };
  });
}

/** Recheck cached provenance, including protected history, against retained source owners. */
export async function refreshBriefSnapshotEvidence(
  database: ReturnType<typeof db>,
  snapshot: BriefSnapshot
): Promise<BriefSnapshot> {
  const items = [...snapshot.stocks, ...snapshot.ideas, ...snapshot.trends];
  const claimIds = [
    ...new Set(
      items.flatMap((item) => (item.provenance?.claimId ? [item.provenance.claimId] : []))
    ),
  ];
  const rows: Array<typeof schema.claimEvidenceLinks.$inferSelect> = [];
  for (const ids of d1QueryChunks(claimIds)) {
    rows.push(
      ...(await database
        .select()
        .from(schema.claimEvidenceLinks)
        .where(inArray(schema.claimEvidenceLinks.claimId, ids)))
    );
  }
  const links = await sourceAwareEvidenceLinks(database, rows);
  const refresh = <T extends { provenance?: BriefSnapshot['stocks'][number]['provenance'] }>(
    item: T
  ): T => {
    if (!item.provenance) return item;
    if (!item.provenance.claimId) return { ...item, provenance: undefined };
    const rollup = rollupEvidence(
      links
        .filter((link) => link.claimId === item.provenance!.claimId)
        .map(serializeClaimEvidenceLink)
    );
    return {
      ...item,
      provenance: {
        ...item.provenance,
        evidenceCount: rollup.supportingUrls.length,
        primaryCount: rollup.primary,
        corroborationCount: rollup.corroboration,
        contradictionCount: rollup.contradiction,
        independentOriginCount: rollup.supportingOrigins.length,
        evidenceUrls: rollup.supportingUrls,
      },
    };
  };
  return {
    ...snapshot,
    stocks: snapshot.stocks.map(refresh),
    ideas: snapshot.ideas.map(refresh),
    trends: snapshot.trends.map(refresh),
  };
}

export function enrichSignal<T extends typeof schema.signals.$inferSelect>(
  signal: T,
  context: PublicationContext = {}
) {
  const quality = assessSignalQuality({
    signalType: signal.signalType,
    primaryEntityId: signal.primaryEntityId,
    confidence: signal.confidence,
    evidenceUrls: (signal.evidenceUrls ?? []) as string[],
    bodyMd: signal.bodyMd,
    direction: signal.direction,
    publishedAt: signal.publishedAt,
    oppositeDirectionConflict: context.oppositeDirectionConflict,
    unresolvedContradictions: context.unresolvedContradictions,
    semanticOrigins: context.semanticOrigins,
    requireSemanticOrigins: context.requireSemanticOrigins,
  });
  return {
    ...signal,
    contentCategory: quality.contentCategory,
    qualityScore: quality.score,
    qualityBand: quality.band,
    publishable: quality.publishable,
    sourceClasses: quality.sourceClasses,
    independentSourceCount: quality.independentSourceCount,
    qualityReasons: quality.reasons,
  };
}

/**
 * Split enriched rows into what is served and how many were withheld.
 *
 * A count of served rows alone cannot distinguish "nothing was published" from
 * "rows were published and then withheld by the publishability gate". Every
 * public surface that drops unpublishable rows reports `withheldCount` so a
 * consumer can tell an empty day from a fully withheld one. Nothing about what
 * is served changes: withheld rows stay out of the payload.
 */
export function partitionPublishable<T extends { publishable: boolean }>(signals: readonly T[]) {
  const published = signals.filter((signal) => signal.publishable);
  return { published, withheldCount: signals.length - published.length };
}

export function enrichSignals<T extends typeof schema.signals.$inferSelect>(signals: T[]) {
  const conflicts = oppositeDirectionConflictIds(signals);
  return signals.map((signal) =>
    enrichSignal(signal, { oppositeDirectionConflict: conflicts.has(signal.id) })
  );
}

/** Enrich public rows with the same published claim receipts used by the brief. */
export async function enrichPublishedSignals<T extends typeof schema.signals.$inferSelect>(
  d1: D1Database,
  signals: T[]
) {
  const conflicts = oppositeDirectionConflictIds(signals);
  const signalIds = signals.map((signal) => signal.id);
  if (signalIds.length === 0) return [];
  const database = db(d1);
  const claims: Array<typeof schema.claimRecords.$inferSelect> = [];
  for (const signalIdChunk of d1QueryChunks(signalIds)) {
    claims.push(
      ...(await database
        .select()
        .from(schema.claimRecords)
        .where(
          and(
            inArray(schema.claimRecords.signalId, signalIdChunk),
            eq(schema.claimRecords.reviewStatus, 'published')
          )
        ))
    );
  }
  const claimIds = claims.map((claim) => claim.id);
  const links: Array<typeof schema.claimEvidenceLinks.$inferSelect> = [];
  for (const claimIdChunk of d1QueryChunks(claimIds)) {
    links.push(
      ...(await database
        .select()
        .from(schema.claimEvidenceLinks)
        .where(inArray(schema.claimEvidenceLinks.claimId, claimIdChunk)))
    );
  }
  const linksByClaim = new Map<string, ClaimEvidenceLink[]>();
  for (const link of await sourceAwareEvidenceLinks(database, links)) {
    const list = linksByClaim.get(link.claimId) ?? [];
    list.push(serializeClaimEvidenceLink(link));
    linksByClaim.set(link.claimId, list);
  }
  const contexts = new Map<
    string,
    Pick<PublicationContext, 'semanticOrigins' | 'unresolvedContradictions'>
  >();
  for (const claim of claims) {
    if (!claim.signalId) continue;
    const rollup = rollupEvidence(linksByClaim.get(claim.id) ?? []);
    const current = contexts.get(claim.signalId) ?? {
      semanticOrigins: undefined,
      unresolvedContradictions: 0,
    };
    current.unresolvedContradictions = Math.max(
      current.unresolvedContradictions ?? 0,
      rollup.contradiction
    );
    if (judgePublishability(rollup).publishable) current.semanticOrigins = rollup.supportingOrigins;
    contexts.set(claim.signalId, current);
  }
  return signals.map((signal) => {
    const claimContext = contexts.get(signal.id);
    return enrichSignal(signal, {
      oppositeDirectionConflict: conflicts.has(signal.id),
      unresolvedContradictions: claimContext?.unresolvedContradictions ?? 0,
      semanticOrigins: claimContext?.semanticOrigins,
      requireSemanticOrigins: true,
    });
  });
}
