import { istDay, istDayRange } from '../../packages/shared/src/core/history-access.ts';
import { isRegion } from '../../packages/shared/src/primitives/region.ts';
import { wantsMarkdown } from './agent-surfaces/http.mjs';

export function datedBriefResponse(request, now = new Date()) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const url = new URL(request.url);
  const match = /^\/(api\/md\/)?brief\/(\d{4}-\d{2}-\d{2})(\.md)?\/?$/.exec(url.pathname);
  if (!match) return null;
  const [, apiMarkdown, date, markdownSuffix] = match;
  if (!istDayRange(date) || date > istDay(now)) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  // Older editions retain their existing history challenge and verified archive reader.
  if (date < istDay(now, -1)) return null;
  const region = (url.searchParams.get('region') ?? 'global').trim().toLowerCase();
  const markdown = apiMarkdown || markdownSuffix || wantsMarkdown(request);
  const location = `/daily/edition/${date}/${isRegion(region) ? region : 'global'}${markdown ? '.md' : ''}`;
  // A date outside the verified static publication fails closed to its own static 404.
  return new Response(null, {
    status: 307,
    headers: {
      Location: location,
      'Cache-Control': 'private, no-store',
      Vary: 'Accept',
      ...(markdown ? { 'Access-Control-Allow-Origin': '*' } : {}),
    },
  });
}
