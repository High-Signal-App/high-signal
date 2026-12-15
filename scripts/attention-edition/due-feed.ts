type FeedStatus = {
  feedKind?: string;
  feedKey?: string;
  feedUrl: string;
  lastRetrievedAt: string | null;
  dueAt: string | null;
};

// Capture slots are aligned to the clock, but real fetches can be delayed. Use
// the handler's per-feed watermark, including mixed eligible/ineligible batches.
export function dueFeed(
  feed: Pick<FeedStatus, 'feedKind' | 'feedKey' | 'feedUrl'>,
  retrievedAt: string,
  statuses: FeedStatus[]
) {
  const status = statuses.find(
    (row) =>
      row.feedKind === feed.feedKind && row.feedKey === feed.feedKey && row.feedUrl === feed.feedUrl
  );
  if (!status) throw new Error('Unrecognized replay feed');
  if (status.lastRetrievedAt === null && status.dueAt === null) return true;
  const prior = Date.parse(status.lastRetrievedAt ?? '');
  const due = Date.parse(status.dueAt ?? '');
  const received = Date.parse(retrievedAt);
  if (!(prior < received && prior < due)) throw new Error('Invalid replay feed watermark');
  return received >= due;
}
