import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  tryGetPrecomputedSnapshot: vi.fn(),
  buildStocks: vi.fn(
    async (_database?: unknown, _countries?: string[], _publicationDay?: string) => []
  ),
  buildIdeas: vi.fn(async (): Promise<BriefSnapshot['ideas']> => []),
  buildTrends: vi.fn(async () => []),
  buildDiggAttention: vi.fn(async () => ({
    attentionLeaders: [],
    emergingBeforeMainstream: [],
    attentionEvidenceGaps: [],
  })),
  buildNews: vi.fn(async (..._args: unknown[]): Promise<NonNullable<BriefSnapshot['news']>> => []),
  buildPerception: vi.fn(async () => []),
  buildImprovements: vi.fn(async () => []),
  buildWatching: vi.fn(async () => []),
  buildIntentBriefItems: vi.fn(async () => []),
  insertMissing: vi.fn(async (_row: { region: string }) => undefined),
  insertBriefSnapshot: vi.fn(async (_options: { set: { briefJson: string } }) => undefined),
}));

vi.mock('../db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db')>();
  return {
    ...actual,
    db: () => ({
      mocked: true,
      insert: () => ({
        values: (row: { region: string }) => ({
          onConflictDoUpdate: mocks.insertBriefSnapshot,
          onConflictDoNothing: () => mocks.insertMissing(row),
        }),
      }),
    }),
  };
});

vi.mock('../routes/brief/query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../routes/brief/query')>();
  return {
    ...actual,
    tryGetPrecomputedSnapshot: mocks.tryGetPrecomputedSnapshot,
    buildStocks: mocks.buildStocks,
    buildIdeas: mocks.buildIdeas,
    buildTrends: mocks.buildTrends,
    buildDiggAttention: mocks.buildDiggAttention,
    buildNews: mocks.buildNews,
    buildPerception: mocks.buildPerception,
    buildImprovements: mocks.buildImprovements,
    buildWatching: mocks.buildWatching,
    buildIntentBriefItems: mocks.buildIntentBriefItems,
  };
});

import {
  DAILY_BRIEF_CACHE_TTL_SECONDS,
  briefRoute,
  dailyBriefCacheKey,
  parseDailyBriefRequest,
  safeCategory,
} from '../routes/brief';
import {
  dailySignalEdition,
  ensureBriefSnapshotForValidation,
  precomputeBriefSnapshots,
  precomputeUnpublishedBrief,
} from '../routes/brief/route';
import { buildReaderEdition, istDay, type BriefSnapshot } from '@high-signal/shared';
import { createHistoryGrant } from '../lib/history-access';
import { app as apiApp } from '../app';
import * as signalQuality from '../lib/signal-quality';

const env = { DB: {} as D1Database, ENVIRONMENT: 'test' };

describe('parseDailyBriefRequest', () => {
  const app = new Hono<{ Bindings: { DB: D1Database } }>();
  app.get('/', (c) => c.json(parseDailyBriefRequest(c)));

  it('defaults to the global public edition', async () => {
    const response = await app.request('http://test/');
    await expect(response.json()).resolves.toEqual({
      region: 'global',
      archiveDate: null,
    });
  });

  it('keeps a valid archive date and unknown regions fall back to global', async () => {
    const response = await app.request(
      'http://test/?region=not-a-region&date=2026-01-02&product=ignored'
    );
    await expect(response.json()).resolves.toEqual({
      region: 'global',
      archiveDate: '2026-01-02',
    });
  });

  // There is no per-user brief variant any more, so `owner` must not survive
  // into the request shape — if it did it would fragment the edge cache.
  it('ignores a legacy owner parameter', async () => {
    const response = await app.request('http://test/?owner=user-1');
    await expect(response.json()).resolves.toEqual({
      region: 'global',
      archiveDate: null,
    });
  });
});

describe('GET /daily', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue(null);
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue(null);
    mocks.buildStocks.mockResolvedValue([]);
    mocks.buildIdeas.mockResolvedValue([]);
    mocks.buildTrends.mockResolvedValue([]);
    mocks.buildDiggAttention.mockResolvedValue({
      attentionLeaders: [],
      emergingBeforeMainstream: [],
      attentionEvidenceGaps: [],
    });
    mocks.buildNews.mockResolvedValue([]);
  });

  it('requires verification before reading an older archive date', async () => {
    const response = await apiApp.fetch(
      new Request('http://test/brief/daily?date=2020-01-01&timing=1'),
      env
    );
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('server-timing')).toMatch(/^route;dur=\d+\.\d+$/);
    await expect(response.json()).resolves.toEqual({
      error: 'history_verification_required',
    });
    expect(mocks.buildStocks).not.toHaveBeenCalled();
  });

  it('returns 404 after a verified older date has no snapshot', async () => {
    const secret = 'test-history-secret';
    const { grant } = await createHistoryGrant(secret);
    const response = await apiApp.fetch(
      new Request('http://test/brief/daily?date=2020-01-01&timing=1', {
        headers: { Authorization: `Bearer ${grant}` },
      }),
      { ...env, TURNSTILE_SECRET: secret }
    );
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('server-timing')).toMatch(
      /^snapshot;dur=\d+\.\d+, route;dur=\d+\.\d+$/
    );
    await expect(response.json()).resolves.toEqual({
      error: 'no_brief_for_date',
      date: '2020-01-01',
      region: 'global',
    });
  });

  it('marks diagnostic error-handler responses private and times the route', async () => {
    mocks.buildDiggAttention.mockRejectedValue(new Error('synthetic route failure'));
    const response = await apiApp.fetch(new Request('http://test/brief/daily?timing=1'), env);

    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('server-timing')).toMatch(/route;dur=\d+\.\d+$/);
    await expect(response.json()).resolves.toEqual({ error: 'Internal Server Error' });
  });

  it('composes live public sections when the cache misses', async () => {
    mocks.buildNews.mockImplementation(async (...args: unknown[]) => {
      const diagnosticTimings = args[4];
      if (Array.isArray(diagnosticTimings)) {
        diagnosticTimings.push(
          { name: 'news-window', durationMs: 12 },
          { name: 'news-query', durationMs: 34 },
          { name: 'news-compose', durationMs: 5 }
        );
      }
      return [];
    });
    const stock = {
      ticker: 'NVDA',
      publishedAt: new Date().toISOString(),
      whatChanged: 'The company announced a capacity expansion.',
      whyItMatters: 'The expansion increases available production capacity.',
      uncertainty: 'The completion date remains subject to permitting.',
      evidenceUrls: [
        { url: 'https://primary.example/a' },
        { url: 'https://independent.example/a' },
      ],
      provenance: { primaryCount: 1, corroborationCount: 1, contradictionCount: 0 },
    };
    mocks.buildStocks.mockResolvedValue([stock] as never);
    mocks.buildIdeas.mockRejectedValue(new Error('ideas down'));
    mocks.buildTrends.mockResolvedValue([]);
    mocks.buildDiggAttention.mockResolvedValue({
      attentionLeaders: [{ shortId: 'digg-1' }],
      emergingBeforeMainstream: [{ shortId: 'digg-2' }],
      attentionEvidenceGaps: [{ id: 'digg-3' }],
    } as never);

    const response = await apiApp.fetch(
      new Request('http://test/brief/daily?region=north-america&verification=ignored'),
      env
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('server-timing')).toBeNull();
    expect(response.headers.get('cache-control')).not.toBe('private, no-store');
    expect(mocks.buildNews.mock.calls.at(-1)).toHaveLength(5);
    expect(mocks.buildNews.mock.calls.at(-1)?.[4]).toEqual(expect.any(Array));
    const diagnosticResponse = await apiApp.fetch(
      new Request('http://test/brief/daily?region=north-america&timing=1'),
      env
    );
    const timing = diagnosticResponse.headers.get('server-timing') ?? '';
    expect(diagnosticResponse.headers.get('cache-control')).toBe('private, no-store');
    expect(timing).toMatch(/snapshot;dur=\d+\.\d+/);
    expect(timing).toMatch(/stocks;dur=\d+\.\d+/);
    expect(timing).toMatch(/news;dur=\d+\.\d+/);
    expect(timing).toMatch(/news-window;dur=\d+\.\d+/);
    expect(timing).toMatch(/news-query;dur=\d+\.\d+/);
    expect(timing).toMatch(/news-compose;dur=\d+\.\d+/);
    expect(timing).toMatch(/route;dur=\d+\.\d+$/);
    expect(timing).not.toMatch(/north-america|daily|region|date/i);
    expect(mocks.buildNews.mock.calls.at(-1)).toHaveLength(5);
    const body = (await response.json()) as {
      generatedAt: string;
      region: string;
      stocks: unknown[];
      ideas: unknown[];
      attentionLeaders: unknown[];
      emergingBeforeMainstream: unknown[];
      attentionEvidenceGaps: unknown[];
      categoryStates: Record<string, { status: string; reason: string | null }>;
    };
    const diagnosticBody = (await diagnosticResponse.json()) as typeof body;
    expect({ ...diagnosticBody, generatedAt: body.generatedAt }).toEqual(body);
    expect(body.region).toBe('north-america');
    expect(body.stocks).toEqual([stock]);
    expect(body.ideas).toEqual([]);
    expect(body.attentionLeaders).toEqual([{ shortId: 'digg-1' }]);
    expect(body.emergingBeforeMainstream).toEqual([{ shortId: 'digg-2' }]);
    expect(body.attentionEvidenceGaps).toEqual([{ id: 'digg-3' }]);
    expect(body.categoryStates['stocks']).toMatchObject({ status: 'ready' });
    expect(body.categoryStates['ideas']).toMatchObject({
      status: 'unavailable',
      reason: 'builder_failed',
    });
    expect(body.categoryStates['trends']).toMatchObject({
      status: 'empty',
      reason: 'no_qualifying_items',
    });
    expect(mocks.buildStocks).toHaveBeenCalled();
  });

  it('withholds unsupported ideas from fresh composition, not only cached snapshots', async () => {
    mocks.buildIdeas.mockResolvedValue([
      {
        title: 'Seeded hypothesis',
        description: 'A seeded claim about customer demand.',
        whyNow: 'Five product pages were collected.',
        source: 'opportunity',
        region: 'global',
        subreddit: null,
        surfacedAt: new Date().toISOString(),
        evidenceUrls: [{ url: 'https://marketplace.example/product' }],
      },
    ]);
    const response = await briefRoute.request('http://test/daily', {}, env);
    const body = (await response.json()) as BriefSnapshot;
    expect(body.ideas).toEqual([]);
    expect(body.categoryStates?.ideas).toMatchObject({
      status: 'empty',
      reason: 'items_withheld_by_publish_gate',
    });
    expect(body.publishStatus).toBe('pending');
  });

  it('marks a live-composed brief as pending with nextExpectedPublishAt', async () => {
    const stock = {
      ticker: 'NVDA',
      publishedAt: new Date().toISOString(),
      whatChanged: 'The company announced a capacity expansion.',
      whyItMatters: 'The expansion increases available production capacity.',
      uncertainty: 'The completion date remains subject to permitting.',
      evidenceUrls: [
        { url: 'https://primary.example/a' },
        { url: 'https://independent.example/a' },
      ],
      provenance: { primaryCount: 1, corroborationCount: 1, contradictionCount: 0 },
    };
    mocks.buildStocks.mockResolvedValue([stock] as never);

    const response = await briefRoute.request('http://test/daily', {}, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      publishStatus: string;
      nextExpectedPublishAt: string;
    };
    expect(body.publishStatus).toBe('pending');
    expect(body.nextExpectedPublishAt).toBeTruthy();
    // Should be an ISO timestamp at 03:30 UTC
    expect(body.nextExpectedPublishAt).toMatch(/^20\d{2}-\d{2}-\d{2}T03:30:00/);
  });

  it('reads signals published after yesterday snapshot was computed', async () => {
    const day = istDay(new Date(), -1);
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: `${day}T03:30:00Z`,
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
    });
    mocks.buildStocks.mockResolvedValue([
      {
        entityName: 'Test Corp',
        signalSlug: 'late-publication',
        publishedAt: `${day}T04:00:00Z`,
        whatChanged: 'Test Corp announced a new product launch today.',
        whyItMatters: 'This expands their market reach significantly.',
        uncertainty: 'No material uncertainty was identified.',
        provenance: { primaryCount: 2, corroborationCount: 1, contradictionCount: 0 },
        evidenceUrls: [{ url: 'https://example.com/1' }, { url: 'https://example.org/2' }],
      },
    ] as never);
    const response = await briefRoute.request(`http://test/daily?date=${day}`, {}, env);
    const body = (await response.json()) as BriefSnapshot;
    expect(body.stocks.map((item) => item.signalSlug)).toEqual(['late-publication']);
    expect(mocks.buildStocks).toHaveBeenCalledWith(expect.anything(), [], day);
  });

  it.each(['today', 'yesterday'] as const)(
    'starts independent %s reads before evidence refresh settles and still gates the result',
    async (selectedDay) => {
      const day = istDay(new Date(), selectedDay === 'yesterday' ? -1 : 0);
      const news = {
        id: 'fresh-news',
        title: 'Issuer announces a capacity expansion',
        summary: 'The retained report records the expansion and its announced timetable.',
        event_at: `${day}T02:00:00.000Z`,
        what_changed: '',
        source_references: [{ url: 'https://news.example/expansion', source: 'news' }],
        evidence_status: 'reported' as const,
      };
      const snapshot: BriefSnapshot = {
        generatedAt: `${day}T03:30:00.000Z`,
        editionDate: day,
        timeZone: 'Asia/Kolkata',
        region: 'global',
        stocks: [],
        ideas: [],
        trends: [],
        news: [{ ...news, id: 'cached-news' }],
      };
      mocks.tryGetPrecomputedSnapshot.mockResolvedValue(snapshot);
      mocks.buildNews.mockResolvedValue([news]);
      let releaseEvidence!: (value: BriefSnapshot) => void;
      const evidence = new Promise<BriefSnapshot>((resolve) => {
        releaseEvidence = resolve;
      });
      const refresh = vi
        .spyOn(signalQuality, 'refreshBriefSnapshotEvidence')
        .mockReturnValueOnce(evidence);
      const responsePromise = briefRoute.request(
        `http://test/daily${selectedDay === 'yesterday' ? `?date=${day}` : ''}`,
        {},
        env
      );
      let response: Response;
      try {
        await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
        expect(mocks.buildStocks).toHaveBeenCalledWith(expect.anything(), [], day);
        expect(mocks.buildNews).toHaveBeenCalledWith(
          expect.anything(),
          'global',
          day,
          undefined,
          expect.any(Array)
        );
      } finally {
        releaseEvidence({
          ...snapshot,
          trends: [
            {
              title: 'Unsupported cached trend',
              description: 'A cached claim without independently retained support.',
              whyNow: 'The cached source contains no qualifying evidence.',
              evidenceUrls: [],
            },
          ] as never,
        });
        response = await responsePromise;
        refresh.mockRestore();
      }
      expect(response.status).toBe(200);
      const body = (await response.json()) as BriefSnapshot;
      expect(body.news).toEqual([news]);
      expect(body.trends).toEqual([]);
      expect(body.categoryStates?.trends.reason).toBe('items_withheld_by_publish_gate');
      expect(body.publishStatus).toBe('published');
    }
  );

  it('does not reuse cached signals when the public ledger read fails', async () => {
    const day = istDay(new Date(), -1);
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: `${day}T03:30:00Z`,
      region: 'global',
      stocks: [{ signalSlug: 'stale', publishedAt: `${day}T03:00:00Z` }],
      ideas: [],
      trends: [],
    });
    mocks.buildStocks.mockRejectedValue(new Error('ledger unavailable'));
    const response = await briefRoute.request(`http://test/daily?date=${day}`, {}, env);
    const body = (await response.json()) as BriefSnapshot;
    expect(body.stocks).toEqual([]);
    expect(body.categoryStates?.stocks.status).toBe('unavailable');
  });

  it('does not publish a public snapshot when its evidence refresh fails', async () => {
    const day = istDay(new Date(), -1);
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: `${day}T03:30:00Z`,
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
    });
    const refresh = vi
      .spyOn(signalQuality, 'refreshBriefSnapshotEvidence')
      .mockRejectedValueOnce(new Error('retained evidence unavailable'));
    try {
      const response = await apiApp.fetch(
        new Request(`http://test/brief/daily?date=${day}&timing=1`, {
          headers: { 'Cache-Control': 'no-cache' },
        }),
        env
      );
      expect(response.status).toBe(500);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      await expect(response.json()).resolves.toEqual({ error: 'Internal Server Error' });
    } finally {
      refresh.mockRestore();
    }
  });

  it('does not call a cached edition published after its only section becomes empty', async () => {
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: '2026-09-06T03:31:00.000Z',
      region: 'global',
      stocks: [
        {
          entityName: 'Test Corp',
          whatChanged: 'Test Corp announced a new product launch today.',
          whyItMatters: 'This expands their market reach significantly.',
          uncertainty: 'No material uncertainty was identified.',
          provenance: { primaryCount: 2, corroborationCount: 1, contradictionCount: 0 },
          evidenceUrls: [
            { url: 'https://example.com/1', label: 'Source 1' },
            { url: 'https://example.com/2', label: 'Source 2' },
          ],
        },
      ],
      ideas: [],
      trends: [],
      categoryStates: {
        stocks: { status: 'ready', source: 'precomputed', reason: null },
        ideas: { status: 'empty', source: 'precomputed', reason: 'no_qualifying_items' },
        trends: { status: 'empty', source: 'precomputed', reason: 'no_qualifying_items' },
      },
    });

    const response = await briefRoute.request('http://test/daily', {}, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      publishStatus: string;
      nextExpectedPublishAt?: string;
    };
    expect(body.publishStatus).toBe('pending');
    expect(body.nextExpectedPublishAt).toBeUndefined();
  });

  it('returns ready news when market signals are empty or pending', async () => {
    const news = [
      {
        id: 'news-1',
        title: 'Issuer announces a capacity expansion',
        summary: 'The issuer announced a capacity expansion in a retained filing excerpt.',
        event_at: '2026-09-12T08:00:00.000Z',
        what_changed: '',
        source_references: [{ url: 'https://sec.gov/archives/example', source: 'edgar' }],
        evidence_status: 'official' as const,
      },
    ];
    mocks.buildNews.mockResolvedValue(news);
    const response = await briefRoute.request('http://test/daily', {}, env);
    const body = (await response.json()) as BriefSnapshot & { publishStatus: string };
    expect(body.stocks).toEqual([]);
    expect(body.news).toEqual(news);
    expect(body.publishStatus).toBe('pending');
    expect(mocks.buildNews).toHaveBeenCalled();
  });

  it('refreshes news for a cached public edition even when its morning snapshot was empty', async () => {
    const day = istDay(new Date(), -1);
    const news = [
      {
        id: 'news-late',
        title: 'Issuer reports an afternoon capacity expansion',
        summary: 'The retained report records the expansion and its announced timetable.',
        event_at: `${day}T12:00:00.000Z`,
        what_changed: '',
        source_references: [{ url: 'https://news.example/afternoon', source: 'news' }],
        evidence_status: 'reported' as const,
      },
    ];
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: `${day}T03:30:00.000Z`,
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
      news: [],
    });
    mocks.buildNews.mockResolvedValue(news);

    const response = await briefRoute.request(`http://test/daily?date=${day}`, {}, env);
    const body = (await response.json()) as BriefSnapshot & { publishStatus: string };
    expect(body.news).toEqual(news);
    expect(body.publishStatus).toBe('published');
    expect(mocks.buildNews).toHaveBeenCalledWith(
      expect.anything(),
      'global',
      day,
      undefined,
      expect.any(Array)
    );

    const diagnosticResponse = await briefRoute.request(
      `http://test/daily?date=${day}&timing=1`,
      {},
      env
    );
    expect(diagnosticResponse.headers.get('cache-control')).toBe('private, no-store');
    expect(diagnosticResponse.headers.get('server-timing')).toMatch(/news;dur=\d+\.\d+/);
    expect(await diagnosticResponse.json()).toEqual(body);
    expect(mocks.buildNews.mock.calls.at(-1)).toHaveLength(5);
  });

  it('passes diagnostics through a verified cached history refresh only when requested', async () => {
    const secret = 'test-history-secret';
    const { grant } = await createHistoryGrant(secret);
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: '2020-01-01T03:30:00.000Z',
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
    });
    mocks.buildNews.mockResolvedValue([
      {
        id: 'archive-news',
        title: 'Issuer confirms a historical product launch',
        summary: 'The retained report records the launch and its public timetable.',
        event_at: '2020-01-01T08:00:00.000Z',
        what_changed: '',
        source_references: [{ url: 'https://issuer.example/archive', source: 'ir' }],
        evidence_status: 'official' as const,
      },
    ]);

    const normalResponse = await apiApp.fetch(
      new Request('http://test/brief/daily?date=2020-01-01', {
        headers: { Authorization: `Bearer ${grant}` },
      }),
      { ...env, TURNSTILE_SECRET: secret }
    );
    expect(normalResponse.status).toBe(200);
    expect(normalResponse.headers.get('server-timing')).toBeNull();
    expect(mocks.buildNews.mock.calls.at(-1)).toHaveLength(5);

    const diagnosticResponse = await apiApp.fetch(
      new Request('http://test/brief/daily?date=2020-01-01&timing=1', {
        headers: { Authorization: `Bearer ${grant}` },
      }),
      { ...env, TURNSTILE_SECRET: secret }
    );
    expect(diagnosticResponse.status).toBe(200);
    expect(diagnosticResponse.headers.get('cache-control')).toBe('private, no-store');
    expect(diagnosticResponse.headers.get('server-timing')).toMatch(/news;dur=\d+\.\d+/);
    expect(mocks.buildNews.mock.calls.at(-1)).toHaveLength(5);
  });

  it('refreshes cached stocks and news concurrently', async () => {
    const day = istDay(new Date(), -1);
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: `${day}T03:30:00.000Z`,
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
      news: [],
    });

    let releaseStocks!: () => void;
    let releaseNews!: () => void;
    const stocksGate = new Promise<void>((resolve) => (releaseStocks = resolve));
    const newsGate = new Promise<void>((resolve) => (releaseNews = resolve));
    const started: string[] = [];
    mocks.buildStocks.mockImplementation(async () => {
      started.push('stocks');
      await stocksGate;
      return [];
    });
    mocks.buildNews.mockImplementation(async () => {
      started.push('news');
      await newsGate;
      return [];
    });

    const pendingResponse = briefRoute.request(`http://test/daily?date=${day}`, {}, env);
    try {
      await vi.waitFor(() => expect(started).toEqual(['stocks', 'news']));
    } finally {
      releaseStocks();
      releaseNews();
    }
    const response = await pendingResponse;
    expect(response.status).toBe(200);
  });

  it('preserves cached news when a live refresh fails', async () => {
    const day = istDay(new Date(), -1);
    const cachedNews = [
      {
        id: 'news-cached',
        title: 'Issuer confirms a retained product launch',
        summary: 'The cached report records the launch and the public release timetable.',
        event_at: `${day}T08:00:00.000Z`,
        what_changed: '',
        source_references: [{ url: 'https://issuer.example/launch', source: 'ir' }],
        evidence_status: 'official' as const,
      },
    ];
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: `${day}T03:30:00.000Z`,
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
      news: cachedNews,
    });
    mocks.buildNews.mockRejectedValue(new Error('D1 timeout'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await briefRoute.request(`http://test/daily?date=${day}`, {}, env);
    const body = (await response.json()) as BriefSnapshot;
    expect(body.news).toEqual(cachedNews);
    expect(response.headers.get('server-timing')).toBeNull();
    expect(mocks.buildNews.mock.calls.at(-1)).toHaveLength(5);

    const diagnosticResponse = await briefRoute.request(
      `http://test/daily?date=${day}&timing=1`,
      {},
      env
    );
    expect(diagnosticResponse.status).toBe(200);
    expect(diagnosticResponse.headers.get('cache-control')).toBe('private, no-store');
    expect(diagnosticResponse.headers.get('server-timing')).toMatch(/news;dur=\d+\.\d+/);
    const diagnosticBody = (await diagnosticResponse.json()) as BriefSnapshot;
    expect(diagnosticBody.news).toEqual(cachedNews);
    expect(mocks.buildNews.mock.calls.at(-1)).toHaveLength(5);
    warn.mockRestore();
  });
});

describe('GET /daily shared KV edition cache (#198)', () => {
  const day = istDay();
  const news = [
    {
      id: 'news-today',
      title: 'Issuer reports a capacity expansion',
      summary: 'The retained report records the expansion and its announced timetable.',
      event_at: `${day}T02:00:00.000Z`,
      what_changed: '',
      source_references: [{ url: 'https://news.example/today', source: 'news' }],
      evidence_status: 'reported' as const,
    },
  ];

  function kv() {
    const stored = new Map<string, string>();
    return {
      stored,
      get: vi.fn(async (key: string) => {
        const value = stored.get(key);
        return value === undefined ? null : JSON.parse(value);
      }),
      put: vi.fn(async (key: string, value: string) => {
        stored.set(key, value);
      }),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: `${day}T00:00:00.000Z`,
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
      news,
    });
    mocks.buildStocks.mockResolvedValue([]);
    mocks.buildNews.mockResolvedValue(news);
  });

  it('stores a published current edition and serves the next miss from KV without D1', async () => {
    const cache = kv();
    const kvEnv = { ...env, BRIEF_CACHE: cache as unknown as KVNamespace };
    const first = await briefRoute.request('http://test/daily', {}, kvEnv);
    const body = (await first.json()) as { publishStatus: string };
    expect(body.publishStatus).toBe('published');
    expect(cache.put).toHaveBeenCalledWith(
      dailyBriefCacheKey('global', day),
      JSON.stringify(body),
      { expirationTtl: DAILY_BRIEF_CACHE_TTL_SECONDS }
    );
    expect(DAILY_BRIEF_CACHE_TTL_SECONDS).toBe(300);

    vi.clearAllMocks();
    const second = await briefRoute.request('http://test/daily', {}, kvEnv);
    expect(second.status).toBe(200);
    expect(second.headers.get('server-timing')).toBeNull();
    await expect(second.json()).resolves.toEqual(body);
    expect(mocks.tryGetPrecomputedSnapshot).not.toHaveBeenCalled();
    expect(mocks.buildStocks).not.toHaveBeenCalled();
    expect(mocks.buildNews).not.toHaveBeenCalled();
  });

  it.each(['no-cache', 'no-store', 'max-age=0, NO-CACHE'])(
    'honors explicit freshness directive %s without reading or replacing a shared edition',
    async (directive) => {
      const cache = kv();
      const kvEnv = { ...env, BRIEF_CACHE: cache as unknown as KVNamespace };
      const first = await briefRoute.request('http://test/daily', {}, kvEnv);
      expect(first.status).toBe(200);
      const stale = await first.json();
      const stored = cache.stored.get(dailyBriefCacheKey('global', day));
      const freshNews = [
        { ...news[0]!, id: 'news-fresh', title: 'Issuer revises its expansion timetable' },
      ];
      mocks.buildNews.mockResolvedValue(freshNews);
      vi.clearAllMocks();

      const response = await briefRoute.request(
        'http://test/daily',
        { headers: { 'Cache-Control': directive } },
        kvEnv
      );
      const body = (await response.json()) as BriefSnapshot;
      expect(response.status).toBe(200);
      expect(body.publishStatus).toBe('published');
      expect(body.news).toEqual(freshNews);
      expect(body).not.toEqual(stale);
      expect(mocks.tryGetPrecomputedSnapshot).toHaveBeenCalled();
      expect(cache.get).not.toHaveBeenCalled();
      expect(cache.put).not.toHaveBeenCalled();
      expect(cache.stored.get(dailyBriefCacheKey('global', day))).toBe(stored);
    }
  );

  it('exposes the shared reader edition alongside the complete collection on REST and KV reads', async () => {
    const article = {
      ...news[0]!,
      title: 'Acme launches Alpha Beta cloud model',
      summary: 'Acme announced the Alpha Beta cloud model with an enterprise rollout this week.',
      source_references: [
        { url: 'https://reporter.example/acme-alpha-beta-model', recordId: 'acme' },
      ],
      event_at: new Date(Date.now() - 60_000).toISOString(),
    };
    mocks.buildNews.mockResolvedValue([article]);
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: new Date().toISOString(),
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
      news: [article],
    });
    const cache = kv();
    const kvEnv = { ...env, BRIEF_CACHE: cache as unknown as KVNamespace };
    const first = await briefRoute.request('http://test/daily', {}, kvEnv);
    const body = (await first.json()) as BriefSnapshot;
    expect(body.readerEdition).toEqual(buildReaderEdition(body));
    expect(body.readerEdition?.news).toHaveLength(1);
    expect(body.news).toEqual([article]);
    const cached = await briefRoute.request('http://test/daily', {}, kvEnv);
    expect(((await cached.json()) as BriefSnapshot).readerEdition).toEqual(body.readerEdition);
  });

  it('keeps plain diagnostics SQL-only and reports KV only when observed', async () => {
    const cache = kv();
    cache.stored.set(dailyBriefCacheKey('global', day), JSON.stringify({ unexpected: true }));
    const kvEnv = { ...env, BRIEF_CACHE: cache as unknown as KVNamespace };

    const sqlOnly = await briefRoute.request('http://test/daily?timing=1', {}, kvEnv);
    expect(sqlOnly.headers.get('x-brief-cache')).toBeNull();
    expect(cache.get).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
    expect(mocks.tryGetPrecomputedSnapshot).toHaveBeenCalled();

    const observed = await briefRoute.request(
      'http://test/daily?timing=1&cache=observe',
      {},
      kvEnv
    );
    expect(observed.headers.get('x-brief-cache')).toBe('HIT');
    expect(observed.headers.get('cache-control')).toBe('private, no-store');
    expect(observed.headers.get('server-timing')).toMatch(/^kv_read;dur=\d+\.\d+$/);
    await expect(observed.json()).resolves.toEqual({ unexpected: true });

    const unavailable = await briefRoute.request(
      'http://test/daily?timing=1&cache=observe',
      {},
      env
    );
    expect(unavailable.headers.get('x-brief-cache')).toBe('UNAVAILABLE');
  });

  it.each([0, -1])('shares a published public dated edition at day offset %s', async (offset) => {
    const date = istDay(new Date(), offset);
    const cache = kv();
    const kvEnv = { ...env, BRIEF_CACHE: cache as unknown as KVNamespace };
    const url = `http://test/daily?date=${date}`;
    const first = await briefRoute.request(url, {}, kvEnv);
    const body = await first.json();
    expect(body).toMatchObject({ publishStatus: 'published', editionDate: date });
    expect(cache.put).toHaveBeenCalledWith(
      dailyBriefCacheKey('global', date),
      JSON.stringify(body),
      { expirationTtl: 300 }
    );

    vi.clearAllMocks();
    const second = await briefRoute.request(url, {}, kvEnv);
    await expect(second.json()).resolves.toEqual(body);
    expect(mocks.tryGetPrecomputedSnapshot).not.toHaveBeenCalled();
    expect(mocks.buildNews).not.toHaveBeenCalled();
    expect(mocks.buildStocks).not.toHaveBeenCalled();
    if (offset === 0) {
      const undated = await briefRoute.request('http://test/daily', {}, kvEnv);
      await expect(undated.json()).resolves.toEqual(body);
      expect(mocks.tryGetPrecomputedSnapshot).not.toHaveBeenCalled();
    }
  });

  it('does not read a populated shared key for protected history', async () => {
    const date = istDay(new Date(), -2);
    const cache = kv();
    cache.stored.set(dailyBriefCacheKey('global', date), JSON.stringify({ leaked: true }));
    const response = await briefRoute.request(
      `http://test/daily?date=${date}`,
      {},
      {
        ...env,
        BRIEF_CACHE: cache as unknown as KVNamespace,
      }
    );
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(cache.get).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();

    const secret = 'test-history-secret';
    const { grant } = await createHistoryGrant(secret);
    const verified = await briefRoute.request(
      `http://test/daily?date=${date}`,
      {
        headers: { Authorization: `Bearer ${grant}` },
      },
      { ...env, TURNSTILE_SECRET: secret, BRIEF_CACHE: cache as unknown as KVNamespace }
    );
    expect(verified.status).toBe(200);
    expect(verified.headers.get('cache-control')).toBe('private, no-store');
    expect(cache.get).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('keeps public dated region keys isolated and future dates out of shared storage', async () => {
    const cache = kv();
    const kvEnv = { ...env, BRIEF_CACHE: cache as unknown as KVNamespace };
    cache.stored.set(dailyBriefCacheKey('global', day), JSON.stringify({ edition: 'global' }));
    cache.stored.set(dailyBriefCacheKey('europe', day), JSON.stringify({ edition: 'europe' }));
    const europe = await briefRoute.request(
      `http://test/daily?date=${day}&region=europe`,
      {},
      kvEnv
    );
    await expect(europe.json()).resolves.toEqual({ edition: 'europe' });
    expect(cache.get).toHaveBeenCalledWith(dailyBriefCacheKey('europe', day), 'json');

    vi.clearAllMocks();
    await briefRoute.request(`http://test/daily?date=${istDay(new Date(), 1)}`, {}, kvEnv);
    expect(cache.get).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('never caches protected archive dates or pending editions, and survives KV failures', async () => {
    const cache = kv();
    const kvEnv = { ...env, BRIEF_CACHE: cache as unknown as KVNamespace };
    const protectedDay = istDay(new Date(), -2);
    await briefRoute.request(`http://test/daily?date=${protectedDay}`, {}, kvEnv);
    expect(cache.get).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();

    mocks.tryGetPrecomputedSnapshot.mockResolvedValue(null);
    mocks.buildNews.mockResolvedValue([]);
    const pending = await briefRoute.request('http://test/daily', {}, kvEnv);
    await expect(pending.json()).resolves.toMatchObject({ publishStatus: 'pending' });
    expect(cache.put).not.toHaveBeenCalled();

    const broken = {
      get: vi.fn(async () => {
        throw new Error('kv down');
      }),
      put: vi.fn(async () => {
        throw new Error('kv down');
      }),
    };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: `${day}T00:00:00.000Z`,
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
      news,
    });
    mocks.buildNews.mockResolvedValue(news);
    const fallback = await briefRoute.request(
      'http://test/daily',
      {},
      { ...env, BRIEF_CACHE: broken as unknown as KVNamespace }
    );
    expect(fallback.status).toBe(200);
    await expect(fallback.json()).resolves.toMatchObject({ publishStatus: 'published' });
    expect(broken.put).toHaveBeenCalled();
  });
});

describe('brief precompute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.insertBriefSnapshot.mockResolvedValue(undefined);
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue(null);
    mocks.buildStocks.mockResolvedValue([]);
    mocks.buildIdeas.mockResolvedValue([]);
    mocks.buildTrends.mockResolvedValue([]);
    mocks.buildDiggAttention.mockResolvedValue({
      attentionLeaders: [],
      emergingBeforeMainstream: [],
      attentionEvidenceGaps: [],
    });
    mocks.buildNews.mockResolvedValue([
      {
        id: 'news-1',
        title: 'Regulator publishes a retained daily update',
        summary: 'The retained update describes the decision and its effective timetable.',
        event_at: new Date().toISOString(),
        what_changed: '',
        source_references: [{ url: 'https://regulator.example/update', source: 'gov' }],
        evidence_status: 'official',
      },
    ]);
  });

  it('skips the scheduled rebuild only for a verified static date with all regional candidates', async () => {
    const day = istDay();
    const regions = ['global', 'north-america', 'europe', 'south-asia', 'east-asia'];
    const get = vi.fn(async () => day);
    const all = vi.fn(async () => ({ results: regions.map((region) => ({ region })) }));
    const bind = vi.fn(() => ({ all }));
    const clock = {
      DB: { prepare: vi.fn(() => ({ bind })) } as unknown as D1Database,
      BRIEF_CACHE: { get, delete: vi.fn(async () => {}) } as unknown as KVNamespace,
    };
    expect(await precomputeUnpublishedBrief(clock)).toBeNull();
    expect(bind).toHaveBeenCalledWith(day, ...regions);
    expect(mocks.buildNews).not.toHaveBeenCalled();
    expect(mocks.insertBriefSnapshot).not.toHaveBeenCalled();

    regions.pop();
    await precomputeUnpublishedBrief(clock);
    expect(mocks.insertMissing).toHaveBeenCalledTimes(1);
    expect(mocks.insertMissing).toHaveBeenCalledWith(
      expect.objectContaining({ region: 'east-asia' })
    );
    expect(mocks.insertBriefSnapshot).not.toHaveBeenCalled();
    all.mockRejectedValueOnce(new Error('D1 timed out'));
    await expect(precomputeUnpublishedBrief(clock)).rejects.toThrow('D1 timed out');
    expect(mocks.insertMissing).toHaveBeenCalledTimes(1);
  });

  it('rejects delayed slots and reports a failed regional recovery even if global succeeds', async () => {
    const all = vi.fn(async () => ({ results: [] }));
    const clock = { DB: { prepare: () => ({ bind: () => ({ all }) }) } as unknown as D1Database };
    await expect(
      ensureBriefSnapshotForValidation(clock, new Date('2000-01-01T04:00:00Z'))
    ).rejects.toThrow('expired');
    expect(all).not.toHaveBeenCalled();
    mocks.insertMissing
      .mockImplementationOnce(async () => {})
      .mockRejectedValueOnce(new Error('write failed'));
    await expect(ensureBriefSnapshotForValidation(clock)).rejects.toThrow('incomplete');
    expect(mocks.insertMissing).toHaveBeenCalledTimes(5);
    expect(mocks.insertBriefSnapshot).not.toHaveBeenCalled();
  });

  it('recovers only missing candidates and preserves a complete set', async () => {
    const news = await mocks.buildNews();
    mocks.buildNews.mockClear();
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: new Date().toISOString(),
      region: 'global',
      news,
      stocks: [],
      ideas: [],
      trends: [],
    });
    const regions = ['global', 'north-america', 'europe', 'south-asia', 'east-asia'];
    const all = vi.fn(async () => ({ results: regions.map((region) => ({ region })) }));
    const clock = { DB: { prepare: () => ({ bind: () => ({ all }) }) } as unknown as D1Database };
    await ensureBriefSnapshotForValidation(clock);
    expect(mocks.buildNews).not.toHaveBeenCalled();
    regions.pop();
    await ensureBriefSnapshotForValidation(clock);
    expect(mocks.insertMissing).toHaveBeenCalledTimes(1);
    expect(mocks.insertBriefSnapshot).not.toHaveBeenCalled();
    expect(all).toHaveBeenCalledTimes(2);
    regions.push('east-asia');
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue(null);
    await expect(ensureBriefSnapshotForValidation(clock)).rejects.toThrow('manual refresh');
    expect(mocks.insertBriefSnapshot).not.toHaveBeenCalled();
  });

  it('stores a news-only edition and scopes stock reads to its exact IST day', async () => {
    const result = await precomputeBriefSnapshots(env);
    expect(result.globalPublished).toBe(true);
    expect(mocks.insertBriefSnapshot).toHaveBeenCalledTimes(5);
    expect(mocks.buildStocks).toHaveBeenCalledTimes(5);
    expect(mocks.buildNews.mock.calls.every((call) => call.length === 3)).toBe(true);
    for (const call of mocks.buildStocks.mock.calls) expect(call[2]).toBe(result.date);
  });

  it('reads the newly published edition after an older shared response was cached', async () => {
    const day = istDay();
    const old = {
      generatedAt: new Date(Date.now() - 60_000).toISOString(),
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
      news: (await mocks.buildNews()).map((item) => ({
        ...item,
        title: 'Previously cached headline',
      })),
      publishStatus: 'published',
    };
    const stored = new Map([[dailyBriefCacheKey('global', day), JSON.stringify(old)]]);
    const cache = {
      get: vi.fn(async (key: string) => JSON.parse(stored.get(key) ?? 'null')),
      put: vi.fn(async (key: string, value: string) => {
        stored.set(key, value);
      }),
      delete: vi.fn(async (key: string) => {
        stored.delete(key);
      }),
    };
    const snapshots = new Map<string, BriefSnapshot>();
    mocks.insertBriefSnapshot.mockImplementation(async ({ set }) => {
      const snapshot = JSON.parse(set.briefJson) as BriefSnapshot;
      snapshots.set(snapshot.region, snapshot);
    });
    mocks.tryGetPrecomputedSnapshot.mockImplementation(
      async (_db, _day, region) => snapshots.get(region) ?? null
    );
    const kvEnv = { ...env, BRIEF_CACHE: cache as unknown as KVNamespace };
    const before = await briefRoute.request('http://test/daily', {}, kvEnv);
    expect(((await before.json()) as BriefSnapshot).generatedAt).toBe(old.generatedAt);
    const result = await precomputeBriefSnapshots(kvEnv);
    expect(result.globalPublished).toBe(true);
    const after = await briefRoute.request('http://test/daily', {}, kvEnv);
    const body = (await after.json()) as BriefSnapshot;
    expect(body.generatedAt).toBe(snapshots.get('global')?.generatedAt);
    expect(body.news?.[0]?.title).toBe('Regulator publishes a retained daily update');
    mocks.insertBriefSnapshot.mockResolvedValue(undefined);
  });

  it('preserves the previous cached edition when publication is rejected or persistence fails', async () => {
    const cache = { delete: vi.fn(async () => undefined) };
    const kvEnv = { ...env, BRIEF_CACHE: cache as unknown as KVNamespace };
    mocks.buildIdeas.mockRejectedValue(new Error('D1 read failed'));
    expect((await precomputeBriefSnapshots(kvEnv)).globalPublished).toBe(false);
    expect(cache.delete).not.toHaveBeenCalled();
    mocks.buildIdeas.mockResolvedValue([]);
    mocks.insertBriefSnapshot.mockRejectedValue(new Error('D1 write failed'));
    expect((await precomputeBriefSnapshots(kvEnv)).globalPublished).toBe(false);
    expect(cache.delete).not.toHaveBeenCalled();
  });

  it('reports cache invalidation failure without pretending the persisted edition was rolled back', async () => {
    const cache = {
      delete: vi.fn(async () => {
        throw new Error('KV unavailable');
      }),
    };
    const result = await precomputeBriefSnapshots({
      ...env,
      BRIEF_CACHE: cache as unknown as KVNamespace,
    });
    expect(result.globalPublished).toBe(true);
    expect(result.regions).toHaveLength(5);
    expect(
      result.regions.every(
        (region) => region.status === 'published' && region.cacheInvalidation === 'failed'
      )
    ).toBe(true);
  });

  it('publishes valid news while preserving an optional research outage', async () => {
    const outage = Object.assign(new Error('community_research_unavailable'), {
      code: 'community_research_unavailable',
    });
    mocks.buildIdeas.mockRejectedValue(outage);
    mocks.buildTrends.mockRejectedValue(outage);
    const result = await precomputeBriefSnapshots(env);
    expect(result.globalPublished).toBe(true);
    expect(mocks.insertBriefSnapshot).toHaveBeenCalledTimes(5);
    const snapshot = JSON.parse(mocks.insertBriefSnapshot.mock.calls[0][0].set.briefJson);
    expect(snapshot.categoryStates.ideas).toMatchObject({
      status: 'unavailable',
      reason: 'community_research_unavailable',
    });
    expect(snapshot.categoryStates.trends.status).toBe('unavailable');
  });

  it('still rejects news publication when a category datastore fails', async () => {
    mocks.buildIdeas.mockRejectedValue(new Error('D1 read failed'));
    const result = await precomputeBriefSnapshots(env);
    expect(result.globalPublished).toBe(false);
    expect(mocks.insertBriefSnapshot).not.toHaveBeenCalled();
  });

  it('reuses a sanitized current edition when an incremental news rebuild is empty', async () => {
    mocks.buildNews.mockResolvedValue([]);
    mocks.tryGetPrecomputedSnapshot.mockResolvedValue({
      generatedAt: new Date().toISOString(),
      region: 'global',
      stocks: [],
      ideas: [],
      trends: [],
      news: [
        {
          id: 'good-news',
          title: 'OpenAI launches a verified enterprise API',
          summary:
            'OpenAI launched a verified enterprise API with a documented release date and customer scope.',
          event_at: new Date().toISOString(),
          what_changed: '',
          source_references: [{ url: 'https://openai.example/api', source: 'news' }],
          evidence_status: 'reported',
        },
        {
          id: 'stock-pick',
          title: 'Top stocks to buy under ₹200',
          summary: 'This cached article recommends shares, price targets, and stop-loss levels.',
          event_at: new Date().toISOString(),
          what_changed: '',
          source_references: [{ url: 'https://example.com/stock-picks', source: 'news' }],
          evidence_status: 'reported',
        },
      ],
    });

    const result = await precomputeBriefSnapshots(env);
    expect(result.globalPublished).toBe(true);
    expect(result.regions[0]?.counts?.news).toBe(1);
  });
});

describe('safeCategory', () => {
  it('marks a thrown builder unavailable instead of substituting demo items', async () => {
    const result = await safeCategory(async () => {
      throw new Error('d1 timeout');
    }, 'stocks');
    expect(result).toEqual({
      items: [],
      state: { status: 'unavailable', source: 'live', reason: 'builder_failed' },
    });
  });
});

describe('daily signal edition', () => {
  const snapshot = {
    generatedAt: '2026-09-07T06:30:00Z',
    region: 'global',
    stocks: [
      { signalSlug: 'old', publishedAt: '2026-09-06T18:29:59Z' },
      { signalSlug: 'start', publishedAt: '2026-09-06T18:30:00Z' },
      { signalSlug: 'end', publishedAt: '2026-09-07T18:29:59Z' },
      { signalSlug: 'tomorrow', publishedAt: '2026-09-07T18:30:00Z' },
      { signalSlug: 'undated' },
    ],
    ideas: [],
    trends: [],
    categoryStates: {
      stocks: { status: 'ready', source: 'live' },
      ideas: { status: 'empty', source: 'live' },
      trends: { status: 'empty', source: 'live' },
    },
  } as unknown as BriefSnapshot;

  it('uses IST publication boundaries and never refreshes old or undated claims', () => {
    const result = dailySignalEdition(snapshot, '2026-09-07');
    expect(result.stocks.map((item) => item.signalSlug)).toEqual(['start', 'end']);
    expect(result.editionDate).toBe('2026-09-07');
    expect(result.timeZone).toBe('Asia/Kolkata');
    expect(snapshot.stocks).toHaveLength(5);
  });

  it('reports no qualifying items when a rolling snapshot only has older signals', () => {
    const result = dailySignalEdition(snapshot, '2026-09-09');
    expect(result.stocks).toEqual([]);
    expect(result.categoryStates?.stocks.status).toBe('empty');
  });

  it('preserves unavailable rather than presenting it as a quiet day', () => {
    const result = dailySignalEdition(
      {
        ...snapshot,
        categoryStates: {
          ...snapshot.categoryStates!,
          stocks: { status: 'unavailable', reason: 'd1_timeout' },
        },
      },
      '2026-09-09'
    );
    expect(result.categoryStates?.stocks).toEqual({ status: 'unavailable', reason: 'd1_timeout' });
  });
});
