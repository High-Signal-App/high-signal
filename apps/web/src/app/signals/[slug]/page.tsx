import { withAgentMetadata } from '@/lib/agent-page-metadata';
import type { Metadata, Route } from 'next';
import { notFound } from 'next/navigation';
import { ApiError, api } from '@/lib/api';
import { isBackfillSignal, signalPresentation } from '@/lib/signal-format';
import { pricedInContext, pricedInTone } from '@/lib/price-context';
import { DirectionPill } from '@/components/atoms/DirectionPill';
import { ConfidenceBadge } from '@/components/atoms/ConfidenceBadge';
import { MarkdownView } from '@/components/system/MarkdownView';
import { SignalArticleJsonLd } from '@/components/seo/structured-data';
import { SignalArticle } from './SignalArticle';
import { ShareBar } from '@/components/molecules/ShareBar';
import { HistoryGate } from '@/components/history/HistoryGate';
import catalog from '@/lib/source-catalog.json';
import { SITE_URL } from '@/lib/site';
import { evaluateSignal, robotsForVerdict } from '../../../../public-corpus-policy.mjs';
import { verifiedHistoryGrant } from '@/lib/history-access';
import { isProtectedHistoryDay, istDayFromTimestamp } from '@high-signal/shared';

export const dynamic = 'force-dynamic';

function markdownWithoutFirstHeading(markdown: string) {
  return markdown.replace(/^\s*#\s+.+\n+/, '').trim();
}

function confidenceCopy(score: number | undefined, independentSources: number | undefined) {
  const sources =
    typeof independentSources === 'number'
      ? `${independentSources} recorded source class${independentSources === 1 ? '' : 'es'}`
      : 'an unreported number of source classes';
  if (typeof score !== 'number') return `Automated quality score unavailable; ${sources}.`;
  return `Automated quality score ${score}/100 across ${sources}. This is not a probability or a confidence rating. Read the confidence label and original evidence before relying on the claim.`;
}

function hostLabel(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

const CATALOG_SOURCE_IDS = new Set(
  (catalog.sources as Array<{ id: string }>).map((source) => source.id)
);

function sourceFamily(sourceType: string) {
  const raw = sourceType.toLowerCase();
  if (raw.startsWith('china-news:') || raw.startsWith('news:china-news-')) return 'china-news';
  if (raw.startsWith('scmp:') || raw.startsWith('news:scmp-')) return 'scmp';
  if (raw === 'market') return 'markets';
  if (raw === 'package' || raw === 'osv') return 'packages';
  if (raw === 'regulations-gov') return 'regulations';
  const first = raw.split(':', 1)[0] ?? raw;
  if (CATALOG_SOURCE_IDS.has(first)) return first;
  return CATALOG_SOURCE_IDS.has(raw) ? raw : null;
}

function evidenceDay(value: number | string | null | undefined) {
  if (value == null) return null;
  const date =
    typeof value === 'number'
      ? new Date(value > 1_000_000_000_000 ? value : value * 1000)
      : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function evidenceDataHref(sourceType: string, publishedAt: number | string | null | undefined) {
  const source = sourceFamily(sourceType);
  const day = evidenceDay(publishedAt);
  if (!source || !day) return null;
  return `/data/${encodeURIComponent(source)}?date=${day}` as Route;
}

async function pageMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  try {
    const { signal } = await api.signal(slug);
    const verdict = evaluateSignal({ ...signal, isBackfill: isBackfillSignal(signal) });
    const { headline, summary: storyBlurb } = signalPresentation(signal, 160);
    // Digg-like SEO: meta description should read as a story blurb, not an
    // internal score line. Keep direction/confidence for humans in the body.
    const description =
      storyBlurb.length >= 40
        ? storyBlurb
        : `${signal.direction.toUpperCase()} · ${signal.confidence} confidence · ${signal.signalType.replaceAll('_', ' ')}`;
    const ogImage = `/api/og?title=${encodeURIComponent(headline)}`;
    return {
      title: headline,
      description,
      // Self-canonical: the root layout deliberately sets none (a site-wide
      // canonical de-indexes the corpus), so a route without this ships no
      // canonical at all. This is the highest-volume route in the sitemap.
      alternates: { canonical: `${SITE_URL}/signals/${slug}` },
      robots: robotsForVerdict(verdict),
      openGraph: {
        title: headline,
        description,
        type: 'article',
        url: `${SITE_URL}/signals/${slug}`,
        images: [{ url: ogImage, width: 1200, height: 630, alt: headline }],
      },
      twitter: {
        card: 'summary_large_image',
        title: headline,
        description,
        images: [ogImage],
      },
    };
  } catch {
    return { title: 'Signal', alternates: { canonical: `${SITE_URL}/signals/${slug}` } };
  }
}

// Public per agents.md: individual signals are part of the public web channel.
export default async function SignalDetail({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const historyGrant = await verifiedHistoryGrant();
  let data: Awaited<ReturnType<typeof api.signal>>;
  try {
    data = await api.signal(slug, historyGrant);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return (
        <main className="mx-auto max-w-4xl px-6 py-16">
          <a
            href="/signals"
            className="font-mono text-[10px] tracking-[0.2em] text-[var(--color-muted)] hover:text-[var(--color-fg)]"
          >
            ← signals
          </a>
          <HistoryGate title="verify to inspect this signal and its proof" />
        </main>
      );
    }
    return notFound();
  }
  const { signal, evidence, scores } = data;
  if (isBackfillSignal(signal)) return notFound();
  // Public detail surface should only render published signals.
  // Drafts, killed, and corrected rows 404 — they live in /review for
  // operators with admin access.
  if (signal.reviewStatus !== 'published') return notFound();
  const publishedDay = istDayFromTimestamp(signal.publishedAt);
  if (publishedDay && isProtectedHistoryDay(publishedDay) && !historyGrant) {
    return (
      <main className="mx-auto max-w-4xl px-6 py-16">
        <a
          href="/signals"
          className="font-mono text-[10px] tracking-[0.2em] text-[var(--color-muted)] hover:text-[var(--color-fg)]"
        >
          ← signals
        </a>
        <HistoryGate title="verify to inspect this signal and its proof" />
      </main>
    );
  }
  let claims: Awaited<ReturnType<typeof api.claimsBySignal>>['claims'] = [];
  try {
    const c = await api.claimsBySignal(slug, historyGrant);
    claims = c.claims;
  } catch {
    // Claims surface is additive; a fetch failure should not 404 the signal.
  }
  const { headline, summary, sample } = signalPresentation(signal, 720);
  const Interpretation = sample ? 'details' : 'div';
  const verdict = evaluateSignal({ ...signal, isBackfill: isBackfillSignal(signal) });
  const price = pricedInContext(signal.primaryEntityId, signal.direction);
  const bodyMarkdown = markdownWithoutFirstHeading(signal.bodyMd);

  return (
    <SignalArticle
      key={slug}
      eligible={!sample && !!publishedDay && !isProtectedHistoryDay(publishedDay)}
    >
      {verdict.eligible && (
        <SignalArticleJsonLd
          headline={headline}
          slug={signal.slug}
          publishedAt={new Date(signal.publishedAt).toISOString()}
          bodyMd={signal.bodyMd}
          entityName={signal.primaryEntityId}
          evidenceUrls={signal.evidenceUrls}
          direction={signal.direction}
          confidence={signal.confidence}
          predictedWindowDays={signal.predictedWindowDays}
          signalType={signal.signalType}
        />
      )}
      <a
        href="/signals"
        className="font-mono text-[10px] tracking-[0.2em] text-[var(--color-muted)] hover:text-zinc-300"
      >
        ← signals
      </a>
      <header className="mt-3 border-b border-zinc-800 pb-8">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 font-mono text-[10px] tracking-[0.18em] text-[var(--color-muted)]">
            <span>{new Date(signal.publishedAt).toISOString().slice(0, 10)}</span>
            <span className="text-zinc-700">·</span>
            <a
              href={`/entities/${signal.primaryEntityId}`}
              className="text-[var(--color-accent)] hover:underline"
            >
              {signal.primaryEntityId}
            </a>
            <span className="text-zinc-700">·</span>
            <span>{sample ? 'review sample' : signal.signalType.replaceAll('_', ' ')}</span>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {sample ? (
              <span className="text-sm text-amber-300">Trend not established</span>
            ) : (
              <>
                <ConfidenceBadge confidence={signal.confidence} />
                <DirectionPill direction={signal.direction} />
              </>
            )}
          </div>
        </div>
        <h1
          data-content-title
          className="mt-5 max-w-3xl text-3xl font-medium leading-tight tracking-tight"
        >
          {headline}
        </h1>
        {summary && <p className="mt-5 max-w-3xl text-base leading-7 text-zinc-300">{summary}</p>}
        <div className="mt-6 flex items-center gap-5 font-mono text-[10px] tracking-[0.16em] text-[var(--color-muted)]">
          {!sample && (
            <span>
              window <span className="nums text-zinc-300">{signal.predictedWindowDays}d</span>
            </span>
          )}
          <span>
            evidence <span className="nums text-zinc-300">{evidence.length}</span>
          </span>

          {!sample && price.price ? (
            <span>
              price{' '}
              <span className="nums text-zinc-300">
                {price.price.ticker} ${price.price.currentPrice.toFixed(2)}
              </span>
            </span>
          ) : null}
        </div>
        <ShareBar url={`${SITE_URL}/signals/${slug}`} title={headline} className="mt-6" />
      </header>

      {sample && (
        <section className="mt-8 border border-amber-700/50 p-4" aria-labelledby="evidence-limit">
          <h2 id="evidence-limit" className="font-medium text-amber-200">
            what the evidence supports
          </h2>
          <p className="mt-2 text-sm leading-6 text-zinc-300">{sample.limitation}</p>
          <p className="mt-2 text-sm leading-6 text-zinc-400">
            The original generated narrative is retained below for inspection, not presented as an
            established observation.
          </p>
        </section>
      )}
      <details className="mt-8 border border-zinc-800 p-4">
        <summary className="cursor-pointer text-sm text-zinc-400">
          stored assessment and pipeline diagnostics
        </summary>
        <p className="mt-3 text-sm leading-6 text-zinc-300">
          {confidenceCopy(signal.qualityScore, signal.independentSourceCount)}
        </p>
        <p className="mt-2 text-sm text-zinc-400">
          Stored editorial confidence: {signal.confidence}. This band is not a measured probability.
        </p>
        {sample && (
          <p className="mt-2 text-sm text-zinc-400">
            Generated hypothesis: {signal.signalType.replaceAll('_', ' ')} · {signal.direction} ·{' '}
            {signal.predictedWindowDays} days. Review citations do not verify this hypothesis.
          </p>
        )}
      </details>

      {!sample && price.status !== 'unknown' ? (
        <section className="mt-8 border-y border-zinc-800 py-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="font-mono text-[10px] tracking-[0.2em] text-[var(--color-muted)]">
                priced-in check
              </div>
              <p className="mt-2 max-w-3xl text-sm leading-6 text-zinc-400">{price.reason}</p>
            </div>
            <span
              className={`shrink-0 border px-2 py-1 font-mono text-[10px] tracking-[0.16em] ${pricedInTone(price.status)}`}
            >
              {price.label}
            </span>
          </div>
          {!sample && price.price ? (
            <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 font-mono text-[10px] tracking-[0.14em] text-[var(--color-muted)]">
              <span>
                as of <span className="nums text-zinc-300">{price.price.asOf}</span>
              </span>
              <span>
                7d{' '}
                <span className="nums text-zinc-300">
                  {price.price.move7d === null
                    ? 'n/a'
                    : `${price.price.move7d >= 0 ? '+' : ''}${price.price.move7d.toFixed(0)}%`}
                </span>
              </span>
              <span>
                45d{' '}
                <span className="nums text-zinc-300">
                  {price.price.move45d === null
                    ? 'n/a'
                    : `${price.price.move45d >= 0 ? '+' : ''}${price.price.move45d.toFixed(0)}%`}
                </span>
              </span>
              <span>
                90d{' '}
                <span className="nums text-zinc-300">
                  {price.price.move90d === null
                    ? 'n/a'
                    : `${price.price.move90d >= 0 ? '+' : ''}${price.price.move90d.toFixed(0)}%`}
                </span>
              </span>
              <a
                className="text-[var(--color-accent)] hover:underline"
                href={price.price.sourceUrl}
                rel="noreferrer"
                target="_blank"
              >
                yahoo
              </a>
            </div>
          ) : null}
        </section>
      ) : null}

      <Interpretation className={sample ? 'mt-10 border border-zinc-800 p-4' : undefined}>
        {sample && (
          <summary className="cursor-pointer font-medium text-zinc-300">
            original generated interpretation — unverified trend hypothesis
          </summary>
        )}
        {signal.observedEvent ||
        signal.directEntityImpact ||
        signal.supplyChainImpact ||
        signal.businessInference ? (
          <section
            className="mt-10 border-y border-zinc-800 py-6"
            aria-labelledby="signal-reasoning"
          >
            <h2
              id="signal-reasoning"
              className="font-mono text-[10px] tracking-[0.2em] text-[var(--color-muted)]"
            >
              why this became a signal
            </h2>
            <dl className="mt-5 grid gap-6 sm:grid-cols-2">
              {signal.observedEvent ? (
                <div>
                  <dt className="text-sm font-medium text-zinc-100">
                    {sample ? 'Generated event description' : 'Observed event'}
                  </dt>
                  <dd className="mt-2 text-sm leading-6 text-zinc-400">{signal.observedEvent}</dd>
                </div>
              ) : null}
              {signal.directEntityImpact ? (
                <div>
                  <dt className="text-sm font-medium text-zinc-100">
                    {sample ? 'Hypothesized direct impact' : 'Direct impact'}
                  </dt>
                  <dd className="mt-2 text-sm leading-6 text-zinc-400">
                    {signal.directEntityImpact}
                  </dd>
                </div>
              ) : null}
              {signal.supplyChainImpact ? (
                <div>
                  <dt className="text-sm font-medium text-zinc-100">Supply-chain impact</dt>
                  <dd className="mt-2 text-sm leading-6 text-zinc-400">
                    {signal.supplyChainImpact}
                  </dd>
                </div>
              ) : null}
              {signal.businessInference ? (
                <div>
                  <dt className="flex flex-wrap items-center gap-2 text-sm font-medium text-zinc-100">
                    Business inference
                    <span className="font-mono text-[9px] tracking-[0.14em] text-[var(--color-muted)]">
                      {signal.inferenceStrength ?? 'weak'}
                    </span>
                  </dt>
                  <dd className="mt-2 text-sm leading-6 text-zinc-400">
                    {signal.businessInference}
                  </dd>
                  {signal.inferenceEvidenceUrls && signal.inferenceEvidenceUrls.length > 0 ? (
                    <dd className="mt-3 flex flex-wrap gap-3 font-mono text-[10px] tracking-[0.12em] text-[var(--color-muted)]">
                      {signal.inferenceEvidenceUrls.map((url) => (
                        <a
                          key={url}
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="hover:text-[var(--color-accent)]"
                        >
                          inference proof · {hostLabel(url)} ↗
                        </a>
                      ))}
                    </dd>
                  ) : null}
                </div>
              ) : null}
            </dl>
          </section>
        ) : null}

        {bodyMarkdown ? (
          <section id="provenance" className="mt-12 scroll-mt-24 border-t border-zinc-800 pt-6">
            <h2 className="font-mono text-[10px] tracking-[0.2em] text-[var(--color-muted)]">
              signal brief
            </h2>
            <div className="mt-5">
              <MarkdownView markdown={bodyMarkdown} />
            </div>
          </section>
        ) : null}
      </Interpretation>

      {claims.length > 0 && (
        <section className="mt-12 border-t border-zinc-800 pt-6">
          <h2 className="font-mono text-[10px] tracking-[0.2em] text-[var(--color-muted)]">
            {sample ? 'stored claim annotations — not trend verification' : 'claim proofs'}
          </h2>
          <ul className="mt-4 space-y-3">
            {claims
              .filter(
                (claim) => claim.reviewStatus === 'published' || claim.reviewStatus === 'corrected'
              )
              .map((claim) => (
                <li key={claim.id} className="border border-zinc-900 p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 font-mono text-[10px] tracking-[0.18em] text-[var(--color-muted)]">
                    <span>
                      claim · v{claim.version} ·{' '}
                      <span
                        className={
                          claim.reviewStatus === 'published' ? 'text-emerald-400' : 'text-zinc-400'
                        }
                      >
                        {claim.reviewStatus}
                      </span>
                    </span>
                    <span className="text-[var(--color-muted)]">
                      p{claim.rollup.primary} · c{claim.rollup.corroboration}
                      {claim.rollup.contradiction > 0 ? (
                        <span className="text-amber-400"> · X{claim.rollup.contradiction}</span>
                      ) : null}
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-zinc-200">{claim.assertion}</p>
                  {claim.evidence.length > 0 && (
                    <ul className="mt-2 space-y-1 font-mono text-[10px]">
                      {claim.evidence.map((link) => (
                        <li key={link.id} className="flex items-center gap-2">
                          <span
                            className={`border px-1.5 py-0.5 tracking-[0.18em] ${
                              link.role === 'primary'
                                ? 'border-emerald-500/40 text-emerald-300'
                                : link.role === 'corroboration'
                                  ? 'border-cyan-500/40 text-cyan-300'
                                  : link.role === 'contradiction'
                                    ? 'border-amber-500/40 text-amber-300'
                                    : 'border-zinc-800 text-[var(--color-muted)]'
                            }`}
                          >
                            {link.role}
                          </span>
                          <a
                            href={link.evidenceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="flex-1 truncate text-zinc-400 hover:text-zinc-200 hover:underline"
                          >
                            {link.evidenceUrl}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
          </ul>
        </section>
      )}

      <section className="mt-12 border-t border-zinc-800 pt-6">
        <h2 className="font-mono text-[10px] tracking-[0.2em] text-[var(--color-muted)]">
          {sample ? 'original review excerpts and source links' : 'source data used as proof'}
        </h2>
        <ul className="mt-4 space-y-3">
          {evidence.map((e) => {
            const dataHref = evidenceDataHref(e.sourceType, e.publishedAt);
            const day = evidenceDay(e.publishedAt);
            return (
              <li key={e.id} className="border border-zinc-900 p-3">
                <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] tracking-[0.18em] text-[var(--color-muted)]">
                  <span>{e.sourceType}</span>
                  {day ? (
                    <>
                      <span className="text-zinc-700">·</span>
                      <span>{day}</span>
                    </>
                  ) : null}
                  <span className="text-zinc-700">·</span>
                  <a
                    href={e.url}
                    data-signal-proof={!sample && /^https?:\/\//i.test(e.url) ? '' : undefined}
                    target="_blank"
                    rel="noreferrer"
                    className="truncate text-zinc-300 underline-offset-4 hover:underline"
                  >
                    {hostLabel(e.url)}
                  </a>
                  {dataHref ? (
                    <>
                      <span className="text-zinc-700">·</span>
                      <a
                        href={dataHref}
                        className="text-[var(--color-accent)] underline-offset-4 hover:underline"
                      >
                        source day
                      </a>
                    </>
                  ) : null}
                </div>
                {e.excerpt ? (
                  <blockquote className="mt-3 border-l-2 border-zinc-700 pl-3 text-sm leading-6 text-zinc-300">
                    “{e.excerpt}”
                  </blockquote>
                ) : (
                  <a
                    href={e.url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 block truncate text-sm text-zinc-400 underline-offset-4 hover:underline"
                  >
                    {e.url}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {signal.spilloverEntityIds.length > 0 && (
        <section className="mt-12 border-t border-zinc-800 pt-6">
          <h2 className="font-mono text-[10px] tracking-[0.2em] text-[var(--color-muted)]">
            spillover entities
          </h2>
          <div className="mt-4 flex flex-wrap gap-2">
            {signal.spilloverEntityIds.map((eid) => (
              <a
                key={eid}
                href={`/entities/${eid}`}
                className="border border-zinc-800 px-2 py-1 font-mono text-xs hover:border-zinc-600 hover:text-white"
              >
                {eid}
              </a>
            ))}
          </div>
        </section>
      )}

      <ShareBar url={`${SITE_URL}/signals/${slug}`} title={headline} className="mt-10" />

      <p className="mt-6 border-l-2 border-zinc-800 pl-3 font-mono text-[10px] tracking-[0.18em] text-[var(--color-muted)]">
        decision support, not stock advice. this signal is research with cited evidence — not a
        recommendation to buy, sell, or hold any security.
      </p>

      {scores.length > 0 && (
        <section className="mt-12 border-t border-zinc-800 pt-6">
          <h2 className="font-mono text-[10px] tracking-[0.2em] text-[var(--color-muted)]">
            score history
          </h2>
          <table className="mt-4 w-full text-sm">
            <thead className="font-mono text-[10px] tracking-[0.18em] text-[var(--color-muted)]">
              <tr>
                <th className="border-b border-zinc-800 py-2 text-left">window</th>
                <th className="border-b border-zinc-800 py-2 text-left">return</th>
                <th className="border-b border-zinc-800 py-2 text-left">outcome</th>
              </tr>
            </thead>
            <tbody>
              {scores.map((s) => (
                <tr key={s.id}>
                  <td className="nums border-b border-zinc-900 py-2">{s.windowDays}d</td>
                  <td className="nums border-b border-zinc-900 py-2">
                    {s.forwardReturn != null ? `${s.forwardReturn.toFixed(2)}%` : '—'}
                  </td>
                  <td className="border-b border-zinc-900 py-2">
                    <span
                      className={
                        s.outcome === 'hit'
                          ? 'text-emerald-400'
                          : s.outcome === 'miss'
                            ? 'text-rose-400'
                            : 'text-zinc-400'
                      }
                    >
                      {s.outcome}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </SignalArticle>
  );
}

export async function generateMetadata(props: Parameters<typeof pageMetadata>[0]) {
  const metadata = await pageMetadata(props);
  const params = await props.params;
  return withAgentMetadata(metadata, '/signals/' + encodeURIComponent(params['slug']));
}
