import {
  buildBriefEditionReceipt,
  buildReaderEdition,
  istDay,
  istDayFromTimestamp,
  istDayRange,
  sanitizeBriefNewsItems,
  type BriefSnapshot,
  type Region,
} from '@high-signal/shared';

interface BriefReader {
  brief(params: { region: Region; date?: string }): Promise<BriefSnapshot>;
  briefDates(): Promise<{ dates: Array<{ date: string }> }>;
}

function ideasResearchUnavailable(receipt: ReturnType<typeof buildBriefEditionReceipt>): boolean {
  const ideas = receipt.states.ideas;
  return (
    ideas.source === 'live' &&
    ideas.status === 'unavailable' &&
    ideas.reason === 'community_research_unavailable' &&
    receipt.counts.ideas === 0
  );
}

/** Trust the edition response and its evidence, never the date index alone. */
function qualifiedEdition(
  brief: BriefSnapshot,
  date: string,
  region: Region,
  mode: 'live' | 'daily-static' = 'live'
): boolean {
  if (
    brief.publishStatus !== 'published' ||
    brief.editionDate !== date ||
    brief.region !== region
  ) {
    return false;
  }
  if (brief.timeZone !== 'Asia/Kolkata') return false;
  if (brief.stocks.some((item) => istDayFromTimestamp(item.publishedAt) !== date)) return false;
  const receipt = buildBriefEditionReceipt(brief);
  const news = brief.news ?? [];
  const showIdeasUnavailable = mode === 'daily-static' && ideasResearchUnavailable(receipt);
  const issues = receipt.issues.filter(
    (issue) =>
      !(news.length > 0 && issue.reason === 'edition_has_no_items') &&
      !(
        showIdeasUnavailable &&
        issue.section === 'ideas' &&
        issue.item === null &&
        issue.reason === 'community_research_unavailable'
      )
  );
  return (
    issues.length === 0 &&
    (receipt.publishable || news.length > 0 || showIdeasUnavailable) &&
    sanitizeBriefNewsItems(news).length === news.length &&
    news.every((item) => Number.isFinite(Date.parse(item.event_at)))
  );
}

export function isCurrentDailyStaticEdition(brief: BriefSnapshot, now: Date): boolean {
  return qualifiedEdition(brief, istDay(now), 'global', 'daily-static');
}

export function canShareCurrentBrief(
  brief: BriefSnapshot,
  region: Region,
  day: 'today' | 'yesterday',
  now = new Date()
): boolean {
  if (region !== 'global' || day !== 'today' || !qualifiedEdition(brief, istDay(now), region))
    return false;
  const edition = brief.readerEdition ?? buildReaderEdition(brief);
  return [edition.news, edition.signals, edition.ideas, edition.trends].some(
    (items) => items.length > 0
  );
}

function isChallenge(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 401 || status === 403;
}

function retainQualifiedNews(brief: BriefSnapshot): BriefSnapshot {
  const news = brief.news ?? [];
  const qualified = sanitizeBriefNewsItems(news).filter((item) =>
    Number.isFinite(Date.parse(item.event_at))
  );
  return qualified.length === news.length ? brief : { ...brief, news: qualified };
}

/** Read only public editions; the existing API retains all history/challenge gates. */
export async function resolveCurrentBrief(
  reader: BriefReader,
  region: Region,
  day: 'today' | 'yesterday',
  now = new Date(),
  mode: 'live' | 'daily-static' = 'live'
): Promise<BriefSnapshot> {
  const requestedDate = istDay(now, day === 'yesterday' ? -1 : 0);
  let unavailable = false;
  let pending: BriefSnapshot | undefined;
  try {
    // Live readers share the current refresh. Publication captures exact edition dates.
    const requested = retainQualifiedNews(
      await reader.brief({
        region,
        ...(day === 'yesterday' || mode === 'daily-static' ? { date: requestedDate } : {}),
      })
    );
    if (qualifiedEdition(requested, requestedDate, region, mode)) return requested;
    unavailable = Object.values(requested.categoryStates ?? {}).some(
      (state) => state.status === 'unavailable'
    );
    if (requested.publishStatus === 'pending') pending = requested;
  } catch (error) {
    unavailable = true;
    if (isChallenge(error)) return emptyBrief();
  }

  // A missing static view shows its own date and an empty status.
  if (mode === 'daily-static') return emptyBrief();
  try {
    const { dates } = await reader.briefDates();
    const candidates = [...new Set(dates.map((item) => item.date))]
      .filter((date) => istDayRange(date) !== null && date < requestedDate)
      .sort()
      .reverse();
    for (const date of candidates) {
      try {
        const brief = retainQualifiedNews(await reader.brief({ region, date }));
        if (qualifiedEdition(brief, date, region)) return brief;
      } catch (error) {
        unavailable = true;
        // A challenge is an access boundary, not a reason to try another route.
        if (isChallenge(error)) break;
      }
    }
  } catch {
    unavailable = true;
  }
  return emptyBrief();

  function emptyBrief(): BriefSnapshot {
    const state = unavailable
      ? { status: 'unavailable' as const, source: 'live' as const, reason: 'brief_api_unavailable' }
      : { status: 'empty' as const, source: 'live' as const, reason: 'no_qualified_edition' };
    return {
      generatedAt: now.toISOString(),
      editionDate: requestedDate,
      timeZone: 'Asia/Kolkata',
      region,
      publishStatus: 'pending',
      ...(pending?.nextExpectedPublishAt
        ? { nextExpectedPublishAt: pending.nextExpectedPublishAt }
        : {}),
      stocks: [],
      ideas: [],
      trends: [],
      news: [],
      categoryStates: { stocks: state, ideas: state, trends: state },
    };
  }
}
