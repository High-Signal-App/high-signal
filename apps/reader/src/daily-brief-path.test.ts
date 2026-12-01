import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dailyBriefPathFromQuery } from './daily-brief-path';

test('old brief links clamp to existing pages and fall back for regions without news', () => {
  const counts = { 'today/north-america': 14, 'yesterday/europe': 0 };
  const regions = ['global', 'north-america', 'europe'] as const;
  assert.equal(
    dailyBriefPathFromQuery('?region=north-america&news_page=999', regions, counts),
    '/daily/today/north-america/news/14'
  );
  assert.equal(
    dailyBriefPathFromQuery('?region=north-america&news_page=2', regions, counts),
    '/daily/today/north-america/news/2'
  );
  assert.equal(
    dailyBriefPathFromQuery('?day=yesterday&region=europe&news_page=999', regions, counts),
    '/daily/yesterday/europe'
  );
  assert.equal(dailyBriefPathFromQuery('?region=unknown&news_page=-1', regions, counts), '/daily/');
});
