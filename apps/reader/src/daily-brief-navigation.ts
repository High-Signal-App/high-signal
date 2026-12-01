import { REGIONS } from '@high-signal/shared';
import { dailyBriefPathFromQuery } from './daily-brief-path';

// Preserve previously shared query-string URLs after the edge redirect to /daily/.
if (location.pathname === '/daily/' && location.search) {
  const counts = JSON.parse(
    document.querySelector<HTMLElement>('[data-brief-page-counts]')?.dataset.briefPageCounts ?? '{}'
  );
  const path = dailyBriefPathFromQuery(location.search, REGIONS, counts);
  if (path !== location.pathname) location.replace(`${path}${location.hash}`);
}
