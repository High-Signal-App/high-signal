import { istDay, istDayRange } from '../../packages/shared/src/core/history-access.ts';
import { isRegion } from '../../packages/shared/src/primitives/region.ts';
import { hasAuthCookie, isTrackingParameter } from './worker-cache-policy.mjs';
import { wantsMarkdown } from './agent-surfaces/http.mjs';

export function datedBriefResponse(request, assets, now) {
  if (!assets || !/\/(?:api\/md\/)?brief\/\d{4}-/.test(request.url)) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const url = new URL(request.url);
  const match = /^\/(api\/md\/)?brief\/(\d{4}-\d{2}-\d{2})(\.md)?\/?$/.exec(url.pathname);
  if (
    !match ||
    hasAuthCookie(request) ||
    [
      'authorization',
      'cf-access-jwt-assertion',
      'rsc',
      'next-router-state-tree',
      'next-router-prefetch',
      'next-url',
    ].some((key) => request.headers.has(key))
  )
    return null;
  if (
    url.searchParams.getAll('region').length > 1 ||
    [...url.searchParams.keys()].some((key) => key !== 'region' && !isTrackingParameter(key))
  )
    return null;
  now ??= new Date();
  const [, apiMarkdown, date, markdownSuffix] = match;
  if (!istDayRange(date) || date > istDay(now)) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }
  // Older editions retain their existing history challenge and verified archive reader.
  if (date < istDay(now, -1)) return null;
  const region = (url.searchParams.get('region') ?? 'global').trim().toLowerCase();
  const markdown = apiMarkdown || markdownSuffix || wantsMarkdown(request);
  const selected = isRegion(region) ? region : 'global';
  return readStampedAsset(request.method, assets, date, istDay(now), selected, markdown);
}

async function readStampedAsset(method, assets, date, today, selected, markdown) {
  // Yesterday may still occupy the publisher's "today" slot after midnight.
  // Validate the stamp on the very response we serve to survive a concurrent publication.
  const slots = date === today ? ['today'] : ['yesterday', 'today'];
  for (const slot of slots) {
    const home = slot === 'today' && selected === 'global';
    const path = home
      ? markdown
        ? '/daily/index.md'
        : '/daily/'
      : `/daily/${slot}/${selected}${markdown ? '.md' : ''}`;
    let asset;
    try {
      asset = await assets.fetch(
        new Request(new URL(path, 'https://highsignal.app'), {
          method,
          redirect: 'manual',
        })
      );
    } catch {
      return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    if (asset.status === 200 && asset.headers.get('X-Brief-Edition') === date) {
      const headers = new Headers(asset.headers);
      headers.set('Cache-Control', 'private, no-store');
      headers.set('Vary', 'Accept');
      if (markdown) headers.set('Access-Control-Allow-Origin', '*');
      return new Response(method === 'HEAD' ? null : asset.body, { headers });
    }
    await asset.body?.cancel();
    if (asset.status !== 200 && asset.status !== 404)
      return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
}
