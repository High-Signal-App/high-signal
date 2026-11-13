import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as policy from '../apps/web/worker-cache-policy.mjs';
import * as registry from '../apps/web/public-route-registry.mjs';
import * as timing from '../apps/web/timing.mjs';

const filename = fileURLToPath(import.meta.url);
const web = resolve(dirname(filename), '../apps/web');
const cachedBody = '<main>Cached public source</main>';
const renderedBody =
  '<main data-high-signal-public-cache="source-detail-v1">Rendered source</main>';

async function moduleGraph(scenario) {
  const request = new Request(`https://highsignal.app${scenario.path ?? '/data/news'}`, {
    headers: { Accept: 'text/html', ...scenario.headers },
  });
  const seeded = new Request(
    `https://highsignal.app${scenario.seed ?? scenario.path ?? '/data/news'}`,
    {
      headers: scenario.rsc ? { RSC: '1' } : {},
    }
  );
  const stored = new Map();
  if (!scenario.miss)
    stored.set(policy.cacheKeyForRequest(seeded, scenario.seedBuild ?? 'fixture-build').url, {
      body: cachedBody,
      headers: {
        'Content-Type': scenario.sitemap
          ? 'application/xml'
          : scenario.rsc
            ? 'text/x-component'
            : 'text/html',
      },
    });
  const pending = [];
  const context = vm.createContext({
    Request,
    Response,
    Headers,
    URL,
    Date,
    performance,
    console,
    nextModules: 0,
    backendCalls: 0,
    cacheLookups: 0,
    cachePuts: 0,
    observerCalls: 0,
    renderedBody,
    caches: {
      default: {
        async match(key) {
          context.cacheLookups++;
          const value = stored.get(typeof key === 'string' ? key : key.url);
          return value ? new Response(value.body, { headers: value.headers }) : undefined;
        },
        async put(key, response) {
          context.cachePuts++;
          stored.set(typeof key === 'string' ? key : key.url, {
            body: await response.text(),
            headers: Object.fromEntries(response.headers),
          });
        },
      },
    },
  });
  const none = () => null;
  const fixtures = new Map([
    ['worker-cache-policy.mjs', policy],
    ['public-route-registry.mjs', registry],
    ['timing.mjs', timing],
    ['cache-build-id.mjs', { CACHE_BUILD_ID: 'fixture-build' }],
    ['reader-build.mjs', { READER_BUILD: { source: 'a'.repeat(40) } }],
    [
      'agent-edge.mjs',
      {
        handleAgentEdge: none,
        resolvePublicMarkdownTarget: none,
        handleCachedCrawlerMarkdown: async () => null,
        handleCachedRenderedMarkdown: async () => null,
        agentDiscoveryLinkHeader: () => '',
        RATE_LIMIT_HEADERS: {},
        wantsMarkdown: () => false,
      },
    ],
    [
      'source-discovery.mjs',
      { isSourceDiscovery: () => false, handleSourceDiscovery: async () => null },
    ],
    [
      'reader-artifacts.mjs',
      {
        serveReaderArtifact: async () =>
          scenario.artifact ? new Response('Published artifact') : null,
        loadPublishedBriefMarkdown: async () => undefined,
      },
    ],
    [
      'public-sitemap.mjs',
      {
        qualifyPublicSitemap: async (_request, response) =>
          scenario.sitemap ? new Response('Qualified sitemap', response) : response,
      },
    ],
    ['public-docs-edge.mjs', { handlePublicDocs: async () => null }],
    ['abuse-guard.mjs', { guardPublicRequest: none }],
    ['cache-summary.mjs', { createCacheSummary: () => none }],
    ['app-health.mjs', { observeWebRequest: () => context.observerCalls++ }],
    ['public-record-markdown.mjs', { handlePublicRecordMarkdown: async () => null }],
    ['public-record-html.mjs', { handlePublicRecordHtml: async () => null }],
  ]);
  const modules = new Map();
  function module(id) {
    if (modules.has(id)) return modules.get(id);
    let value;
    if (
      ['worker.mjs', 'legacy-worker.mjs', 'public-document-cache.mjs'].includes(
        id.slice(id.lastIndexOf('/') + 1)
      )
    ) {
      value = new vm.SourceTextModule(readFileSync(id, 'utf8'), {
        context,
        identifier: id,
        importModuleDynamically: async (specifier, origin) => {
          const dependency = link(specifier, origin);
          if (dependency.status === 'unlinked') await dependency.link(link);
          if (dependency.status === 'linked') await dependency.evaluate();
          return dependency;
        },
      });
    } else if (id.endsWith('/.open-next/worker.js')) {
      value = new vm.SourceTextModule(
        `
        globalThis.nextModules++;
        export class DOQueueHandler {}; export class DOShardedTagCache {}; export class BucketCachePurge {};
        export default { async fetch(request) {
          globalThis.backendCalls++;
          return new Response(globalThis.renderedBody, {headers: {'Content-Type':request.headers.get('rsc')==='1'?'text/x-component':'text/html', 'Cache-Control':'public, max-age=60, s-maxage=300'}});
        }};
      `,
        { context, identifier: id }
      );
    } else {
      const exports = id.includes('/.open-next/.build/durable-objects/')
        ? { DOQueueHandler: class {}, DOShardedTagCache: class {}, BucketCachePurge: class {} }
        : fixtures.get(id.slice(id.lastIndexOf('/') + 1));
      assert.ok(exports, `Unplanned fixture import ${id}`);
      value = new vm.SyntheticModule(
        Object.keys(exports),
        function () {
          for (const [name, item] of Object.entries(exports)) this.setExport(name, item);
        },
        { context, identifier: id }
      );
    }
    modules.set(id, value);
    return value;
  }
  function link(specifier, origin) {
    return module(resolve(dirname(origin.identifier), specifier));
  }
  const entry = module(resolve(web, 'worker.mjs'));
  await entry.link(link);
  await entry.evaluate();
  assert.equal(context.nextModules, 0);
  const response = await entry.namespace.default.fetch(
    request,
    {},
    {
      waitUntil: (promise) => pending.push(promise),
    }
  );
  const body = await response.text();
  await Promise.all(pending);
  return {
    body,
    status: response.status,
    edgeCache: response.headers.get('x-edge-cache'),
    cacheControl: response.headers.get('cache-control'),
    nextModules: context.nextModules,
    backendCalls: context.backendCalls,
    cacheLookups: context.cacheLookups,
    cachePuts: context.cachePuts,
    observerCalls: context.observerCalls,
  };
}

if (process.argv.includes('--module-fixture')) {
  console.log(JSON.stringify(await moduleGraph(JSON.parse(process.argv.at(-1)))));
} else {
  const scenarios = [
    ['serves a cold-isolate cache hit before Next initializes', {}, 0, 1, cachedBody],
    ['restores private browser revalidation on a cached Brief', { path: '/' }, 0, 1, cachedBody],
    [
      'qualifies cached sitemap bytes before returning them',
      { path: '/sitemap.xml', sitemap: true },
      0,
      1,
      'Qualified sitemap',
    ],
    [
      'passes a miss to Next without looking up the same cache entry twice',
      { miss: true },
      1,
      1,
      renderedBody,
    ],
    ['isolates pagination', { path: '/data/news?p=1', seed: '/data/news?p=0' }, 1, 1, renderedBody],
    ['isolates builds', { seedBuild: 'old-build' }, 1, 1, renderedBody],
    [
      'canonicalizes tracking tags',
      { path: '/data/news?utm_source=fixture', seed: '/data/news' },
      0,
      1,
      cachedBody,
    ],
    [
      'keeps supported Flight variants distinct',
      { path: '/data/news?_rsc=fixture', headers: { RSC: '1' }, rsc: true },
      0,
      1,
      cachedBody,
    ],
    [
      'does not cross Flight variant keys',
      {
        path: '/data/news?_rsc=next',
        seed: '/data/news?_rsc=previous',
        headers: { RSC: '1' },
        rsc: true,
      },
      1,
      1,
      renderedBody,
    ],
    [
      'does not cache unsupported root Flight',
      { path: '/?_rsc=fixture', headers: { RSC: '1' } },
      1,
      0,
      renderedBody,
    ],
    [
      'does not cache unknown query parameters',
      { path: '/data/news?unknown=fixture' },
      1,
      0,
      renderedBody,
    ],
    [
      'preserves authorization bypass',
      { headers: { Authorization: 'Bearer fixture' } },
      1,
      0,
      renderedBody,
    ],
    [
      'preserves Access assertion bypass',
      { headers: { 'cf-access-jwt-assertion': 'fixture' } },
      1,
      0,
      renderedBody,
    ],
    [
      'preserves operator-session bypass',
      { headers: { Cookie: 'CF_Authorization=fixture' } },
      1,
      0,
      renderedBody,
    ],
    [
      'preserves verified-history bypass',
      { headers: { Cookie: 'high-signal-history=fixture' } },
      1,
      0,
      renderedBody,
    ],
    [
      'denies private assets before any shared-cache lookup',
      { path: '/_private/fixture' },
      0,
      0,
      'Not found',
    ],
    [
      'prefers a qualified reader artifact over the legacy document cache',
      { artifact: true },
      0,
      0,
      'Published artifact',
    ],
  ];
  for (const [name, scenario, nextModules, cacheLookups, body] of scenarios) {
    test(name, () => {
      const child = spawnSync(
        process.execPath,
        ['--experimental-vm-modules', filename, '--module-fixture', JSON.stringify(scenario)],
        { encoding: 'utf8' }
      );
      assert.equal(child.status, 0, child.stderr || child.stdout);
      const result = JSON.parse(child.stdout);
      assert.equal(result.body, body);
      assert.equal(result.status, scenario.path === '/_private/fixture' ? 404 : 200);
      assert.equal(result.nextModules, nextModules);
      assert.equal(result.backendCalls, nextModules);
      assert.equal(result.cacheLookups, cacheLookups);
      assert.equal(result.cachePuts, body === renderedBody && cacheLookups ? 1 : 0);
      assert.equal(result.observerCalls, 1);
      if (body === cachedBody || scenario.sitemap) {
        assert.equal(result.edgeCache, scenario.rsc ? 'RSC-HIT' : 'HIT');
        assert.equal(
          result.cacheControl,
          scenario.path === '/'
            ? 'private, no-cache'
            : scenario.sitemap
              ? 'public, max-age=300, s-maxage=3600'
              : scenario.rsc
                ? 'public, max-age=0, s-maxage=3600'
                : 'public, max-age=60, s-maxage=300'
        );
      }
    });
  }
}
