import { REGIONS, type Region } from '@high-signal/shared';
import { dailyBriefPath } from './daily-brief-path';

// Preserve previously shared query-string URLs after the edge redirect to /daily/.
if (location.pathname === '/daily/' && location.search) {
  const query = new URLSearchParams(location.search);
  const region = REGIONS.find((item) => item === query.get('region')) ?? ('global' as Region);
  const day = query.get('day') === 'yesterday' ? 'yesterday' : 'today';
  const newsPage = Number(query.get('news_page'));
  const page = Number.isSafeInteger(newsPage) && newsPage > 0 ? newsPage : undefined;
  const path = dailyBriefPath(day, region, page);
  if (path !== location.pathname) location.replace(`${path}${location.hash}`);
}
