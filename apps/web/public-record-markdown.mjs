import { handleCachedMarkdownDocument, resolvePublicMarkdownTarget } from './agent-edge.mjs';
import { publicRecordDocument, publicRecordId } from './public-record-document.mjs';
import { hasAuthCookie } from './worker-cache-policy.mjs';

export async function handlePublicRecordMarkdown(request, env, ctx, { cache, cacheBuildId } = {}) {
  const target = resolvePublicMarkdownTarget(request);
  if (!target || !/^\/data\/records\/[^/]+$/.test(target.publicPath)) return null;
  return handleCachedMarkdownDocument(
    request,
    async () => {
      const id = publicRecordId(target.publicPath);
      if (!id) return null;
      if (!env?.API) throw new Error('Public record source unavailable');
      const response = await env.API.fetch(
        new Request(`https://api/data/records/${encodeURIComponent(id)}`, {
          headers: { Accept: 'application/json' },
        })
      );
      if (response.status === 404) return null;
      if (
        !response.ok ||
        !(response.headers.get('content-type') ?? '').includes('application/json')
      )
        throw new Error('Public record source unavailable');
      return publicRecordDocument(target.publicPath, await response.json());
    },
    {
      cache,
      cacheBuildId,
      cacheEnabled:
        !request.headers.has('authorization') &&
        !request.headers.has('cf-access-jwt-assertion') &&
        !hasAuthCookie(request),
      waitUntil: (promise) => ctx.waitUntil(promise),
    }
  );
}
