import type { Region } from '@high-signal/shared';

export function dailyBriefPath(day: 'today' | 'yesterday', region: Region, newsPage?: number) {
  if (day === 'today' && region === 'global' && newsPage === undefined) return '/daily/';
  return `/daily/${day}/${region}${newsPage === undefined ? '' : `/news/${newsPage}`}`;
}
