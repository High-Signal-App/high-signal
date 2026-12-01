import {
  istDay,
  PUBLIC_BRIEF_REGIONS,
  regionLabel,
  type BriefSnapshot,
  type briefNewsPageHref,
} from '@high-signal/shared';
import {
  BriefEnding,
  CommunitySections,
  NewsFeed,
  SignalFeed,
} from '@/components/brief/BriefSections';
import { DailyBriefHeroContent } from '@/components/brief/DailyBriefHeroContent';
import { HomeJsonLd } from '@/components/seo/structured-data';
import { PageShell } from '@/components/system/HighSignalUI';
import { dailyBriefPath } from '../daily-brief-path';

const dailyNewsHref: typeof briefNewsPageHref = ({ page, region, day, all }) =>
  `${dailyBriefPath(day, region, all ? page : undefined)}#news`;

export function BriefContent({
  brief,
  day,
  capturedAt,
  dailyStatic = false,
  newsPage,
}: {
  brief: BriefSnapshot;
  day: 'today' | 'yesterday';
  capturedAt: string;
  dailyStatic?: boolean;
  newsPage?: number;
}) {
  const { region, editionDate = istDay(new Date(capturedAt)) } = brief;
  const editionDay =
    editionDate === istDay(new Date(capturedAt))
      ? 'today'
      : editionDate === istDay(new Date(capturedAt), -1)
        ? 'yesterday'
        : 'earlier';
  const href = (selected: 'today' | 'yesterday') => {
    if (dailyStatic) return dailyBriefPath(selected, region);
    const query = new URLSearchParams({
      ...(region === 'global' ? {} : { region }),
      ...(selected === 'yesterday' ? { day: selected } : {}),
    });
    return query.size ? `/?${query}` : '/';
  };
  return (
    <PageShell>
      <span
        hidden
        data-high-signal-reader="brief-v1"
        data-edition-date={editionDate}
        data-region={region}
      />
      <HomeJsonLd />
      <nav
        aria-label="Daily Brief date"
        className="mb-6 flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-[var(--color-line)] pb-4 font-mono text-[10px] tracking-[0.16em]"
      >
        {(['today', 'yesterday'] as const).map((selected) => (
          <a
            key={selected}
            href={href(selected)}
            aria-current={day === selected ? 'page' : undefined}
            className={
              day === selected
                ? 'inline-flex min-h-11 items-center text-[var(--color-accent)]'
                : 'inline-flex min-h-11 items-center text-[var(--color-muted)] hover:text-[var(--color-fg)]'
            }
          >
            {dailyStatic
              ? selected === 'today'
                ? 'latest edition'
                : 'previous edition'
              : selected}
          </a>
        ))}
      </nav>
      <DailyBriefHeroContent
        brief={brief}
        region={region}
        editionDate={editionDate}
        editionDay={editionDay}
        signalOnly
        heading={dailyStatic ? 'daily brief.' : undefined}
        regionPicker={
          dailyStatic ? (
            <details className="relative font-mono text-[10px] tracking-[0.18em]">
              <summary className="min-h-11 cursor-pointer border border-[var(--color-line)] px-3 py-3">
                region: {regionLabel(region).toLowerCase()}
              </summary>
              <ul className="absolute z-10 w-full min-w-40 border border-[var(--color-line)] bg-[var(--color-bg)]">
                {[...new Set([region, ...PUBLIC_BRIEF_REGIONS])].map((item) => (
                  <li key={item}>
                    <a
                      href={dailyBriefPath(day, item)}
                      aria-current={item === region ? 'page' : undefined}
                      className="block p-3 hover:text-[var(--color-accent)]"
                    >
                      {regionLabel(item).toLowerCase()}
                    </a>
                  </li>
                ))}
              </ul>
            </details>
          ) : (
            <form
              action="/"
              data-reader-region
              className="flex flex-wrap items-center gap-2 font-mono text-[10px] tracking-[0.18em]"
            >
              {day === 'yesterday' && <input type="hidden" name="day" value="yesterday" />}
              <label className="flex flex-wrap items-center gap-2">
                <span className="text-[var(--color-muted)]">region:</span>
                <select
                  name="region"
                  defaultValue={region}
                  className="min-h-11 border border-[var(--color-line)] bg-[var(--color-bg)] px-3 py-2 text-[var(--color-fg)] outline-none focus:border-[var(--color-accent)]"
                >
                  {(PUBLIC_BRIEF_REGIONS.includes(region)
                    ? PUBLIC_BRIEF_REGIONS
                    : [region, ...PUBLIC_BRIEF_REGIONS]
                  ).map((item) => (
                    <option key={item} value={item}>
                      {regionLabel(item).toLowerCase()}
                    </option>
                  ))}
                </select>
              </label>
              <noscript>
                <button type="submit">apply region</button>
              </noscript>
            </form>
          )
        }
      />
      <div className="brief-edition">
        <NewsFeed
          brief={brief}
          pagination={{ day, page: newsPage?.toString() }}
          pageHref={dailyStatic ? dailyNewsHref : undefined}
        />
        <SignalFeed brief={brief} editionDay={editionDay} concise />
        <CommunitySections brief={brief} />
        {brief.publishStatus === 'published' ? (
          <BriefEnding brief={brief} day={day} pageHref={dailyStatic ? dailyNewsHref : undefined} />
        ) : null}
      </div>
    </PageShell>
  );
}
