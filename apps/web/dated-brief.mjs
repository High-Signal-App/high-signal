import { istDay, istDayRange } from '../../packages/shared/src/core/history-access.ts';
import { isRegion } from '../../packages/shared/src/primitives/region.ts';
import { wantsMarkdown } from './agent-surfaces/http.mjs';

export async function datedBriefResponse(request, now = new Date(), fetchAsset = fetch) {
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
  const selected = isRegion(region) ? region : 'global';
  // Yesterday may still occupy the publisher's "today" slot after midnight.
  // Validate the stamp on the very response we serve to survive a concurrent publication.
  const slots = date === istDay(now) ? ['today'] : ['yesterday', 'today'];
  for (const slot of slots) {
    const home = slot === 'today' && selected === 'global';
    const path = home
      ? markdown
        ? '/daily/index.md'
        : '/daily/'
      : `/daily/${slot}/${selected}${markdown ? '.md' : ''}`;
    let asset;
    try {
      asset = await fetchAsset(
        new Request(new URL(path, 'https://highsignal.app'), {
          method: request.method,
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
      return new Response(request.method === 'HEAD' ? null : asset.body, { headers });
    }
    await asset.body?.cancel();
    if (asset.status !== 200 && asset.status !== 404)
      return new Response(null, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
}
