import type { Region } from '@high-signal/shared';

export function dailyBriefPath(day: 'today' | 'yesterday', region: Region, newsPage?: number) {
  if (day === 'today' && region === 'global' && newsPage === undefined) return '/daily/';
  return `/daily/${day}/${region}${newsPage === undefined ? '' : `/news/${newsPage}`}`;
}

export function dailyBriefPathFromQuery(
  search: string,
  regions: readonly Region[],
  pageCounts: Record<string, number>
) {
  const query = new URLSearchParams(search);
  const region = regions.find((item) => item === query.get('region')) ?? 'global';
  const day = query.get('day') === 'yesterday' ? 'yesterday' : 'today';
  const newsPage = Number(query.get('news_page'));
  const pageCount = pageCounts[`${day}/${region}`] ?? 0;
  const page =
    Number.isSafeInteger(newsPage) && newsPage > 0 && pageCount > 0
      ? Math.min(newsPage, pageCount)
      : undefined;
  return dailyBriefPath(day, region, page);
}
