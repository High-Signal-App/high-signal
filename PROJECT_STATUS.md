# high-signal — PROJECT STATUS

Last updated: 2026-12-04

## December 4 collection and telemetry costs

The static reader serves the daily public edition. Default browser telemetry is
disabled and the API forwards actionable server errors. A publisher-owned Mac
collects the five Digg feeds and the MTS feed into local SQLite every half hour.
Production still runs its hosted collectors while the shadow is compared against
seven consecutive published editions. The proposed daily handoff is pending.

[Local collection and edition checksums](https://github.com/High-Signal-App/high-signal/pull/354) · [Runtime changes](https://github.com/High-Signal-App/high-signal/pull/355) · [Cutover tracking](https://github.com/High-Signal-App/high-signal/issues/356)

## December 1 static Daily Brief

After the daily validator passes, `publish-reader.yml` exports the current and
previous public editions to Cloudflare static assets. It publishes at most one
edition per India calendar day and retains the previous edition if capture or
deployment fails. The asset deployment serves the Brief without runtime code,
backend reads, or reader telemetry. Daily source collection remains a separate
scheduled pipeline.

## November 29 news data access

Current development prioritizes reliable source collection and retrieval.
Further ranking, grouping, and editorial analysis work is paused. The Daily
Brief remains available with edition metadata. The news archive provides
cursor pagination, publication-time and source filters, and exact retained
record lookup. Record IDs, canonical URLs, and separate publication,
ingestion, and capture timestamps support repeat reads and revision checks.
See the [agent access contract](docs/architecture/data-service-boundary.md#agent-access-boundary).

## November 24 reviewed company-source refresh

The web artifact renews the same five pilot sources and adds reviewed company
evidence for Airweave and Exa. The existing publication policy admits 342
profiles. The other 12,957 records and the full historical snapshot retain their
previous contents. The new reviews expire December 24. Production verification,
API parity, and future renewals are tracked in
[issue #320](https://github.com/High-Signal-App/high-signal/issues/320).

November 15 public brief reading path — implementation:

The shared Next and compiled Astro brief hero now links readers to attributed
news, separately verified signals, and the existing daily-brief guide. The guide
explains original sources, retained-record limits, proof, opportunity research,
human-checked earlier history and measured outcomes without treating news as a
verified market call. Publication gates and source collection are unchanged.
Search discovery, clicks and referring-domain growth require later evidence.
Release qualification is tracked in
[issue #324](https://github.com/High-Signal-App/high-signal/issues/324).

November 9 reviewed company-source supplements — implementation:

Five captured, reviewed company-owned pages now project from a versioned registry
into the shared web artifact. Exact identity and historical-description bindings,
review dates, expiry, and duplicate checks gate publication. Public evidence keeps
an explicit product claim, short excerpt, observation date and capture hash;
company statements do not become investor affiliations. Fixed-input replay is
idempotent. The full historical snapshot, directory statistics, descriptions,
entities and competitor edges remain unchanged. Only 10x, Firecrawl, Langfuse,
Supabase and Trigger.dev gain evidence; local corpus eligibility rises from 335
to 340 under the unchanged policy. This is an admission result, not an indexing
or traffic result. Deployment, rendered qualification and API parity require separate evidence.
The sync projection is implemented but no D1 sync ran. Expiry is checked at build
time only; a deployed artifact needs regeneration and release before the earliest
December 9 validity deadline. Follow-up and revalidation are tracked in
[issue #320](https://github.com/High-Signal-App/high-signal/issues/320).

November 2 public record HTML CPU correction — implementation:

Anonymous record HTML now uses the compiled reader shell with the existing shared
record component, one sanitized API read and build-scoped public caching. Protected
requests and router requests retain the existing renderer. Missing and unavailable
records retain their visible explanations and remain uncached. Real compiled
Worker checks compare content, links, metadata, escaping and cache isolation with
the shared component. The previous Next record response is also retained as the
local replay baseline. Release and natural-traffic CPU verification are separate;
no monthly billed saving is established. Scheduled homepage artifact publication
can lag and remains a separate operational gap in issue #238.

November 1 record Markdown CPU correction — implementation:

Public record Markdown uses one sanitized API read and a framework-free document
projection before the legacy Worker loads. Other public page modules load only
when selected. Record content, provenance, encoded canonical IDs, per-build cache
invalidation, authored HTML, protected history and brief freshness are preserved.
Compiled Worker replay, authored-page parity and persisted-cache restart checks
pass. Local wall-time improvement is not a billed-CPU result. Release evidence is
tracked in [PR #313](https://github.com/High-Signal-App/high-signal/pull/313);
production cost and population acceptance remain separate in
[issue #238](https://github.com/High-Signal-App/high-signal/issues/238).

October 29 equity ownership and valuation foundation — merged; broader valuation
qualification remains open. Release verification is recorded in
[PR #307](https://github.com/High-Signal-App/high-signal/pull/307):

The stock-data module retains immutable evidence, dated facts, corporate actions
and price revisions. The existing canonical price ingress routes NSE to official full-market
files and other markets to yfinance; track-record scoring reads retained history. SEC companyfacts collection
has moved behind the same boundary. A dated review of the SEC reuse policy
qualifies numeric companyfacts; ECB reference FX also has a documented free
reuse policy. Private canonical records replicate through operator-authenticated
D1 routes; permitted display and export snapshots are separate from raw evidence.
The public repository no longer receives raw equity JSONL or materialized stock
facts from refresh jobs. NSE uses the entire daily CM master and final bhavcopy, including SME and non-EQ
series, with immutable raw/normalized history in private R2 and verified latest
promotion. There is no NSE company-count or duration cap. Non-NSE compatibility
retention keeps its separate bounded D1 mode. Company profiles load current
stock facts outside ISR. The workflow includes daily full-market collection (including weekend probes),
a late retry and canonical price-contract merging for existing consumers. The
schedule is active on main. A live 29 October run exposed differing master and
trading-day symbols for 12 SBI ETFs. The collector now joins by instrument, ISIN
and series, keeps the trading-day symbol, and retains both source labels without
inventing a rename effective date. True identity conflicts still fail closed.

The valuation engine supports listed coverage, holding NAV and SOTP with explicit
ownership, accounting, corporate-action, freshness and completeness checks.
Read-only contracts feed the existing equity/company views and research adapter.
Production migration 0033 is applied. Both append-only tables, indexes and all
four immutability triggers were read back successfully. Exact Worker deployment
and live-refresh verification are retained with the release record linked above.

The equities UI now uses the existing `@saas-maker/ui` cards, filters, tables,
pagination, badges, accordions and evidence drawers. A development-only loopback
preview reads a hash-verified local archive projection, paginates the full NSE
master on the server, and keeps unknown display/export rights explicit. It is
denied before streaming in production; local preview analytics are disabled.
Desktop, tablet and phone checks cover search, missing quotes and source evidence.

The local screener also shows market cap divided by reported assets less external
liabilities, separately from investment NAV. The NSE integrated-filing adapter
retains original XML and dated facts in the canonical ledger. It requires a
reconciled statement, matching symbol/ISIN, consistent units and a filing capital
cross-check of the master share quantity. The full local replay supports 1,315
ratios across 1,948 filing identities; coverage remains partial after archive
access denials and unsupported statements. The 28 October price input is stale,
so ratios are historical and excluded from positive low-ratio screening.
An audit against main-board and SME references matched all 3,199 equity entries
listed by that price session. Alternate trading series share one default stock
row; the full retained dump remains available. Filing collection is not scheduled
or deployed, and public financial-data reuse remains unqualified.

Public price display is intentionally withheld while Yahoo usage rights remain
unqualified. Existing numeric bundles are retained for verification, never
replaced by empty successful refreshes; `/equities`, `/markets`, their exports
and price context show an unavailable/withheld state. Internal ticker matching
uses the canonical universe independently. A failed current-rights check cannot
fall back to bundled stock facts. The raw NSE ratio preview remains local;
releasing the reader code does not qualify public numerical reuse.

The free-source constraint and remaining delivery work are tracked in
[issue #306](https://github.com/High-Signal-App/high-signal/issues/306).

The owner replaced the 20-company pilot with full daily NSE collection. A real
28 October live canonical ingress retained 38,240 master records and 3,682 daily observations;
these include inactive/test instruments and are not a count of listed companies.
A manual feature-branch Actions run completed the private R2 upload/read-back and
canonical contract validation successfully; it did not qualify research Event or
valuation assembly. Independent review caught ticker-loss and late-backfill gaps;
follow-up consumer, supersession and pointer rollback checks cover the fixes.
An openly reusable Indian financial/ownership cohort, qualified public price
rights, historical screener models,
and a positive real-filing-to-research acceptance remain unfinished. A real BHEL
report replay validated five standalone figures and reconciled its balance sheet;
unsupported valuation and reuse permissions correctly withheld publication. This
is a negative-gate replay, not completion of the initial release.

October 24 reading-pipeline completion — implementation and live qualification:

The first proof-qualified culture report is live in the public Brief and MCP
reader edition, citing independent Ars and Atlassian reporting with visible
uncertainty. Other researched leads were withheld; the current normal news
candidate run also returned no Signal rather than filling a quota. Positive
live Signal qualification remains open in issue #283. Two explicitly reviewed
news receipts now retain the correct IBM and Infosys article bodies while
preserving their original event observations.
Historical weather records whose shared document belongs to another alert keep
their original extract, but the public permalink withholds the misassociated
body and explains that the exact alert link was not retained. The original
stored audit data is preserved; current alerts retain their distinct public IDs.

HN discovery searches keyword alternatives separately and includes a bounded
recent-story catch-up. It retrieves at most twenty public linked originals per
refresh through the existing public-fetch and complete-article gates. An
explicit current publisher date is required; an HN submission date cannot make
an old article new. Publisher failures preserve discussion observations.
Original articles discovered through HN or X attention remain eligible for
attributed news even when they cannot satisfy Signal corroboration. News
citations may carry a validated HN/X discussion link as context, with no extra
evidence origin or confidence credit.
Attention investigations that exhaust their initial attempts can recover after
a cooldown instead of freezing permanently on transient provider failures.
Recovery is limited to recently retrieved discoveries and the existing bounded
poll budget. Lifetime attempt counts remain intact, each attempt records its
actual start, and verified candidates are never automatically requeued.

Techmeme RSS supplies attention context only. Publisher records supply news
copy, dates, citations and evidence status; cached aggregator copy is withheld
until recomposed. A publisher URL alone cannot turn an aggregator excerpt into
retained reporting. Signal generation, synchronization, publication and public
claim receipts enforce the same provenance boundary, including existing stored
links, without rewriting published Signals or their audit history.
Ingestion acknowledgements return the exact retained document key for generation,
so a fetched original cannot bind to an older aggregator receipt at the same URL.
Existing document keys and repair identities are preserved.

Known public newsletter archives now share the RSS/Atom add/pause/resume path.
Social Growth Engineers uses its advertised public RSS; Startups.fyi and
StrictlyVC use their dated written archives. StrictlyVC's former podcast feed
is replaced under the same source identity, and its existing pause aliases hold.
The fixed 0031 schema upgrade preserves sources, pauses and fetch diagnostics.
The news adapter repairs stale feed endpoints, collects bounded dated public
archives, records per-publication fetch receipts and supports targeted retries.
Future earnings notices and other issuers cannot consume retained-corroboration
match slots; current-batch matching preserves delivery identity and exact proof.
Signal batches now use story IDs and matching entity IDs throughout. Whole-story
packing respects the existing input and cluster limits without cutting later
stories off; receipts record the exact offered input and any oversized singleton.
Proof URLs from another cluster cannot be reassigned into a draft.
Cached and full-collection news enforce title-aligned complete excerpts; NOAA
alerts and CFTC contract reports receive distinct source identities.
Successful public article fetches can repair an existing retained body without
changing event identity. Failed/preview retries preserve the last substantive
body and its hash; evidence lookup reads that repaired document before legacy
event text. Explicit subscriber-only metadata excludes page extraction while
leaving public feed previews available.
The ingestion workflow also supports a bounded replay of one or two explicit
news record IDs. It verifies their existing identity, fetches aligned public
article bodies, and preserves the previous public receipt in the replacement's
raw payload; original event observations remain unchanged.

Community reporting now researches retained attention leads against recent
retained original documents through the existing free-AI gateway. Supporting
passages, independently checked visible copy, origin checks and an atomic claim
and audit gate protect publication. Ideas and culture reports appear in both
reader implementations and `readerEdition`, including uncertainty and proof.
The first live research attempt failed before its response was recorded. Failure
receipts now retain the model output and a sanitized failure stage/status, and
bounded research continues after one unavailable lead. An optional research
outage stays visible without blocking verified news or hiding prior proven reports.
Research generation and verification request strict schema output. Generation
offers at most two relevant, exact retained passages per document and bounds the
prompt plus input to 14,000 characters; unoffered or duplicate-document citations
are withheld before verification. Oversized inputs remain visibly unavailable.
A guarded CFTC replay repairs only an unchanged observation's legacy shared
URL/document association; event identity and copy remain intact.
Historical CFTC cleanup uses a bounded public cursor scan and normal ingestion,
verifying each stored tuple and identity before rebuilding its exact receipt.
Rebuilt receipts identify the retained observation as their provenance; the
original shared document is preserved.
Retained-record API cache keys bypass receipts from before that repair, and their
shared lifetime is five minutes.

Production refreshes acknowledged 1,823 news events and 1,723 government events
without unacknowledged writes. Thirteen repaired/new named publications have
156 retained records in the 28-day check. The Batch and the ten previously
missing newsletters still returned HTTP 403; Social Growth Engineers supplies
partial excerpts, and Cerebras retained articles despite a separate page failure.
No subscriptions have been removed; blocked, stale and email-only sources still
require explicit coverage qualification before treating email as replaceable.

October 24 reader/MCP parity and navigation consistency — implementation:

REST and MCP Brief responses include an additive `readerEdition` using the same
shared selection as the web and compiled reader, while retaining full `news`
and `stocks` collections. The public footer uses one shared full presentation
across routes and publication states; Sources remains available there and beside
the Brief's edition metadata. Footer ownership is the Next root layout or the
compiled reader layout, with no per-edition switch.

October 24 finite front edition — implementation:

The default Next and compiled reader Brief selects up to eight recent news
stories, groups overlapping accounts with separate attribution, and shows up to
three verified signals. A deterministic selection favors consequential changes
within technology, startups, and finance, limits publisher/funding repetition,
and excludes promotional, tutorial, and attention-only filler. Quiet editions
are not padded. “All stories” retains the complete twenty-per-page collection,
preserving day and region; news and signal evidence gates are unchanged.
Selection does not rewrite snapshots or upgrade evidence labels. Today’s Next
fallback now reads the same current-edition refresh as the compiled publisher,
rather than requesting an explicit-date snapshot. Historical reads retain their
existing boundaries.

October 24 public source import:

The curated roster adds 107 verified public RSS/Atom feeds from newsletters and
developer updates to the existing daily news adapter. Canonical feed URLs
collapse publication aliases; existing source identities and managed pause
overrides are retained. No mailbox content, private feeds, or subscriber-only
retrieval is introduced. Sources with no discoverable feed, blocked retrieval,
or an unrelated publisher redirect were excluded. Production collection and
reader qualification are recorded in
[PR #278](https://github.com/High-Signal-App/high-signal/pull/278); remaining
coverage gaps stay in [issue #268](https://github.com/High-Signal-App/high-signal/issues/268).

October 24 retired product navigation:

Podcasts is retired. Both the Next and compiled reader headers omit its link,
and the footer excludes it from reading links and studio recommendations.

October 23 publication feed intake — implementation:

The Access-protected `/review` page accepts public RSS/Atom URLs and publication
websites advertising feeds, including public Substack publications. Adding a URL
validates and discovers its feed, stores a publication-wide source, and collects
it on subsequent daily news refreshes. Operators can pause/resume and inspect
fetch counts or failures. Validation and collection are separate states; adding
a feed does not certify that its articles have been fetched or published.
Managed URLs also suppress matching legacy Substack fetches to prevent duplicate
collection or bypassing a pause. Registry overrides merge with the existing curated sources by canonical feed URL,
retaining existing event identity. Pauses also suppress matching seed feeds;
a configured but unavailable registry fails the RSS adapter closed rather than
silently resuming paused sources. Public-host checks, bounded redirects/downloads,
and XML declaration rejection apply to managed feed retrieval. Private or
credential-bearing feeds are unsupported. No mailbox connection or subscription
changes are part of this feature. Collection still passes the existing news and
signal evidence gates. The records browser forwards the selected publication
through its API/cache key and date/history/pagination links; inspection opens all
retained dates and displays metadata for that source. Local Worker-to-D1
verification discovered Refactoring
from its website, retained two seven-day articles with their existing source key,
and confirmed pause/resume plus URL deduplication. Direct public Atom and
Substack discovery also passed. Production qualification uses exact-main CI,
the additive database migration, API/web release workflows, and a protected
add-and-fetch run. Release identity and live results are recorded in
[PR #270](https://github.com/High-Signal-App/high-signal/pull/270). Remaining coverage work stays in
[issue #268](https://github.com/High-Signal-App/high-signal/issues/268).

October 24 release qualification:

The initial API release attempt `40003960732` stopped before deployment because
its Workers token lacks D1 management access (Cloudflare 7403). The release now
uses the deployed API's existing D1 binding for the fixed publication-source
migrations 0030 and0031, behind the existing operator authorization. Callers
cannot supply SQL or select arbitrary migrations. Initialization validates schema,
records the standard Wrangler migration receipt atomically, preserves existing
rows on retry, and fails closed if a recorded registry is missing. Manual
Wrangler migrations remain compatible. No credentials, bindings, or token scopes
change. The deployment workflow initializes and reads back the registry before
its production smoke checks; release identity and live results remain in
[PR #270](https://github.com/High-Signal-App/high-signal/pull/270).

October 23 expanded-edition reading pages — implementation:

Current Next and compiled reader editions render twenty news stories per page
with previous/more links that preserve day and region. The API retains the
complete qualified selection; the reader's first page remains bounded instead
of growing past its publication budget. Later pages delegate to Next through
the existing unknown-query fallback, retaining the existing access and cache
boundaries. Historical renderers retain their existing behavior.
The reader also withholds invalid news items individually before qualifying an
edition, so one unsupported citation or invalid date cannot silence otherwise
supported reporting. The existing item rules and history challenges still apply.

The first source-coverage release is merged in PR #264 at
`1a8ec663337c1ed293590ecbea46e8c0d37d3da2`. Its exact-main CI and API
deployment passed. A direct API check returned 421 news stories, exposing the
need to paginate the real edition rather than rely on the smaller replay.
The larger edition also exposed all-or-nothing reader qualification when some
news citations failed its existing item checks. API release
`39981279845` restored the prior verified source `690cd631` during qualification.
PR #265 released the corrected reader and API at `f52777d6`:
web run `39984712309`, version `95c57b37-f02b-4c10-98ca-a89d692be1f3`;
API run `39985820723`, version `d53f2da2-cb57-494c-b964-5102b2fbdc82`.
Both release workflows passed. Live browser verification found 484 supported
stories across 25 pages, with twenty distinct stories on each of the first two
pages and working navigation. This count is an observation, not a fixed quota.

October 23 existing-source reading coverage — implementation:

The news composer retains all qualified stories from its existing bounded
candidate query instead of truncating the edition at eight. Routine earnings
calendar notices are excluded while actual results and guidance remain eligible.
This includes results date-and-time notices and earnings previews; headline
character references are decoded for display without changing retained records.
The news adapter now includes the five already-curated newsletter RSS feeds
through their discovery tier, and retains cleaned RSS/Atom article text when
linked-page extraction fails. News attribution and signal proof gates retain
their separate roles. The ingestion workflow exposes the existing fetch-only
mode for source refreshes without AI drafting.

Focused checks cover more-than-eight coverage, quiet editions, calendar versus
results selection, newsletter eligibility, and retained feed text after page
failure. The fetch-only source refresh in run `39978458061` acknowledged 1,134
events with no errors, AI requests, or drafted signals. PR #267 adds the public
archives for Platformer, AlphaSignal, Austin Kleon, and Refactoring; a local
seven-day RSS check retained 27 articles with text. This uses public feeds,
not continuous mailbox intake, and no subscriptions have been removed.
The subsequent production refresh in run `39986139637` acknowledged 1,164
events with zero errors, unacknowledged events, AI requests, or drafted signals.
The public source browser confirmed retained articles for Platformer (2),
AlphaSignal (20), and Refactoring (2). Austin Kleon returned no production rows
despite the local success; its recurring retrieval remains unverified.
Broken/stale feeds and remaining intake are tracked in
[issue #268](https://github.com/High-Signal-App/high-signal/issues/268).
Opportunities and
culture remain dependent on proof-qualified inputs: their current digest
builders attach one citation without structured claim provenance, so collecting
more digests alone cannot satisfy the public edition gate. Their source-to-reader
work is tracked in [issue #266](https://github.com/High-Signal-App/high-signal/issues/266).

October 23 Daily Brief source grouping:

News clustering now requires a compatible headline subject and event, keeps
explicitly different entity IDs separate, and checks every member when joining
clusters. Generic topic words, shared investors and transitive headline bridges
cannot supply event identity. Regressions retain the observed Recursive/Birla
and AuxoAI/CureBay/Legora misassociations. Cached named stories exclude mismatched
citations and are withheld with `no_subject_aligned_citation` when none align;
the shared-cache namespace changes so old groups are not reused. Original
publisher retrieval priority remains effective after generic clusters split.
These conservative grouping checks do not certify semantic truth or change
reported news into verified market signals. Existing publication rules, reader
access and append-only signal records are unchanged. Release qualification uses
the exact-main CI and API/web deployment workflows.

October 23 public dated-brief cache qualification:

Explicit today/yesterday reads now share the existing published-edition KV
cache with undated reads, retaining date/region keys and the 300-second TTL.
Protected history, future dates, pending editions, SQL-only diagnostics and
KV failure fallback retain their boundaries. A bounded latest-200 stage-log
sample identified 104 dated misses averaging 1,756.52 ms, primarily news work.
Three controlled pre-change SIN observations returned the same published
October 22 payload with handler durations 801/730/868 ms. These are diagnostic
observations, not population recovery or a verified speedup.

At the October 22 20:26 UTC provider refresh, the prior source-detail repair
was live on API source `ebc043adc52c11ff49ade94a5490d1f4404def7b` at 100%.
The observed 24-hour brief/source-detail routes were unhealthy/degraded.
The OpenNext adapter moves from 1.20.10 to 1.20.12: its upstream fix
inlines the new preview-props manifest required by Next 16.4.1. The real
Worker restart gate reproduced the old adapter's `Unexpected loadManifest`
500 both locally and in CI; the gate is retained.
Both Next declarations move to security release 16.4.1 and PostHog's existing
DOMPurify dependency is pinned to 3.4.17 to clear four high/critical advisories;
no new dependency is added. Exact release identity and same-workload live
verification are recorded in the owning issue. The web Cache API 95% target
and sustained natural-traffic acceptance remain separate in
[issue #238](https://github.com/High-Signal-App/high-signal/issues/238).

October 16 source-detail deep-page repair — historical pre-release checkpoint:

[PR #255](https://github.com/High-Signal-App/high-signal/pull/255) is merged
as `858f0b48bf15c9fe68746a1047b5a53fcd282c61`. For deep source-detail
event pages, the API now selects a source-key page when the existing rollup
predicts less work than the time-ordered scan. Shallow and unresolved cases
retain the previous plan. The bounded SQL check returned the same 51 ordered
production rows at offsets 20,000 and 40,000 while reducing those individual
query durations from 5,327.6/5,886.1 ms to 95.9/88.2 ms. These paired
diagnostics are not end-to-end or natural-traffic latency measurements.

The October 16 release candidate was
`0cfe5c0d119e73a616f4f4fded3069d926a97f0b` after a scheduled reader
snapshot commit. Its exact-head manual
[CI run](https://github.com/High-Signal-App/high-signal/actions/runs/38922280526)
passed, but the Fleet production guard also requires push-triggered CI at the
exact deployment SHA. The API production Worker still runs source
`f434fc0f2935d22dfa1335549fbf3de764c107df`; the deep-page repair is
**not live**. Once the release gate and API deployment pass, the natural
15-minute and 24-hour route distributions and the 95% eligible Cache API hit
rate remain acceptance gates in
[issue #238](https://github.com/High-Signal-App/high-signal/issues/238).

October 12 Astro reader pilot — live:

The web Worker serves 100% of traffic from
`ab4bdd6f4793043dacd8dc44b263e796df5b7956`, version
`7c97e9d3-fc62-4157-ac35-716e9b8d3b4b`, activated at 13:45:34 UTC.
[Exact-main CI](https://github.com/High-Signal-App/high-signal/actions/runs/38256023521),
[deployment and smoke checks](https://github.com/High-Signal-App/high-signal/actions/runs/38256919496)
and the [initial bounded publication](https://github.com/High-Signal-App/high-signal/actions/runs/38257993850)
passed. The publisher workflow is active. Production diagnostic checks verified
all twenty day/region variants for October 12/11, compiled company HTML and
Markdown, identical repeated profile bodies, encoded internal-asset blocking,
and delegation for unknown query parameters, older history and history cookies.
Chrome verified region/date navigation, mobile navigation, and phone/tablet/desktop
rendering without horizontal overflow or browser errors. These checks do not
establish a natural-traffic cache-hit rate or CPU savings.

`apps/reader` prebuilds the company corpus and renders twenty current/public
brief variants from the existing qualification logic. Shared React templates
preserve the current appearance, evidence, canonical URLs and indexing policy.
The web Worker serves these documents before loading Next; search, new lookups,
protected history and operator paths retain the existing renderer.

Brief publication checks the deployed source and browser assets, writes an
inactive R2 slot, then promotes the pointer. Two slots bound storage across
refreshes and releases; each publication is capped at 8 MiB. Cached pointers
must match the source, current IST day and five-minute publication window.
Reused slots are checked against the document checksum before entering the
body cache. Missing, incompatible or expired publications delegate to Next.
Today uses the existing API/KV cache; publisher traffic is classified as automation.

The backend, database, ingestion and existing Cloudflare resources are retained.
The owner approved this release; natural-traffic acceptance remains in
[issue #238](https://github.com/High-Signal-App/high-signal/issues/238).
Production CPU savings, the bill forecast and the 95% target remain unverified.
Briefs fall back to Next when publication exceeds the five-minute freshness
window; GitHub scheduler delays therefore remain a possible rendering-cost source.

October 12 shared-cache compatibility repair — live:

The web Worker is live at 100% from `c4d16667ecb4ae106bf164bc28b5bbcdf255fca6`;
[deployment and smoke checks](https://github.com/High-Signal-App/high-signal/actions/runs/38216693745)
pass. Completed profile probes reused shared ISR across HKG, SIN and NRT with
identical HTML, without the premature STALE result; same-colo outer hits also
passed. A missing profile remained private/no-store and outside the outer cache
on both its initial render and shared ISR read. These are diagnostic checks,
not a natural-traffic hit-rate or CPU measurement.

Live verification of PR #242 found fresh Worker instances treating new ISR
entries as stale. The OpenNext adapter is updated from 1.19.4 to 1.20.10 for
Next 16.3 route-cache keys, its required Wrangler peer is updated to 4.149.0,
and its supported cache interception is enabled.
A real local workerd/R2 check restarts the Worker and verifies a completed
profile is served directly from persisted ISR with identical HTML. Deployment
runs that check before writing production resources. The adapter's new build
dependency has a targeted patched glob override; no new cache resource is added.
See [PR #243](https://github.com/High-Signal-App/high-signal/pull/243).
Natural-traffic CPU and the 95% target remain unverified in issue #238.

October 12 company-profile cache repair — implementation:

Company profiles opt into on-demand ISR through the existing OpenNext/R2
cache; production builds reject a regression to per-request rendering.
Completed profile HTML has a one-hour outer-cache TTL. Streamed missing pages
and profile Flight payloads stay outside that outer cache, lookup failures
remain uncached errors, and successful lookups invalidate the profile's ISR
entry. The compiled-renderer checks cover reuse, missing-page exclusion,
post-lookup visibility and API outages. See [PR #242](https://github.com/High-Signal-App/high-signal/pull/242).
Production CPU savings and the 95% eligible hit-rate target remain unverified
in [issue #238](https://github.com/High-Signal-App/high-signal/issues/238).

October 10 streamed crawler Markdown correction — implementation:

The Markdown converter skips temporary React Suspense fallbacks and selects
completed page content from the consumed HTML stream. Incomplete loading-only
renders return an uncached error. Markdown cache keys now include the existing
web build ID, so corrected releases do not reuse prior loading-shell entries.
Regression coverage includes nested fallback boundaries, completed content,
incomplete streams and cache isolation across builds. Browser rendering is
unchanged. Production qualification and performance acceptance remain tracked
in [issue #198](https://github.com/High-Signal-App/high-signal/issues/198).

October 9 public query-cache qualification — live:

Both Workers are live at 100% from `75541e3fa6eade207e6743301b18a152b62ab9d1`;
[API](https://github.com/High-Signal-App/high-signal/actions/runs/37974192625)
and [web](https://github.com/High-Signal-App/high-signal/actions/runs/37974187460)
deploy and smoke checks passed. Same-colo source-date and company-search pairs
qualified MISS then HIT, preserving body hashes and distinct query results.
Unknown selectors retained private/no-store. Production traffic recovery and
the 95% cache-hit target remain unverified.

October 9 public query-cache qualification — implementation:

Live source-date variants on `6599fa492cd30f246705ad9d1c3f5e4ab0d69f42`
still bypassed caching because Next.js emitted its dynamic private/no-store
policy. Successful public source-detail and company-search renders now opt in
explicitly. The Worker checks a bounded HTML prefix before applying the
existing public TTL; unavailable/loading shells, authenticated requests,
unknown selectors, RSC and other private policies retain their exclusions.
The realistic Worker regression reproduces 1,000 renders before the repair
and 20 afterward. Release qualification remains tracked in
[issue #198](https://github.com/High-Signal-App/high-signal/issues/198).

October 9 telemetry batching and public selectors — live:

[PR #235](https://github.com/High-Signal-App/high-signal/pull/235) is deployed to
both Workers at 100% from `6599fa492cd30f246705ad9d1c3f5e4ab0d69f42`;
[API](https://github.com/High-Signal-App/high-signal/actions/runs/37971792025)
and [web](https://github.com/High-Signal-App/high-signal/actions/runs/37971796939)
deployment smoke checks pass. Stage logs continue arriving through the bounded
telemetry buffer. Local Workers runtime proof covers four batches for 200
observations and delivery after traffic stops. Its controlled 98% cache result
does not establish a production 95% hit rate; the live query-cache gap above
was found during release verification.

October 9 API and web speed release — live:

Both Workers were deployed from `c2e9927b37fb7c32050cf3a8d856b0564e115de8` at 100% traffic.
The six-gate release guard, [API deploy and smoke](https://github.com/High-Signal-App/high-signal/actions/runs/37968870989),
and [web deploy and smoke](https://github.com/High-Signal-App/high-signal/actions/runs/37968876817) pass.
Published current-day briefs now use shared KV; a same-NRT Europe-edition
diagnostic pair reported MISS then HIT with route durations of 333 ms and 3 ms.
Both returned the same ordered news as the SQL-only diagnostic. These are
finite handler measurements, not browser load times or population latency.
Ordinary same-NRT brief reads also qualified outer Cloudflare MISS then HIT;
stage logs arrived in App Health with inner HIT and fixed route/stage fields.
Protected history remains 403/private. The Brief renders without browser
errors or horizontal overflow at phone, tablet and desktop widths; navigation
to the Signals listing also passes.

Release verification exposed a homepage-only crawler fallback: `/index.md`
is static and must use the agent handler before the dynamic Markdown renderer.
The follow-up source correction reuses that existing index without invoking
Next.js; Lightpanda/GPTBot regressions reproduce the defect and verify the fix.
Search bots retain HTML. Follow-up CI and web release verification are tracked
in [PR #234](https://github.com/High-Signal-App/high-signal/pull/234).

[Issue #198](https://github.com/High-Signal-App/high-signal/issues/198) remains open:
the immediate 15-minute route window has insufficient data, and the 24-hour
window mixes pre-release traffic. Sufficient representative post-release
windows under unchanged health thresholds are still required for recovery.

October 8 inner source-cache qualification and security patch — implementation:

The opt-in `timing=1&cache=observe` sources diagnostic follows the ordinary
inner KV path and reports its actual HIT/MISS/ERROR/UNAVAILABLE outcome plus
read duration. SQL-only diagnostics, ordinary responses, source keys, stored
payloads, six-hour TTL and fallback behavior retain their contracts. Diagnostic
responses remain private and excluded from the outer cache. Six Worker-boundary
regressions cover these cases using migrated SQLite D1 and controlled caches.

Both existing Next.js declarations are patched from 16.3.6 to 16.3.8 for
GHSA-cjq9-62q9-8jv4. The protected cache patch and dependency audit policy remain
unchanged. Source qualification and natural latency recovery remain separate
acceptance gates in [issue #198](https://github.com/High-Signal-App/high-signal/issues/198).
See [PR #223](https://github.com/High-Signal-App/high-signal/pull/223) for exact-source
CI and release qualification.

October 7 daily-brief news diagnostic decomposition — implementation:

Opt-in `?timing=1` diagnostics split news work into `news-window`, `news-query`,
and `news-compose`. Ordinary requests and precomputation do not collect these
sub-stages. Reporting windows, the candidate limit, source priority, ordered
story output, and cached-news error fallback are preserved. Qualification and
representative latency recovery remain separate acceptance gates in
[issue #198](https://github.com/High-Signal-App/high-signal/issues/198).
This entry records implementation rather than deployment or latency recovery.

The existing Sharp overrides are raised to `0.35.5`, and the vulnerable
`shell-quote` range is pinned to `1.11.0` to address the newly reported
dependency-audit findings. The cache-security patch and audit policy remain
unchanged; the regenerated lockfile requires full frozen-install CI qualification.

October 6 source-status query repair — implementation:

The independent Digg and MTS attention-status reads run concurrently while
retaining their output order, aggregate-before-samples sequencing, and separate
unknown-status fallback on query failure. The controlled D1 regression covers
query overlap, the ordered payload and one-family failure isolation. The
source-map-js and proxy-addr transitive dependencies are pinned to their
compatible advisory-fixed patch versions; existing security policy and the
protected-cache patch are preserved. These changes are tracked in
[PR #220](https://github.com/High-Signal-App/high-signal/pull/220).
Live before/after performance and broader latency recovery remain separate
acceptance gates in [issue #198](https://github.com/High-Signal-App/high-signal/issues/198).
This entry records implementation rather than a deployed performance result.

Managed community research now uses the private `FREE_AI` service binding to
Fleet's gateway by default, with `auto` model selection, existing output-token
bounds, and no direct Workers AI fallback. Explicit configured endpoint
credentials still select the existing BYOK path.

October 2 API route timing diagnostics — live:

Opt-in `?timing=1` diagnostics are available on `GET /brief/daily`,
`GET /data/sources`, and `GET /data/sources/:id`. They append a fixed `route`
duration covering the Hono middleware and handler boundary, including request
parsing, CORS, and response construction/serialization. Diagnostic responses
are `private, no-store`, including early errors; ordinary requests have no
`Server-Timing`. This excludes the Worker cache/index wrapper, network time, and
response transfer. Deployed by [API workflow run 37046547482](https://github.com/High-Signal-App/high-signal/actions/runs/37046547482)
from source SHA `ded140edbba8434636501c8f43968dcfcabd920e`, producing Worker
version `061d14b0-ebc1-4c2c-8cb1-9f9ee2bbd0f2`. Workflow smoke checks and seven
public diagnostic, ordinary, and early-error probes passed; the brief, sources,
and detail route samples measured 686 ms, 513 ms, and 283 ms inside Hono.
These are point samples, not p95 or evidence of latency recovery; stage timings
may overlap. See [PR #214](https://github.com/High-Signal-App/high-signal/pull/214).
Post-release App Health qualification remains open in [issue #198](https://github.com/High-Signal-App/high-signal/issues/198).

September 14 Global brief trend ranking — live:

Global news has no country cap, quota, bonus, or penalty. Stories are ordered by
observed trend strength: unique publisher domains and independent attention
channels, then evidence quality, freshness, and recency. Repeated records from
one publisher do not manufacture reach. This replaces the temporary country
cap while preserving every qualified India story in the same candidate pool as
the rest of the world. Prediction-market questions remain excluded from reader
news even when entity extraction assigned a company; they stay market research
inputs. A retained-story refresh handles new unusable crawl records without
aborting the whole news refresh. Full `pnpm quality` passes with 30/30 suites
and 338 API assertions, and `pnpm build` succeeds. API deploy run `34776403878`
published worker version `b47a5679-fdc0-4d36-8803-e23d40562695`; a no-cache
production read ranked the September 13 edition by 3, 2, then 2 independent
publisher domains before its single-publisher stories. The September 14
edition currently has one qualified story and no prediction-market URLs.

September 13 Daily Brief data-path repair — live:

A reader-path audit found healthy retained inputs but an empty public edition.
Production was still on the September 11 revision before this repair, and the
news-first Brief also had three last-mile defects: morning
snapshots froze an empty `news` array after later source refreshes, precompute
queried a rolling stock window that the public day filter then removed, and the
bounded news query could be crowded out by later high-volume attention or
market rows.

The Brief now refreshes deterministic source-linked news for today's and
yesterday's public editions while retaining the cached copy if the refresh
fails. Historical repair reads stop at the IST edition boundary. Reported and
official sources receive priority inside the bounded query, precompute reads
the exact IST signal day, and a valid news-only edition can be stored and marked
published without weakening the market-signal evidence receipt.

Initial production QA caught routine IR landing-page snapshots occupying the
eight story slots. The final quality gate excludes those crawl snapshots,
common paywall boilerplate, routine court crawls, stock-pick listicles, and news
outside technology, startups, and finance; it also merges differently worded
coverage of the same named event without joining unrelated companies on generic
event language. Publisher navigation, listening prompts, repeated titles, and
newsletter preambles are removed before summaries reach readers. The bounded
read prioritizes original-publisher pages already verified from material
attention crossings so a bulk feed refresh cannot displace the reader edition;
attention itself remains excluded from evidence. Same-day rebuilds with no new
incremental story preserve and re-sanitize the last valid reader edition instead
of trying to replace it with an empty snapshot. A replay over the current public
source feed returns eight topical stories. Full `pnpm quality` and `pnpm build`
pass; the deployed API, web, and MCP consumer checks are green.

September 13 reader-surface reduction — live:

The public product shell now exposes three reader destinations: Brief, Signals,
and Track Record. Sources, methodology, and the public API remain secondary
verification utilities. Company Universe, markets, entities, sectors,
convergence, and other research routes remain addressable and contextually
linkable, but are no longer advertised in global navigation or an all-features
directory. `/explore` is now a compatibility redirect to the Brief. No source,
market, research, API, or operator implementation was deleted in this pass.
Local evidence: full `pnpm quality` passes with 30/30 suites and 319 API
assertions, `pnpm build` succeeds, and six focused Chromium journeys pass for
navigation, the compatibility redirect, loading feedback, and analytics
isolation. Exact-width review at 390, 768, and 1440 pixels found no overflow or
blocked navigation. These are source and local-browser receipts, not deployment
or live-production proof.

September 13 product boundary cleanup — local code, not deployed:

High Signal is now bounded to news, evidence, market/equity context, company
research, track record/backtests, and the current Community Intelligence input.
The personal command brief, generic idea/reel ranking, India D2C opportunity
pipeline, Lab substrate, and High Signal copies of brand-evaluation tooling were
removed. Mentionpilot now owns reusable brand evidence audits, competitor prompt
sets, and perception clustering. Community Intelligence remains here until a
future Reddit Insights migration can preserve its live digest and brief inputs.

Market refresh was extracted from the retired personal workflow into
`pnpm market:refresh` and added to `cron-equities.yml`, keeping the single
yfinance snapshot as the only equity-price ingress. Historical migrations and
plans remain for auditability; no production migration, deployment, commit, or
push is part of this cleanup.

The concise product PRD is now a final, testable acceptance contract rather
than a direction sketch. Current documentation no longer advertises retired
Mentions, Agent Eval, Lab, or playground work as active High Signal scope; the
old AI-visibility boundary is preserved under `docs/archive/`. MCP documentation
matches the eight-tool read-only contract.

The scheduled Daily Brief validator now accepts a source-linked news-only
edition without requiring a market signal. It still fails a completely empty
edition and rejects news without a title, publication date, or public source.
This aligns scheduled acceptance with the September 12 news-first Brief while
preserving cite-or-kill for signals and the no-filler rule.

Local completion evidence: `pnpm quality` passes, including 30/30 script and
package suites plus 319 API assertions; the separate ingest suite passes 515
tests at 60.03% branch-aware coverage; `pnpm build` succeeds; and all six
Playwright browser checks pass on isolated port 3011. Code-health baselines were
ratcheted to the smaller active codebase. These are local receipts, not a
deployment or live proof of this revision.

A read-only production check at 17:52 IST found the current deployed revision
reachable and MCP-compatible, but the September 13 global Brief remained
`pending` with zero news and zero public signals. The scheduled ingest succeeded
with 1,352 material evidence inputs; the publisher and validator still failed on
the deployed validator's old signal-only usefulness rule. This local change is
therefore release-ready but does not clear live acceptance until it is committed,
deployed, and replayed.

September 12 news-first Daily Brief — code:

`get_daily_brief` now returns `data.news` (up to eight ranked stories from
retained D1 events). News does not require a market prediction or two
independent sources, and empty or pending signals do not hide it. Clustering
merges duplicate coverage and keeps distinct same-company events apart.
ChatGPT skill copy summarizes `news[]` first. Tracked in
[issue #179](https://github.com/High-Signal-App/high-signal/issues/179).
Deployment and a live-day replay against production records remain after merge.

September 12 App Health integration — live:

Both Highsignal Workers serve the App Health integration at 100% traffic. The
production environment has live receipts for web analytics, endpoint monitoring,
and logs. A real signal click produced an acknowledged `signal.opened` event;
a controlled invalid history check produced `history.blocked`; declared-bot
summaries were stored for both API and web traffic. The signed-out footer viewer
shows aggregate page views and live sessions. Temporary-share revocation was
verified (200 before, 404 after); the attached share remains active.

The environment-scoped private key is stored in High Signal Infisical prod and
both Workers. No private key entered source or client bundles. CI and Docs are
green for runtime release `6185c4db9648b2fbd1d5f8d667a4b0dc46ced355`.
Local verification includes full `pnpm quality`, 36 suites / 391 API assertions,
three browser checks, and Cloudflare builds/dry runs. The initial observation
baseline includes controlled verification visits, not demonstrated user growth.
See [the integration runbook](docs/operations/runbooks/app-health.md) and
[issue #178](https://github.com/High-Signal-App/high-signal/issues/178).

Current September 11 qualification:

The exposed machine credential has been rotated through Infisical, GitHub
Actions, both Workers and Modal. The replacement returns 200 from the protected
audit summary; the previous credential returns 401. A fresh Modal container
also returns 200, with the existing SEC user-agent setting preserved. Values
were passed through process memory and stdin, without plaintext credential
files or command-line arguments. The runbook now documents the SDK's partial
secret update and tagged Worker secret-version releases. Browser operator
acceptance remains a separate check.

One useful narrow edition is now published through the normal draft and full-body
semantic review path. The operator-curated benchmark item compares OpenAI's
GPT-6 Astra/Sol Terminal-Bench 4.0 scorecard with Artificial Analysis's separate
September 9 measurements, retains the DeepSWE regression caveat, and preserves
the original September 3/9 source dates. Public daily data contains one signal;
the Brief exposes its what/why/uncertainty and version-1 proof with two independent
origins. `verify-daily-brief.mjs` passes, including MCP consumer parity. This is
an operator-curated D1 import, not an automated acquisition success or a new Git
markdown archive. Issue 133 still owns reliable unattended useful output.

The publisher now explicitly requests and validates complete typed semantic
receipts, requires a nonempty reason, preserves retained source classes, and
supports one-slug publication. Observed credential whitespace is normalized at
the existing audit/publisher boundaries; audit failures no longer log response
bodies or credential-bearing exception text. A normal replay acknowledged the
two events but skipped the reviewed signal with zero signal/proof updates;
public body, evidence, claim ID and version remained identical. The published
item is `openai-astra-terminal-bench-improvement-independent-september-2026`
(signal `518836626da1b6f2`, claim `189d14a62deab113`, version 1).

Live readback also exposed a cached draft hiding the newly published proof page,
with streamed not-found responses retained by the web detail cache. Nonpublished
API detail responses now prohibit shared caching, and individual web proof pages
bypass the custom HTML/RSC cache. Published API reads and listing caches remain
available. Focused regressions cover draft-to-published visibility and detail
cache exclusion. Deployment and browser acceptance of these final cache repairs
are tracked separately.

Web navigation now acknowledges primary-link clicks immediately and streams a
shared loading view before destination data resolves. The navigation remains
available, loading status is announced accessibly, and reduced-motion settings
are respected. Automatic prefetch is enabled for the three main destinations;
dynamic destinations prefetch their loading boundary, while footer and support
links avoid speculative prefetch. Click feedback also works when prefetch has
not arrived. A production-build browser check held both Signals API responses:
click feedback appeared in 17 ms and the destination loading view in 26 ms;
releasing the requests rendered Signals normally. The focused navigation suite
covers the current three destinations, delayed responses, keyboard activation and
back navigation. This repairs navigation feedback, not useful-edition acceptance.

Production probes also identified stale route fragments from a previous Next
build, which forced full-document reloads. The Worker now namespaces both HTML
and RSC edge entries with the generated OpenNext BUILD_ID; deployment fails if
that ID is missing or malformed. Existing streaming, cache lifetimes, and
operator cache bypasses are preserved.

Issuer announcement discovery now recognizes same-origin OpenAI `/index/`
articles, which the generic press-release path matcher omitted. HTTPS, the
three-link retrieval limit, explicit publication metadata and body requirements
remain unchanged. Focused discovery tests cover the fix. Direct OpenAI fetches
returned HTTP 403 during verification, so successful collection and publication
remain unverified; this change does not qualify a new edition.

Ingestion now counts a remote draft only when the sync API acknowledges one
upsert with no failed or skipped records. Protected replay no-ops produce no
success path or local fallback. Failed or malformed acknowledgements and
transport failures count as delivery errors, including in mixed-success runs;
the pipeline and backfill CLIs exit 4. Undelivered candidates go to unique files
under `signal-recovery/`, separate from published signal history. The five
GitHub Actions ingestion/backfill workflows retain those files for 14 days.
Entity, batch, thematic and backfill counts exclude recovery files. This
corrects completion reporting; it does not establish a useful edition or change
publication eligibility.

The API ingestion repair preserves reviewed signals and claims on replay. Draft
content, evidence, extracted claims, timelines and discovered entities are now
written in one guarded D1 transaction. A reviewer who publishes before that
transaction prevents every write; a failed proof write rolls the whole candidate
back and returns a failure response. The real-schema SQLite route suite covers
all protected statuses, changed claim tuples, draft refreshes, append-only
corrections, rollback and the publication race. All 13 focused cases, 387 API
tests and the complete repository quality gate pass. Commit
`246d12112507d09de04f871e183584128c5f5c04` passed CI 34539927335 and API
deployment 34540207476, including production smoke checks. Cloudflare deployment
`68b8c650-f1a0-4913-893b-0d39fe7fa2d0` serves version
`51c1f636-f3fe-4b28-bbf5-f0ddf3e0b2a1`, tagged with that commit, at 100%.

The operator markdown importer (`scripts/sync-signals.ts`) now emits guarded
upserts instead of replacement SQL. Its actual generated statements passed
real-schema SQLite tests for draft refresh, all reviewed statuses, reviewed
claims, correction replay and failure rollback. The complete quality gate also
passes with this second repair. No bulk production markdown import was run.
Markdown-import commit `2730cdb478a9e6465d44e00c976cc8a7aa12a71b` passed
hosted CI 34540378805. Full ingestion 34537916675 completed successfully:
4,438 events were acknowledged with zero unacknowledged events; 887 exact
duplicates collapsed. Thirty clusters reached generation, seven generation
requests ran, and one returned invalid output. The one generated candidate was
withheld for missing proof and a single provider; zero drafts resulted. Related
evidence lookup and story matching had no failures. This proves ingestion
completion, not a useful edition or post-fix replay (no draft reached sync).
That run did not qualify useful daily output under issue 133. Fetch run:
`99491cd4ef5b4de9`.

Previous September 9 qualification:

API release c4752fa4 is verified at 100% traffic after deployment 34385140654
passed its health, daily dump, Brief and MCP smoke checks. The summary storage
repair is live; useful-edition acceptance remains open.
[Release receipt](docs/operations/2026-09-09-community-summary-release.json).

Latest consumer verification: replay 34383136925 on gateway source bcb190a9
completed with partial inference recovery. One story comparison succeeded; three
failed with HTTP 502 after two attempts each. The matched GlobalFoundries group
contained copied issuer text; generation completed with an empty signals array.
No candidate or draft resulted. Correct withholding is verified, useful output
is not. Further evidence retrieval and provider reliability remain under #133.
[Replay receipt](docs/operations/2026-09-09-degraded-routing-consumer-replay.json).

Community storage repair merged in PR #177 after hosted CI: the generator stores normalized camelCase
summaries, but read normalization only accepted snake_case fields and returned
null for the stored object. Normalization now accepts its canonical output as
well as legacy payloads. A JSON storage/read regression reproduces the loss and
verifies preservation of trend, action, discussions and source IDs. This does
not grant provenance or publication eligibility; source-ID validation, source
links and independently supported community claims remain within #133.

At the September 9 checkpoint, no useful evidence-qualified edition had been
demonstrated. Existing issue #133 owns synthesis, independent support,
and opportunity/trend provenance; the repairs below are not separate open tasks.

Merged pipeline repairs (PRs #165–#176):

- Source-document writes preserve stored IDs; migration 0029 restores the
  intended non-unique raw-hash index. Hosted runs now acknowledge all events.
  See the [identity release](docs/operations/2026-09-09-document-identity-release.json),
  [identity replay](docs/operations/2026-09-09-ir-identity-replay.json),
  [identity repair](docs/operations/2026-09-09-document-identity-repair.json),
  [index drift](docs/operations/2026-09-09-source-document-index-drift.json),
  [index repair](docs/operations/2026-09-09-source-document-index-repair.json), and
  [post-repair replay](docs/operations/2026-09-09-ir-index-repair-replay.json).
- Retained article lookup ranks title relevance before its 50-row limit.
  Audited same-event matching selects exact retained passage IDs; grouping
  grants no publication evidence. Event writes use bounded idempotent retries.
  See the [initial matcher replay](docs/operations/2026-09-09-story-match-replay.json),
  [passage matcher replay](docs/operations/2026-09-09-passage-match-replay.json),
  [ranking probe](docs/operations/2026-09-09-retained-ranking-probe.json), and
  [ranking release](docs/operations/2026-09-09-retained-ranking-release.json).
  API source `f20c79589c925db18abdeafeecc8ee4c6baf025a` was verified at 100%
  traffic by deployment 34371448730. Subsequent repairs are Python ingestion code.
- Complete matcher outages now fail the workflow and retain safe status/attempt
  audits. Free AI upstream missing-model fallback was separately repaired and
  released. See the [ranking replay](docs/operations/2026-09-09-retained-ranking-replay.json),
  [outage diagnostic](docs/operations/2026-09-09-matcher-outage-diagnostic.json), and
  [gateway recovery](docs/operations/2026-09-09-gateway-recovery-replay.json).
- Copied article text shares one proof origin even when the model assigns
  different IDs. Both generation paths omit copied prompt inputs and require
  independent support at every confidence level. Uncopied text does not
  automatically establish independence.
  [Copy probe](docs/operations/2026-09-09-copied-origin-probe.json).
- Article generation requests 8000 completion tokens from the first attempt;
  story matching retains its 2000-token default. Truncated output is rejected,
  attempts remain bounded, and requested limits are audited. Replay 34378740787
  generated two complete candidates (finish_reason=stop), both correctly rejected
  for a single evidentiary origin. Zero drafts resulted.
  [Complete-generation receipt](docs/operations/2026-09-09-complete-generation-replay.json).
- PR #176 passed hosted CI and merged as
  `687496fce2773524bdeb0882f14ec8f0681c7b05`. Unavailable read-only evidence
  lookups retry once with the identical title; valid empty results do not retry,
  and exhausted failures remain distinct. This follows replay 34380010961,
  where four TLS/reset failures prevented all comparison and generation despite
  a green workflow. [Transport receipt](docs/operations/2026-09-09-evidence-lookup-transport.json).

Current verification: replay 34381655339 failed correctly after a complete model
comparison outage. All 221 events were acknowledged and all 12 evidence lookups
succeeded; live lookup retry recovery itself was not exercised. Four comparisons
exhausted two attempts each: one HTTP 429 and three HTTP 502. No synthesis or
draft resulted. Merged-main CI 34381650811 passed. The next action is gateway/
provider availability diagnosis before another replay. Hosted grounded-output
acceptance remains pending; source volume and transport fixes do not qualify the
Brief. [Latest replay receipt](docs/operations/2026-09-09-lookup-recovery-replay.json).

IR run 34363288917 completed with 221 events, 199 acknowledged, 22 unacknowledged,
and zero drafts. D1 independently confirms all three ASML releases with their
original publication dates, text, and issuer-announcement metadata.
[Retention receipt](docs/operations/2026-09-09-ir-retention-terminal.json).

The merged IR retrieval change follows up to three same-origin release links
and emits only explicitly dated, recent articles with retained text. Index
snapshots are discovery-only and cannot seed signal generation. A live ASML
probe produced three September 8 announcements (3,399–3,836 characters each);
Xanadu root produced none. This improves primary inputs but is not a published
edition or independent-corroboration receipt.

A read-only primary retrieval probe found HPCwire returns 403 while the issuer
release returns 200 and 9,923 extracted characters. Existing discovery supplied
only the blocked secondary page; manual search found the readable original.
Primary-source discovery is a demonstrated gap, not an extractor failure here.
The release alone still lacks independent corroboration.
[Probe receipt](docs/operations/2026-09-09-primary-retrieval-probe.json).

PR #163 merged after green CI: retained CVE-2026-82282 describes Atlantis but
`nvd:github` assigned it to GitHub from the search keyword. The adapter now
requires an affected GitHub CPE before assigning GITHUB, retains unresolved
records with source-derived titles, and prevents later gazetteer reassignment.
Other NVD vendor mappings are not covered by this fix. Existing issue #133
owns runtime qualification; historical stored rows have not been rewritten.

- API source `42ba39d3b001ac6985af8d8ed7c01ef442a96864` is deployed at
  100% traffic by run 34359719365. Ordinary and cache-busted global/South Asia
  responses withhold unsupported seeded ideas and remain pending. Cached and
  protected-history route regressions pass without changing stored snapshots.
  [Live receipt](docs/operations/2026-09-09-brief-gate-release.json).
- Useful-edition acceptance remains open in #133. Opportunity/trend builders
  still lack qualifying claim provenance. Source collection and successful
  generation calls do not establish a usable Brief.
- PR #158 repaired event acknowledgements, unknown-entity persistence, and
  malformed generation bodies. HKEX run 34356380335 acknowledged 24/24 events;
  D1 confirms all nine previously absent events. It generated no candidates.
  [Release receipt](docs/operations/2026-09-09-ingest-repair-release.json) and
  [earlier failed funnel](docs/operations/2026-09-09-coherent-ingest-verification.json).
- Full ingest 34356640737 finished: 4,343 events, 4,341 acknowledged, two
  unacknowledged; nine generation requests, one server error, seven candidates,
  all seven rejected for single-provider proof. Zero drafts and no publisher.
  [Terminal receipt](docs/operations/2026-09-09-full-ingest-terminal.json).
- PR #162 is merged after green CI and all 461 local Python tests. It fixes
  distinct CVEs merging at title overlap 0.6, including generic-headline
  bridges, while retaining same-CVE reports. It was not in the completed run;
  useful-edition acceptance remains open.
- PR #161 is merged after green Linux CI. The resolver now requires Linux
  x86_64 artifacts, excluding the incompatible multidict 6.8.0 release that
  broke documentation-head CI 34359986362. No production dependency was added.

September 9 thematic repair: whole-theme buckets no longer produce deterministic
corroboration or directional prose. Discovery requires an explicit named
data-center project, location and compatible event type within 72 hours;
conflicting sites cannot merge through a headline omitting its site number.
English headline anchors are conservative: unknown names/locations stay research
inputs, and these anchors are not semantic proof. Each eligible story now uses
the existing semantic generator with at most six unique source items, followed
by the ordinary independent-origin proof gate. The five-attempt ceiling includes
rejected candidates. Production-citation regression and independently worded
positive fixtures pass; live generation/publication remains unqualified in #133.

September 9 semantic-review repair: legacy drafts now supply the AI judge with
bounded retained source excerpts, explicitly distinguished from full documents.
Missing text cannot receive verified alignment, duplicate assessments cannot
satisfy the two-source floor, and an evidence lookup outage leaves the draft
unchanged with a failed run. Existing structured receipt handling is unchanged.
This is source/test evidence only; no publisher run has qualified the repair.
The subsequent thematic repair and live qualification remain in issue #133.

September 9 archive refresh safety: a same-day partial refresh could overwrite
payloads referenced by the previous complete pointer. Source now isolates each
Actions run/attempt, publishes latest only after complete verification, validates
finite consumer timestamps, and makes bucket preflight read-only. Authorized
redaction selects exact archive identity and serializes with refresh; legacy date
partitions remain supported. Mocked workflow/storage tests preserve the previous
complete payload and newer same-day pointers. Archive34338300121 subsequently
completed all 99 communities; ingestion34341530766 persisted 4,419 events but
produced no useful edition. Its sole thematic draft mixed unrelated stories and
was not published. No real redaction ran. Ingestion/publication remain in #133.
[Runbook and evidence](docs/operations/runbooks/reddit-archive.md).

September 9 candidate audit: scheduled ingestion persisted 4,204 events and
sent 30 stories to generation; six candidates became one proof-admitted draft.
The sole earthquake candidate exposed a deterministic routing defect: geographic
`96 km NNE of` text matched Nano Nuclear Energy. Matching now excludes that
specific bearing context while preserving explicit ticker/company references
and raw evidence. This is source-only verification, not a useful Brief or a
recovered generation run. [Funnel, reproduction and limits](docs/operations/2026-09-09-candidate-attribution.md).

September 9 release acceptance: exact main `66c7731f` passed CI and all six
release gates. Web Worker `64ab0938-d7a2-4894-b5c9-c08df14524d6` is verified at
100% traffic with the full SHA tag. Brief, Signals, Sources and Track Record
return 200 with their expected headings. Sources had a confirmed 30px mobile
page overflow; its identifier now flexes around badges/counts while desktop
width stays fixed. Built-page checks pass at 320, 390 and 1440px. The existing
publisher retry `34321907153` exhausted two HTTP 502 judge attempts, published
nothing and correctly reported one operational error. The useful daily Brief
and shared gateway recovery remain unqualified under #133 and Free AI #65.

September 9 publisher recovery source: run `34307420151` had a configured
judge, but its provider returned HTTP 400 for failed JSON generation. The
publisher called this unavailable AI, killed its sole draft and reported zero
errors. The source now retries eligible transport/generation failures once
with unchanged structured-output and evidence rules, bounds each request,
redacts provider error details, and counts exhausted judge failures as
operational errors. Missing-key/dry-run behavior and deterministic editorial
decisions remain unchanged. Synthetic real-CLI tests cover recovery, exhausted
failure, authentication rejection, missing configuration and deterministic
rejection. This is source verification, not a recovered published Brief;
release and scheduled acceptance remain in #133.


September 8 Track Record correction: the small-sample warning now uses hits
plus misses, not pending scoring rows. The page shows total/pending counts and
labels the stored non-backfill cohort without claiming independently verified
forward predictions. API failures render unavailable instead of empty counts.
Historical outcomes remain unchanged. Source checks pass; publication and
historical scoring provenance qualification are tracked in issue #133.

Review-sample qualification web release: review-only app-store citations now
render as a deduplicated review sample, with no verified adoption/satisfaction
trend. Original generated narrative and stored confidence/quality score remain
inspectable as hypotheses/diagnostics; original sources are preserved. Detail,
cards, embeds and feeds share this presentation, and the web corpus policy
withholds Article indexing. Actual local desktop/mobile rendering, 30 test
suites, typecheck and OpenNext build passed. Source `ddefa8dd` is live on web
Worker version 405 at 100% traffic after exact CI `34133353634`; ordinary
desktop/mobile, list/embed/feed and previously stale SIN cache checks pass. API/MCP/Daily Brief semantic consistency, mixed-source
claims and real confidence calibration remain open in #133; the product is
not qualified for sharing. [Evidence and release boundary](docs/operations/2026-09-07-review-sample-qualification.md).

September 7 market cron qualification: run `34101952108` persisted 391 events
but its only AI generation request failed; exit code 3 correctly signalled a
generation outage. The cause is not identifiable from that run's bounded logs.
Source now carries safe failure-category counts into the run summary and outage
annotation; mocked pipeline/CLI tests preserve failure semantics. No production
rerun, provider configuration change, deployment or publication was performed.
Recovery and existing quality/freshness acceptance remain in issue #133.

## Why/What

**Thesis:** One product — a synthesized **Daily Brief** from many noisy public sources across technology, startups, and finance. Global by default; region is a free filter. The public edition has three evidence-qualified categories: (1) markets and companies, (2) business opportunities, and (3) behavior and culture. `/` is the non-personalized default; Signals provide the proof and chronology, and Track Record provides the outcome history. Free; no billing.

**In scope:** Daily Brief (`/` `/brief`), chronological Signals and proof pages, and Track Record are the reader product. Sources and methodology verify the reporting. Company Universe, Markets context, Communities input, Entities, Sectors, Convergence, the Unmapped gazetteer, source ingest, and operator review/admin remain supporting machinery rather than peer product surfaces.

**Out / parked:** standalone Ideas, Opportunities, Teardowns, Featured, Personal Brief, weekly digest and cadenced publication pages; Agent Eval and Domains public surfaces; Lab UI; standalone equities, communities, and connected-brand products; broad source expansion without quality gates; paid tiers; Knowledgebase integration/dependency. High Signal's current evidence is already queryable through its Git signal store and D1 APIs; revisit only for a concrete retrieval use case those stores cannot serve.

## Dependencies

### External

- **Auth:** none for readers — the product is fully public. Cloudflare Access
  protects the bounded operator paths with the reusable `Allow Sarthak only`
  policy, and the web Worker verifies the Access JWT again before the admin
  proxy injects `ADMIN_TOKEN`. The dedicated High Signal Infisical project is
  the production secret source of truth. See ADR-014 and the Access runbook.
- **Deploy:** Cloudflare Workers — `high-signal-web`, `high-signal-api`, D1 `high-signal-db`; annotation runs in-process.
- **Email:** Cloudflare `send_email` binding (`SEND_EMAIL`) for brief delivery (plan 0009).
- **AI:** OpenAI-compatible endpoint via `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `HIGH_SIGNAL_AI_API_KEY`.
- **Ingest sources:** SEC EDGAR, HKEX, yfinance, Polymarket/Manifold/Kalshi/Metaculus, GDELT, RSS, Guardian, FRED, Semantic Scholar, Bluesky, Podcast Index, NVD, CISA KEV, and other adapters (see ingest pipeline). The generated catalog contains 55 source families; current stored-row and adapter-run status comes from `/data/sources` rather than a hard-coded snapshot here.
- **Optional source keys:** Guardian, SAM, Companies House, Metaculus, Bluesky, Podcast Index, FRED, Semantic Scholar, Etherscan, Token Unlocks, Artificial Analysis, OpenRouter, Libraries.io, Replicate.
- **Active source keys (set in GitHub Secrets):** `EIA_API_KEY`, `OPENSTATES_API_KEY`, `FDA_API_KEY`, `CONGRESS_API_KEY`, `FEC_API_KEY`, `BEA_API_KEY`, `CENSUS_API_KEY`, `LDA_API_KEY`, `USDA_NASS_API_KEY`, `REGULATIONS_GOV_API_KEY` — all via a single api.data.gov key (registered autonomously via AgentMail + Playwright).
- **Manual backfill escape hatch:** `python/ingest/modal_app.py` via `modal run`;
  it has no schedule or web trigger.
- **Env (representative):** `SEC_USER_AGENT`, `EMAIL_FROM`, `API_BASE` (brief delivery).

### Internal fleet

- **drank:** Parked Web Authority data adapter via public GitHub JSON + `pnpm drank:sync`; no public High Signal surface.
- **starboard / researchPapers:** Cross-repo ingest adapters referenced from README pipeline list.
- **Fleet AI visibility package:** High Signal consumes the reviewed
  `@saas-maker/ai-visibility` packed artifact while retaining ownership of its
  providers, D1 data, auth, schedules, routes, Daily Brief, reports, and UI.
- **SaaS Maker:** Personal command brief scripts sync tasks via `pnpm personal:brief sync-tasks --apply`.

- The September 7 consumer repair is released: the public two-day Brief signal
  section reads the published ledger by IST day, including signals published
  after snapshot composition. Failed reads remain unavailable; JSON feed errors
  return 503. The shared connector preserves all four installed method names.
  Daily freshness validation now also checks Brief/feed/MCP membership and
  installed-tool calls. Recovery ingest and publication/freshness validation
  passed; the one new draft was rejected by the existing editorial gate.
  See the [incident receipt](docs/operations/2026-09-07-publication-incident.md)
  for deployment, validation, and the separate native-ingestion investigation.
- Next.js web app and Cloudflare Worker API monorepo are in place.
- Digg attention snapshots, Daily Brief overlays, the simplified daily/evidence
  API, and guarded public API edge caching are live. Migration `0021` is applied;
  the 30-minute collector has populated all five documented feeds; API and web
  deployment smokes passed; cold-to-warm probes returned `API-MISS` then
  `API-HIT` for both `/data/daily` and `/brief/daily`.
- MTS Situations is live as a second derived-attention source. Migration `0028`
  is applied, the API and web Workers run release `359b1e3` at 100% traffic, and
  the first collector stored 50 compact situations plus 50 snapshots and linked
  three to existing signals. All six immediate investigations were correctly
  withheld for insufficient independent evidence. Public source output contains
  titles and links but no retained MTS descriptions or post text; production
  probes returned Cloudflare `MISS` then `HIT` for `/data/sources` and
  `/data/daily`. The Cloudflare dispatcher includes `cron-mts.yml` in every
  half-hour slot alongside Digg.
- Reliability hardening for issue #133 is deployed: the IST pipeline is 08:00
  ingest → 09:00 publish → 09:30
  freshness validation → 10:00 delivery; material Digg crossings trigger
  immediate original-source verification with latency receipts; one shared
  `publishability()` gate rejects future dates, prediction-only evidence,
  contradictions, impossible directions, and same-event direction conflicts;
  claim corroboration records normalized tuples and evidentiary origins; and
  observed events are stored separately from direct, supply-chain, and business
  inference fields. Migrations `0022` and `0023` are applied; API and web are
  deployed from `c228760` at 100% traffic. Production cache probes confirmed an
  API cold `MISS` followed by `HIT`, and a web cold `MISS` followed by `HIT`.
  The same release fixed the public `/signals` query's D1 parameter overflow;
  it now returns HTTP 200. The 2026-08-25 retry correctly killed all 42 weak or
  unsupported candidates, leaving the current brief empty, and the 09:30
  freshness validator initially failed because the daily dump contained no
  timestamped material evidence. On 2026-08-28, a fresh full ingest produced a
  story-pure Anthropic/Pentagon candidate with verified CNBC primary proof and
  distinct verified Axios corroboration. Auto-publish released it, and the
  current-IST validator passed with evidence five minutes old. That acceptance
  sequence was manually dispatched because GitHub's scheduled ingest did not
  arrive at 08:00 IST. Issue #133 therefore remains open for an on-time
  scheduled sequence and a genuine Digg first-seen-to-verified sample below 90
  minutes; issue #138 is closed from this positive-path receipt.
- The fail-closed Cloudflare workflow dispatcher now owns issue #133's
  timing-critical schedules. The Worker half-hour cron maps the Digg poll and
  08:00/09:00/09:30/10:00 IST stages to GitHub `workflow_dispatch`; migration
  `0024` provides idempotent workflow/time-slot leases and bounded retries.
  Production migration `0024` is applied and the repository-scoped dispatch
  credential is mirrored from High Signal's `prod` Infisical project to the API
  Worker (rotation due 2027-08-28). The five matching native GitHub schedules
  were removed to prevent dual runs. The first production slot acquired one D1
  lease at 15:30:46 UTC, dispatched GitHub one second later, and started the
  exact-SHA Digg workflow another second later; run `33185496156` passed with
  one attempt, no error, and zero duplicate slots. It correctly withheld the
  current rank-one a16z cluster as insufficient evidence, so issue #133 still
  needs tomorrow's full scheduled daily chain and a genuine sub-90-minute Digg
  verified-candidate sample.
- The canonical Reddit archive now uses the same fail-closed scheduler control
  plane: an exact Worker `00:17 UTC` trigger dispatches
  `cron-reddit-archive.yml` with the fixed 24-hour window boundary and full
  GitHub-hosted cohort. Its native GitHub schedule is absent, so delayed provider
  cron delivery cannot create a late or duplicate archive before the 08:00 IST
  ingest.
- Issue #133's remaining live receipts are now owned by a self-retiring GitHub
  acceptance monitor at 05:15 UTC / 10:45 IST. It requires the four
  Cloudflare-dispatched morning workflows to start within ten minutes of their
  intended slots and finish successfully, plus at least one genuine Digg
  verified candidate with a median first-seen-to-verified latency below 90
  minutes. Only then may it comment on and close #133; it disables itself after
  closure. Missing or failed morning runs fail the monitor, while a legitimate
  absence of qualifying Digg evidence remains a green pending state.
- Digg verification queueing now gives never-attempted threshold crossings
  priority over retries, reserves one of six half-hour slots to drain the oldest
  untouched request, recovers `running` work abandoned for 45 minutes, reports
  pending requests older than the 90-minute target, and omits retained article
  bodies from GitHub Actions logs. These controls improve queue freshness and
  observability without allowing Digg to contribute evidence or confidence.
- Ingest coverage is again deterministic and above the 55% CI floor. Fixture-
  driven contract tests exercise all 14 US government API adapters and all
  three AI benchmark adapters without upstream requests; the full ingest suite
  has 386 passing tests at 55.04% branch-aware coverage. The US government
  multiplexer moved from 7% to 86% coverage and AI benchmarks from 12% to 85%.
- Newspaper mode now produces a visible typography change on mobile, and the
  primary Sources navigation opens the data-source audit rather than the signal
  taxonomy. The 2026-08-25 operator-source refresh attempted all 69 configured
  sources and recorded 37 accepted plus 32 explicit no-fresh-item rejections in
  web data commit `204f16f`. The web build now copies the JSONL history into the
  Worker's asset bundle, and the deploy smoke fails if that history is missing.
- Data-directory reliability work for issue #134 and source-cadence work for
  issue #135 shipped in the 2026-08-25 source-layer release. The generated
  55-family catalog now distinguishes 21 Daily Brief sources, 3 context, 14
  weekly, 3 monthly, 5 on-demand, 2 manual, and 7 parked adapters;
  `vc-portfolios` is no longer advertised as a working adapter while its
  implementation is an empty placeholder. The daily `--source all` selector is
  bounded to the 21-source core, with separate context/weekly/monthly schedules.
  `/data/sources` separates stored history, ingestion time, non-future observed
  time, future-effective rows, and per-adapter run outcome; direct source pages
  resolve to the latest stored source day. Representative samples are opt-in,
  and the catalog summary uses a one-hour shared-cache TTL. Isolated D1 smoke
  checks proved 55-family completeness, future-date separation, exact-day data,
  invalid-date rejection, and `API-MISS` → `API-HIT` caching.
  The same cadence pass fixed NVD's rejected timestamp format, ECB/FRED CSV
  newline handling, and future-effective Legistar/OpenStates dates before those
  sources move to weekly collection.
- Operator admin session gates `/review`, `/backtest-workbench`, and community curation.
- Primary nav follows the public reading path: Brief, Signals, and Track Record. `/explore` redirects to the Brief.
- Public/support pages include About, Methodology, Editorial Policy, API docs, Privacy, and Terms.
- The footer separates Read / Verify / Project links. Research indexes and operator tools are not advertised globally; protected operator routes remain directly addressable.
- Removed `@saas-maker/ops`, `@saas-maker/ai`, `@saas-maker/analytics-sdk`, and shared eslint/tsconfig npm deps (2026-06-20). Workers use local `ai-client.ts`; root lint uses Biome.

### Stack & commands

| Layer | Technology | Deploy target |
| --- | --- | --- |
| Web | Next.js 16, Tailwind v4, OpenNext | Cloudflare Worker `high-signal-web` |
| API | Hono, D1 binding | Cloudflare Worker `high-signal-api` |
| DB | Drizzle + D1 (`packages/db`, migrations 0000–0028; remote ledger current) | `high-signal-db` |
| Shared | `@high-signal/shared` types, scorers, composers | — |
| Ingest | Python `uv`, edgartools, yfinance, GLiNER, etc. | GitHub Actions cron + optional Modal |
| Signals store | Git markdown `signals/YYYY-MM-DD/` | Sync scripts → D1 |

```
apps/web          Next.js 16 — brief, lenses, review, settings, legal
workers/api       Hono + D1 — public JSON API, admin ingest hooks, cron delivery
packages/db       Drizzle schema + SQL migrations
packages/shared   Brief contracts, claim provenance, NLP, market and traffic helpers
python/ingest     Daily source adapters → events/entities → signal candidates
signals/          Append-only markdown signal cards
scripts/          D1 seed, sync, snapshots, auto-publish, test harnesses
.github/workflows cron-ingest, cron-score, cron-markets, cron-equities, cron-backtest, cron-publish, cron-validate-brief
```

**Data ownership:** D1 is canonical for signals, evidence, entities, communities, markets, company data, and cited URLs. Git markdown under `signals/` is human-readable source synced into D1. JSON bundles (`equities-snapshot`, `price-context`, `market-refreshes`, `known-tickers`) are derived artifacts from `data/equities-snapshot.jsonl` — not independent market-data sources. Prediction markets (`market_quotes`) are separate from equity prices.

```bash
pnpm install
pnpm dev                    # web :3000 + api :8787
pnpm dev:web | pnpm dev:api
pnpm build | pnpm typecheck | pnpm lint
pnpm test                   # all package + script test suites
pnpm db:migrate:local | pnpm db:migrate:remote
pnpm db:seed:local | pnpm db:seed:remote
pnpm signals:sync:local | pnpm signals:sync:remote
pnpm signals:publish-drafts:* | pnpm signals:auto-publish:*
pnpm market:refresh | pnpm market:snapshot | pnpm price:snapshot
pnpm equities:snapshot | pnpm tickers:bundle | pnpm drank:sync
pnpm ingest:local | pnpm source:diagnose | pnpm source:quality | pnpm ingest:preflight
cd python/ingest && uv sync && uv run python -m high_signal_ingest.pipeline --source all --days 1
wrangler d1 migrations list high-signal-db --remote --config workers/api/wrangler.toml
```

**Deploy workflows:** `.github/workflows/deploy-web.yml`, `deploy-api.yml`. (The former standalone annotation worker was decommissioned; annotation runs in-process via `annotateLightweightNlp`.)

## Timeline

- **2026-09-02 — MTS Situations attention connector released:** Added compact
  half-hourly MTS snapshots, URL/entity matching, original-source verification,
  Daily Brief attention overlays, Sources visibility, and shared attention
  ingestion utilities without allowing MTS to contribute evidence or
  confidence. The first production run completed successfully with 50
  situations, three existing-signal links, and six evidence-gated withholds;
  API/web deployment, 100% Worker traffic, and cache probes passed.

- **2026-09-01 — Dedicated Clarity project released:** Replaced the
  retired shared analytics project with High Signal's own project in both the
  Next application shell and the overlaid Astro landing. PostHog remains
  unchanged. Source audit verification and the production web smoke passed in
  the MTS release.

- **2026-08-28 — Reader-facing Daily Brief simplification released and verified:**
  the homepage now leads with Today and Yesterday, one compact verified-signal
  ledger, real event headlines, separate change/consequence/uncertainty fields,
  primary and corroborating source links, direct proof/history navigation, and
  a concise Daily Brief explanation. The shared parser now recognizes editorial
  heading variants without leaking unrelated sections, headlines truncate on a
  word boundary, footer targets clear the mobile touch-size gate, and the
  retired vitals endpoint no longer receives fallback requests. A single typed
  robots policy preserves public and AI discovery while disallowing bounded
  operator paths. Current-main CI, API/web deployments, public 390/768/1440
  captures, proof navigation, and Cloudflare MISS-to-HIT cache checks passed.

- **2026-08-28 — Daily freshness receipt hardened against attention-only inputs:**
  the public daily dump now computes `evidenceInputCount` and
  `latestEvidenceInputAt` only from material evidence providers. Reddit, Hacker
  News, Techmeme, markets, GDELT, Product Hunt, Lobsters, Google Trends, and
  rejected `news:digg-verification:*` retrievals cannot make the reader-facing
  freshness gate pass. A live off-cycle audit caught the prior false green:
  production now reports 14:44 UTC as the newest material input rather than an
  unrelated rejected Digg retrieval at 18:07 UTC, and the validator correctly
  fails once that evidence is over two hours old. The next scheduled 08:00 →
  09:00 → 09:30 → 10:00 IST chain remains the acceptance run tracked in issue
  #133.

- **2026-08-28 — Canonical Reddit archive activated for High Signal and sibling products:**
  release `68a9b4c` reduced the reviewed roster to 99 communities, removed the
  remaining consumer-PC community, and made one private R2 collection the
  scheduled production source instead of running a second Reddit scrape in the
  main ingest. The versioned v2 partition stores Zstd-22 posts, relevant comment
  trees, a subreddit index, manifest, and a bounded `events.jsonl.zst` consumer
  export; `reddit/v2/latest.json` advances only after a complete full-roster run
  and byte-for-byte remote verification. The first full run completed 99/99
  communities with 2,605 posts, 50,270 comments observed, 31,569 retained, zero
  retries, and 1,140 qualified attention events. All compressed data streams
  totalled 5,381,724 bytes. Current-main CI passed, and a production Reddit-only
  ingest downloaded and hash-verified that exact export, persisted all 1,140
  events, produced zero Reddit-only signals, and finished with zero errors. An
  independent Infisical-backed consumer read also retrieved the shared
  `latest.json` pointer using the dedicated least-privilege R2 token.

- **2026-08-28 — Reddit archive recovery and removal controls completed:** the
  collector now persists a stable half-open window watermark, global stable-ID
  deduplication totals, decoded per-community line/byte ranges, and resumable
  Actions artifacts. A recovery run reuses complete communities and recollects
  only partial/failed ones on the original window. The operator-only redaction
  workflow rewrites explicitly named posts/comments, removes affected derived
  events, rebuilds hashes/indexes and conditionally advances the current
  pointer. The independent verifier reconciled the live 99-community partition:
  2,605 unique posts, 31,569 unique retained comments and 1,140 unique events;
  a no-fetch recovery reused all 99 communities and preserved those counts.
  Manual cohort canaries now write to a run-specific R2 prefix, so they cannot
  overwrite a canonical full-roster date partition beneath the latest pointer.
  Reddit Insights independently hash-verified the live event object, imported
  all 1,140 events across 82 represented communities, and generated a
  source-linked `r/technology` sample render without copying the raw archive.

- **2026-08-28 — Daily Reddit R2 archive canary verified end to end:** the
  scheduled archive workflow was qualified at 00:17 UTC (05:47 IST) against the
  then-planned 200-community roster. A live 10-community GitHub-hosted canary
  completed all communities with 497 posts and 11,720 comments in 455 API
  requests, with zero retries, unresolved comment continuations, or partial
  communities. Zstandard level 22 compressed the post and comment streams to
  1,223,089 bytes. GitHub Actions uploaded both streams and the manifest to the
  private `high-signal-reddit-archive` R2 bucket, downloaded the remote manifest,
  and passed a byte-for-byte comparison. The later 99-community full-run receipt
  above supersedes this rollout estimate.

- **2026-08-28 — Digg verification now fails closed on semantic mismatch:**
  threshold crossings are queued newest-first with rank, velocity, and distinct
  voices as tie-breakers, then matched against retained High Signal evidence
  before bounded GDELT discovery. Publisher retrieval uses HTML negotiation and
  transport retries, but GDELT, Digg, Reddit, Hacker News, and other social or
  attention hosts never count as proof. Broad discovery matches now require
  strong title agreement, redirected social URLs are rejected, and the Digg
  path cannot turn a deterministic review fallback into a verified candidate.
  A live audit caught and killed one draft that paired an unrelated CNBC story
  with its Reddit repost; the hardened rerun withheld all three tested clusters
  as insufficient evidence and created no replacement draft. Scheduled Digg
  verification now has the configured proof-judge credentials and balances
  fresh requests with the active feed leader instead of stale historical rank
  leaders. API release `c708b07` passed CI, deployment smoke, and a live run
  that selected the current Microduck rank leader and correctly withheld it for
  insufficient independent evidence.

- **2026-08-28 — Proof-first extraction cleared production acceptance:** a
  one-day full ingest fetched 1,268 events, collapsed 99 exact duplicates, and
  persisted one idempotent Anthropic/Pentagon candidate. Its normalized claim
  ledger has a verified CNBC primary origin and a distinct verified Axios
  corroborating origin, with no unusable support. The shared gate published the
  signal, the public daily dump exposes one signal plus two evidence events,
  the proof page resolves, and the current-IST validation passed with newest
  material evidence five minutes old. Issue #138 is closed.

- **2026-08-27 — Signal-only homepage and cost-safe agent delivery released:**
  the homepage now renders only evidence-qualified Today or Yesterday signals,
  with every card opening its proof page. Digg remains an internal attention
  and source-discovery input; its cluster feed, summaries, and attention-gap
  sections are no longer rendered as reader-facing signals. Agent discovery
  now publishes a stable MCP Server Card, Agent Skills and ARD manifests while
  preserving the three-tool read-only MCP contract. Anonymous API GETs enter a
  cached `PublicApi` entrypoint before Worker execution, while the uncached
  default gateway excludes cookies, authorization, admin, health, mutations,
  errors, and `Set-Cookie` responses. The Cloudflare zone now respects origin
  cache headers instead of overriding the API's one-minute browser TTL.

- **2026-08-26 — Public MCP released:** the API
  Worker now has a stateless Streamable HTTP endpoint at `/mcp` with exactly
  three stable read-only tools: Daily Brief for Today/Yesterday, one signal with
  complete proofs, and the canonical daily dump. Tool reads reuse the existing
  in-process Hono routes and Cloudflare Cache API, preserve the public history
  boundary, and include schema/freshness metadata. No Durable Object, database
  migration, authentication, user state, or second data path was added.

- **2026-08-26 — Public product cleanup released:**
  Company Universe remains first-class. Explore and the footer now follow the
  core Brief → Signals/proofs → Sources → Company Universe → Track Record path.
  Standalone Ideas, Opportunities, Teardowns, Featured, Personal Brief, Daily
  cockpit/history/tasks/source diagnostics, weekly digest, cadenced publication,
  Agent Eval, Domains, and Lab web routes were removed. Community curation
  remains an operator input, supported opportunities remain inside the Daily
  Brief, signal RSS remains public, and Review remains footer-only behind
  Cloudflare Access. API and web deployment smokes passed, and both Cloudflare
  Workers serve the release at 100% traffic.

- **2026-08-26 — Public reading hierarchy released:** the homepage now
  exposes Today and Yesterday directly; older Daily Briefs live in the
  chronological Signals surface rather than a separate archive. Older brief
  and signal-proof pages require a server-validated Turnstile check and a
  12-hour HTTP-only grant, while public signal APIs default to the same bounded
  two-day window. Brief signals continue to open canonical proof pages, which
  now surface observed event, direct impact, supply-chain impact, business
  inference, inference strength, claim roles, and source data when present.
  `/data` is now the Sources directory only, with every configured family and
  its latest retained rows; hit-rate remains under Track Record. Primary
  navigation is Brief, Signals, Sources, and Track Record.

- **2026-08-27 — Daily publication reliability hardened in source:** daily
  dates and dump windows now share the IST operator-day boundary; global D2C
  rotation excludes niches without collected citations; recoverable literal
  control characters in free-model JSON no longer discard structured proofs;
  and the ingest path refuses to emit a generated draft without two aligned,
  independently identified origins. `cron-publish` now requests an
  authenticated brief rebuild immediately after judging and runs the same
  public non-empty/freshness check as the 09:30 validator, so a green publish
  run proves the reader-facing edition instead of merely proving that the
  draft queue was processed. Live acceptance remains tracked in issue #131.

- **2026-08-26 — Proof-bearing signal generation completed in source:** entity
  buckets are now split into deterministic stories before generation, and
  single-origin stories remain retained as events without becoming drafts.
  Generated claims carry normalized event/amount/date fields plus per-citation
  document keys, semantic alignment, origin IDs, roles, and supported claim
  fields through Markdown, local D1 sync, and the admin sync API. The claim
  ledger only credits an origin as verified when its retained source document
  resolves and the citation is aligned primary/corroboration evidence; brief
  ranking now prefers verified independent origins and quality over direction.
  The first live replay exposed structured proofs being lost when model prose
  omitted their long URLs. Generation now retains only positively aligned proof
  URLs that exactly match supplied events and renders any missing links in a
  deterministic Proofs section; hallucinated or unaligned URLs remain excluded.
  The same replay exposed the free-AI gateway rejecting model output in JSON
  mode and a batch prompt that asked for an array under a JSON-object contract.
  Batch output now uses a `signals` object and gateway JSON-validation failures
  receive one bounded retry without response-format enforcement before the
  publication gates take over. When an AI reviewer is configured, a model
  rejection or exhausted provider call now retains the underlying events but
  cannot manufacture a generic fallback signal; deterministic fallback drafts
  remain available only for explicitly keyless/local review runs.
  Release and live acceptance receipts are tracked in issue #138; issue #133
  still requires live freshness acceptance before closure.

- **2026-08-26 — Scheduled-data credential boundary released:** the convergence
  backtest and D2C snapshot jobs now use bounded, operator-authenticated API
  routes instead of direct Cloudflare account/D1 access. Manual runs
  `32900065496` and `32900065523` completed end-to-end; D2C persisted 20 niches
  and 20 agent-visibility entries without a Cloudflare account token. Live-read
  verification then exposed legacy millisecond values in Drizzle timestamp
  columns; sync now writes epoch seconds, rejects millisecond input, and removes
  only impossible post-2100 legacy rows before idempotent replacement.

- **2026-08-25 — Daily freshness, Digg verification, and publication semantics
  released:** moved the operator-day
  sequence to 08:00/09:00/09:30/10:00 IST and added a public validator for the
  IST edition date plus a two-hour evidence ceiling. Digg rank ≤20, velocity ≥5,
  or three contributors now creates a durable verification request; the same
  collector run searches for semantically matching original publisher pages,
  retains the documents, and emits only an evidence-gated draft. A shared
  `publishability()` policy now backs signal APIs, the Daily Brief, admin
  publishing, and auto-publish. Claims carry entity/event/amount/date/direction
  tuples plus semantic alignment and originating-evidence IDs, so syndicated
  repeats can share one origin. Signal records now separate observed event,
  direct impact, supply-chain impact, business inference, strength, and the URLs
  supporting that inference. Migrations `0022` and `0023` are applied to
  production; API and web release workflows and deployment smokes passed from
  `c228760`, and direct Worker status showed that version at 100% traffic. A
  targeted same-day retry evaluated 42 candidates and published none: the
  candidates were prediction-only, single-origin, conflated, irrelevant, or
  otherwise below the shared gate. The freshness validator then failed because
  the daily dump had no qualifying timestamped evidence, so issue #133 remains
  open even though the release machinery and fail-closed behavior are working.

- **2026-08-23 — Corroboration was decided by an independent-publisher
  test:** `buildHistoricalClaimBackfill` promotes the first later evidence link
  to `corroboration` when it clears `isIndependentCorroboration` — a different
  publisher host from the primary, HTTP(S), and not one of the four
  prediction-market domains. Same-host links, market links and non-citations
  stay `context`, and only one link is promoted so the count reflects a decision
  rather than a source tally. Promoted links record
  `basis: 'independent_publisher'` on their timeline event, because this asserts
  source independence and not a read-and-confirmed semantic match; a judge that
  reads the text, or an operator demotion, can still override. This unblocks the
  deadlock that kept the brief empty: the backfill previously assigned only
  `primary` + `context` while the per-item gate required
  `corroborationCount >= 1`, so no backfilled claim could publish. The gate
  itself is unchanged. `POST /admin/claims/backfill` still has to be run per
  signal against the 3,038-row signal table to populate `claim_records`.
  **Superseded 2026-08-25:** host diversity no longer promotes corroboration;
  semantic alignment and distinct originating-evidence IDs are mandatory.

- **2026-08-22 — Twelve-day silent brief outage diagnosed; publish gate now
  withholds items, not editions:** the global edition published nothing from
  2026-08-11 to 2026-08-22 and rendered as "no qualifying items", which reads as
  a quiet day rather than an outage. Cause: `buildBriefEditionReceipt` is
  all-or-nothing (`publishable = issues.length === 0`), so one failing item
  silenced the edition, `precomputeBriefSnapshots` wrote no row at
  `console.warn`, and `/brief/daily` 404'd. `pruneUnpublishableBriefItems` now
  withholds failing items at full gate strength while publishing the rest;
  section-level failures (fixture content, unavailable category) stay fatal, and
  a category emptied by pruning records `items_withheld_by_publish_gate` so
  "withheld" stays distinguishable from "found nothing". Rejections log at
  `console.error`, and `scripts/verify-daily-brief.mjs` fails `cron-validate-brief`
  when a reader would get an empty brief. **Still empty in production:**
  `claim_records` and `claim_evidence_links` hold 0 rows against 3,038 signals,
  so every stock item is dropped for want of provenance. `POST
  /admin/claims/backfill` populates them per signal, but
  `buildHistoricalClaimBackfill` assigns roles `primary` + `context` and never
  `corroboration`, while the per-item gate requires `corroborationCount >= 1` —
  so backfilled claims still cannot publish. Promoting a second aligned source
  (operator review or an automated independence judge) is the open decision.
- **2026-08-22 — Cloudflare Access operator gate released:** replaced the
  password-session implementation with
  cryptographically verified Access JWTs, made `CF_Authorization` a shared-cache
  bypass, disabled both Workers' `workers.dev` and preview hostnames in tracked
  config, and moved the public API to `api.highsignal.app`. The `High Signal
  Operator` Access application protects four bounded path families with the
  reusable operator-only policy and a 12-hour session; the Worker tracks the
  public AUD/team identifiers and validates the origin assertion. ADR-014 and
  the Access runbook are current. The dedicated Infisical project now owns the
  production API/source/AI values, `ADMIN_TOKEN` was rotated across both
  Workers, GitHub Actions, and Modal, and the obsolete password/session/Clerk
  Worker secrets were removed. A bounded Modal replay persisted production
  audit row `b9bb1c6d00e7d9dd` with zero errors.

- **2026-08-22 — Per-user surface removed; one public product, one operator gate
  (shipped and deployed):** deleted Mentions, Watchlists, email brief delivery,
  and saved Agent Eval history, and removed Clerk entirely. Every readable
  surface is now anonymous and cacheable; the only gate is a single operator
  session (password → signed httpOnly cookie) fronting the `/api/admin` proxy,
  which injects `ADMIN_TOKEN` server-side so it never reaches the browser.
  Migration `0020` drops 18 tables. Kept: the community lens (its
  `tracked_communities` registry is operator curation the public brief's
  Behavior & Culture section reads, so its CRUD moved behind `ADMIN_TOKEN` in
  `routes/admin.ts`), and Agent Eval as a stateless public tool. `/personal` is
  now gated and `noindex`; `/track-record` stays public. `?owner=` no longer
  fragments the brief's edge cache, and `hs_admin` is registered as a
  cache-bypass cookie. Rationale: ADR-013. Migration `0020` was applied to
  remote D1 with all 18 removed tables confirmed empty, and both Workers were
  deployed at `7f6c683`. The password gate was superseded and removed by the
  ADR-014 release above.

- **2026-08-11 — Cadenced feeds and public-data parity (local, not deployed):**
  added exactly four public feed definitions with honest supported cadences: The
  Brief and Markets & Companies at daily/weekly/monthly, Opportunity Radar and
  Behavior & Culture at weekly/monthly. New `/brief/feeds/*` API and `/feeds/*`
  reader routes compose bounded UTC periods only from accepted daily snapshots,
  de-duplicate stable items, retain contributing daily provenance, and expose
  configured-versus-contributing evidence coverage plus material gaps. Anonymous
  feed JSON and HTML use matching five-minute browser, one-hour shared, and
  one-day stale-while-revalidate policies; authenticated HTML bypasses the edge
  cache. Brief and Newspaper are local-only presentation modes over identical
  content and cache identity. `/methodology/data-parity` maps implemented public
  capabilities to seven discussed reference tools and explicitly excludes
  premium/licensed and restricted-social claims. Focused shared/parity/API
  tests, typechecks, browser checks, and design review pass; production is unchanged.
- **2026-08-11 — Daily Brief becomes the public starting point:** `/` now renders
  the current evidence-qualified edition and `/brief` permanently redirects to
  it, with archive and dated routes preserved. Public composition contains only
  the three market/company, opportunity, and behavior/culture categories; it
  fails closed to explicit empty or unavailable states instead of using seed or
  personalized fallback content. Structured primary-plus-independent-
  corroboration evidence, complete inline editorial summaries, and an edition-
  level receipt gate new archive writes. The primary navigation now follows
  Brief → Signals → Track record → Sources, and anonymous root HTML uses a
  versioned five-minute edge cache so the retired landing page cannot survive a
  deploy. The production bundle no longer overlays the retired Astro index,
  the `/brief` compatibility redirect bypasses legacy HTML cache entries, and
  browser responses revalidate while the five-minute shared edge cache remains
  warm.
- **2026-08-09 — Shared lint baseline:** Adopted the Fleet Ultracite baseline
  for core TypeScript, React, Next.js, and test code. Explicit compatibility
  exceptions preserve current behavior while 377 files pass with zero
  diagnostics; generated data, artifacts, Astro, Python, signals, migrations,
  and other existing non-application surfaces remain outside the check.
- **2026-08-06 — Worker CPU cache hardening:** anonymous dynamic company
  profiles, History, sitemap XML, and the daily-range JSON now enter the
  guarded edge cache after the first successful render. Authenticated and
  `Set-Cookie` responses still bypass storage, cached responses stream without
  whole-body buffering, and bundled company profiles no longer pay for a D1
  lookup before rendering.
- **2026-08-05 — Agent Markdown crawl capacity:** canonical anonymous `.md`
  responses now enter Cloudflare's edge cache after the first successful
  OpenNext render, while authenticated, query-bearing, HEAD, noindex, and error
  responses keep their prior uncached behavior. Cache hits preserve the public
  five-minute browser and one-hour shared freshness contract. Production
  verification covered 35/35 catalog surfaces and a deterministic 250/250
  sample across 5,504 sitemap routes with zero failures.
- **2026-08-05 — Entity-month discovery parity:** entity-month pages now load
  their published, evidence-qualified signals through the same bounded
  entity-and-date query used by the public signal API. Older eligible archives
  no longer become noindex/agent-404 pages merely because they fall outside an
  entity endpoint's latest-20 response.
- **2026-08-05 — Public intelligence intent cluster:** added four evidence-led
  guides for daily briefs, startup intelligence platforms, founder market
  intelligence, and technology-trend intelligence; expanded the existing SEO
  agent audit with a clearer readiness-versus-awareness explanation. All five
  surfaces retain the incumbent High Signal shell, expose visible evidence
  receipts and page-matched structured data, and participate in the canonical
  sitemap, Markdown alternates, agent catalog, homepage, and Explore directory.
- **2026-07-31 — Public landing search semantics tightened:** shortened the
  homepage title and description to crawler-safe lengths, promoted the visible
  brief label into the page heading hierarchy, and clarified the verification
  promise without changing the landing layout or product scope.
- **2026-07-31 — Public agent boundary corrected:** removed the sign-in-only
  Mentions lens from the public sitemap and agent catalog while retaining the
  authenticated product route.
- **2026-07-31 — Daily Brief read-time quality gate:** legacy published stock
  rows now need two unique citations and cannot rely only on prediction-market
  evidence; live community ideas and trends need a valid HTTP(S) source thread.
  Weak rows are skipped and the existing cited seed fallback preserves section
  completeness. Existing direct/family/early hit-rate context remains inline.
  No schema, migration, remote data mutation, or deployment was performed.
- **2026-07-31 — Curated source promotion:** promoted nine recurring unmapped
  consumer/software entities into the seed gazetteer, made Apple and Google
  review events carry explicit entity IDs, and added Gemini and Copilot to
  those bounded existing adapters. Generic `cursor` prose remains unmapped to
  avoid a broad false-positive alias. No new source, dependency, migration,
  remote sync, or deployment was added.
- **2026-07-31 — Event semantics contract:** documented the existing Python
  `Event` type and D1 `events` table as normalized source observations, with
  actionable conclusions beginning at `SignalCandidate` and `signals`.
  `normalized_events` remains reserved for a future separately specified model;
  no schema, migration, or runtime behavior changed.
- **2026-07-31 — Bounded web Worker routing:** verified immutable Next.js,
  Astro, docs, discovery, and icon assets now bypass Worker-first execution,
  while application, authenticated, personalized, API, and write routes remain
  on the OpenNext Worker. The request-independent `/history` route is
  prerendered, and the focused routing contract plus Cloudflare build guard the
  boundary. No application deployment was performed.
- **2026-07-31 — Public SEO/GEO route contract:** centralized the 32
  canonical static reader routes and seven large-corpus route templates used by
  the sitemap and Worker. Every canonical public HTML route now supports a
  `.md` alternate and `Accept: text/markdown` by rendering the same
  server-side product output as the human page. The compact `/api/ai` catalog
  separates static surfaces, dynamic templates, and feeds/data resources;
  review, admin, auth, personal, delivery, search, and non-HTML endpoints fail
  closed outside the public Markdown boundary. Source checks, local Worker
  probes, the OpenNext/Cloudflare build, and Wrangler dry-run pass. Production
  remains unchanged until a manual deploy.
- **2026-07-29 — Owned product changelog:** added a same-origin
  `/changelog` that turns verified shipped milestones into concise,
  user-visible outcomes. The site footer now makes it discoverable and routes
  Roadmap to GitHub Issues and Source to the canonical repository; no runtime,
  data, or deployment behavior changed.
- **2026-07-25** — Cancelled the deferred Knowledgebase integration plan. High
  Signal does not currently need private-corpus search: its public evidence,
  signals, and Daily Brief already use the product-owned Git + D1 path.
  Read-only production verification found successful ingest and publish
  workflows on each of the last 12 days, 25–33 publishable signals per day over
  the latest eight-day window, and a populated five-section Daily Brief. The
  same audit found one future-dated row and prediction-market-only rows entering
  through publishing paths outside the daily draft judge; that bounded quality
  follow-up is tracked in `STATUS.md`. No deploy, migration, or production
  change was made.
- **2026-07-25** — Replaced High Signal's duplicated AI-visibility analysis,
  judge, aggregation, and reporting internals with the framework-independent
  Fleet package. Product-owned D1, auth, providers, schedules, APIs, Daily
  Brief, reports, and customer UI remain in High Signal. Adapter/Mention parity,
  TypeScript, docs, web build, and CI passed; no deploy, migration, credential,
  or production-config change was made.
- **2026-07-25** — Cancelled the unimplemented public AI Evidence Report
  proposal. High Signal remains focused on its existing private monitoring,
  Mentions, briefs, and evidence surfaces rather than adding a public report
  product.
- **2026-07-13** — Applied and verified remote D1 migrations `0014_intent_opportunities.sql` and `0019_delivery_retry_schedule.sql`. The migration ledger reports no pending migrations; the intent table and three indexes, retry-schedule index, and `delivery_log.next_attempt_at` column are present. No Worker deploy, provider/DNS setup, secret, production config, or mail send was performed.
- **2026-07-13** — Completed plan 0012's remaining local acceptance: open buyer/community intent now enriches Daily Brief section 4 with each brand's strongest source-linked finding and section 5 with deduplicated, reviewable actions. Intent loading fails independently. Web and delivery output retain stage, platform, score, action, and source. Migration 0014 was verified locally and is now applied to remote D1.
- **2026-07-13** — Closed plan 0009's remaining local acceptance gaps. Failed email rows are now owner-scoped and manually retryable from `/settings/delivery` through a conditional failed→queued claim; RSS preferences issue stable opaque tokens for private daily-brief RSS/Atom feeds; signed-in users can read the versioned compact daily-brief JSON contract; and automatic failures persist exact retry eligibility at 15 minutes, 1 hour, and 4 hours before the fourth total attempt becomes terminal. Existing public weekly feeds remain unchanged without a token. Additive migration `0019_delivery_retry_schedule.sql` is applied to remote D1; the Worker change has not been deployed.
- **2026-07-13** — Completed the remaining local-code follow-ups for plans 0008 and 0010. Auto-publish now prefers structured claim links with an explicit legacy fallback; `/review` lazily and idempotently backfills historical claims; stock items expose compact “why this is here” provenance; and signed-in briefs compose up to five suppression-aware direct/one-hop watch impacts, omitting any item without evidence-backed claim linkage. No migration, production config, or deploy was run.
- **2026-07-13** — Added the versioned public `GET /learning/daily` feed for the Fleet unified-learning pipeline. It reuses the canonical Daily Brief composer in-process, emits only compact stock/idea/trend learning items with citations, and deliberately excludes owner-specific perception and improvement sections. Focused API typecheck and full worker test suite pass.
- **2026-07-05** — Added **India D2C Opportunity Pipeline** (plan 0013, Slices 1 + 2). 20 hand-curated India D2C niches → deterministic 0–100 opportunity score → `test / watch / avoid` verdict → `OpportunityBriefPayload` rendered in `/opportunities` (new "India D2C Opportunity Briefs" section) and Daily Brief section 02 (3 briefs for `south-asia`, 1 rotating for `global`). Reuses the existing Opportunity Brief contract — no new component, no D1 migration (JSON artifacts first per the PRD). New `packages/shared/src/content/d2c-opportunities.ts` (seed + `scoreD2CNiche` + `verdictForScore` + `composeD2COpportunityBrief` + `d2cBriefItems`); weekly Python collector `python/ingest/.../d2c_opportunities.py` pulls Reddit/HN/Product-Hunt samples for the 20 niches and writes cited JSON artifacts under `data/d2c-opportunities/`; `scripts/d2c-opportunities-bundle.ts` bundles the latest artifact into the shared package so the worker renders cited evidence without a runtime fs read. Fragile sources (Google Trends, Meta Ad Library, marketplace pages) degrade to `null` with a `freshnessDate`. No impuls8 data read or redistributed; no paid source dependency. Tests: `d2c-opportunities` (TS, 32) + `test_d2c_opportunities.py` (10). Run: `pnpm d2c:collect` then `pnpm d2c:bundle`. Slices 3 (scoring history + D1 persistence) and 4 (agent-visibility overlay) deferred.
- **2026-07-13** — Completed plan 0011's remaining local-code follow-ups: `/mentions` now uses topic/prompt product language, completed mention checks rebuild cited-source evidence independently from intent-opportunity refresh, and visibility reports support owner access or a deterministic brand-scoped HMAC share token. Token creation is owner-gated and token reads fail closed without the existing server signing secret. Migration `0012_cited_url_index.sql` remains an operator apply step; no migration, secret, config, or production change was performed.
- **2026-07-08** — Added **India D2C Opportunity Pipeline Slices 3 + 4** (plan 0013). **Slice 3 — D1 persistence + history:** migration `0016_d2c_opportunities.sql` adds `d2c_niches`, `d2c_niche_snapshots`, and `d2c_agent_visibility` tables (additive, no changes to existing rows). Drizzle schema added in `packages/db/src/schema.ts`. New pure functions in `@high-signal/shared`: `computeD2CDelta` / `computeD2CDeltas` (score delta + verdict-change trend: new/improved/degraded/stable), `assessAging` (aged-well / aged-poorly / stable / insufficient-history), `verdictImproved`, `buildSnapshotRecord`. `scripts/sync-d2c-opportunities.ts` loads the latest JSON artifact into D1 (idempotent upsert by niche + snapshot_date). New `GET /d2c/opportunities` and `GET /d2c/opportunities/:slug` routes read from D1 with seed-fallback. `/opportunities` page now fetches the live API and renders score deltas (±N wk), verdict shifts, and aging. `.github/workflows/cron-d2c-opportunities.yml` runs the weekly Monday 07:00 UTC pipeline: collect → bundle → sync → commit. **Slice 4 — agent-visibility overlay:** `python/ingest/.../d2c_agent_visibility.py` asks each configured AI assistant "What are the best <category> brands in India for <target user>?" for all 20 niches, extracts recommended brands + cited URLs, computes a 0–1 gap score (0 = saturated, 1 = wide-open), and writes `data/d2c-agent-visibility/<YYYY-MM-DD>.json`. `scripts/sync-d2c-agent-visibility.ts` persists the overlay into D1. `GET /d2c/agent-visibility` returns the latest run. The Opportunity Brief now overrides the weekly snapshot's `agentVisibilityScore` with the more-recent overlay gap when available, and `/opportunities` renders "AI recommends: <brands>" or "no brand named — wide-open" per niche. New pnpm scripts: `d2c:agent-visibility`, `d2c:sync`, `d2c:sync:remote`, `d2c:sync-av`, `d2c:sync-av:remote`. Tests: +22 TS (d2c-opportunities now 54) + 10 Python (`test_d2c_agent_visibility.py`). Full `pnpm typecheck` + `pnpm test` + `pnpm lint` + `uv run pytest` + `uv run ruff` green.
- **2026-07-05** — Added **Opportunity Briefs** to Daily Brief section 02. Business ideas now carry a decision-grade payload with `enter/test/watch/avoid` verdict, confidence, target user, problem, market-timing reasons, evidence mix, competitor/pricing/agent-visibility notes, risks, next validation step, and prior hit-rate context when available. Seed fallback ideas demonstrate the full workflow in empty-D1/anonymous views; live community-digest ideas receive conservative validation-oriented defaults until deeper source extraction is added. No migrations, new dependencies, or provider keys.
- **2026-07-09** — Added `/case-studies` as a generated High Signal company-universe surface with individual pages at `/case-studies/[slug]` and paginated index pages at `/case-studies/page/[page]` (50 companies/page). The initial artifact contained **2,181 companies** from a16z, Bessemer, Sequoia, and VCBacked sources. Added D1 persistence in migration `0017_company_universe.sql` plus `pnpm company-universe:sync` / `pnpm company-universe:sync:remote`; API reads are exposed at `/company-universe` and `/company-universe/:slug`. The static JSON remains a build/cache artifact, not the long-term source of record.
- **2026-07-15** — Rebuilt and released the company universe around the requested quality boundary: **only official YC, Antler, a16z, and Techstars directories**. Removed VCBacked, Sequoia, and Bessemer inputs and the 2,200-row cap. Current artifact: **12,964 unique companies** from 13,485 first-party evidence records — YC 6,043, Antler 1,237, a16z 1,099, Techstars 5,106; 397 companies retain multiple selected affiliations. YC and Techstars counts reconcile exactly with provider-reported totals. Added source-level coverage metadata and fail-closed validation, preserved cohort/program/location evidence, and replaced quadratic competitor matching with bounded deterministic indexes; all 12,964 companies have at least one mapped competitor. Added server-rendered search across company descriptions, categories, source affiliations (including YC/a16z aliases), cohort/program/location, and extracted product facets, with the exact UTC last-updated time and an explicitly manual refresh model. A manual local GLiNER pass now extracts **42,669 product/use-case/customer/industry/technology facets across 11,959 companies**; company pages expose those facets and local similar-company clusters with descriptions and deterministic match reasons. The post-enrichment materializer now stores **34,248 reciprocal similarity edges** across every company with a six-peer cap: every displayed A → B recommendation is guaranteed to appear as B → A with identical score/reason metadata. Weak cross-category matches and matches supported only by generic descriptive prose are rejected. Screenpipe is present from official YC evidence and now links reciprocally to Airweave rather than generic cohort or in-memory-database peers. Production D1 stores the full 12,964-company evidence graph and 68,496 directed reciprocal rows; the web build consumes a generated **19.6 MB** runtime snapshot that retains search metadata, NER facets, scores, and reasons while full source evidence is read from D1. This keeps the OpenNext handler at **42.8 MB**, below Cloudflare's 64 MiB uncompressed Worker limit.
- **2026-07-15** — Search now returns **20 companies per page in global match-score order** rather than a fixed top slice. Query-aware previous, next, and numbered links retain the search terms; invalid pages normalize and stale out-of-range pages clamp to the last ranked page. Search submission and page navigation use visible spinner/status pending states with accessible announcements while retaining native GET URLs as fallbacks. Production search runs through the existing API service binding and D1 system of record: token-AND filtering and weighted name/description/category/affiliation/evidence ranking happen in SQL, only the current 20 companies and their three materialized peers cross into the web Worker, and the search route no longer deserializes the 19.6 MB profile artifact. Remote-preview measurements were 0.5–0.6 seconds for narrow/institution queries and 1.4 seconds for the broad 6,305-match `AI` query. Static directory/detail pages retain the generated artifact; full materialized-cluster resolution there uses a lightweight cached slug map and dropped from 224 ms to 1.6 ms locally.
- **2026-07-09** — Added **company lookup/create** for `/case-studies`. Migration `0018_company_lookup_create.sql` adds on-demand metadata (`status`, `domain`, `requested_by`, `requested_at`, `last_enriched_at`) to `company_universe_companies`. `POST /company-universe/lookup` now normalizes a submitted company name/domain, returns an existing D1 company when matched, or creates a `pending_enrichment` company with operator-submitted provenance and deterministic first-pass competitor edges from the D1 company universe. `/case-studies` includes a lookup form, and `/case-studies/[slug]` falls back to live D1 data for lookup-created companies while still serving generated artifact companies. Production migration/sync not run in this session.
- **2026-07-04** — **AI Visibility (GEO) upgrade** to close the gap vs pure-play GEO tools (Value AI Labs, Peekaboo). Turned the Mentions lens from a single-endpoint, regex-graded check into a real GEO product: (1) **multi-model fan-out** — `resolvePlatforms` runs each prompt across every configured provider (ChatGPT/Gemini/Perplexity/Claude via OpenAI-compatible endpoints), tagging real platforms instead of one `custom` bucket; single-endpoint fallback preserved; (2) **LLM-judge analysis** — `mention-judge` grades each answer (negation-aware sentiment, prose ranking, real recommendation, citations) with the deterministic analyzer as fallback; (3) **persona segmentation** — migration `0015_mention_personas.sql` adds `persona` + `brand_recommended` + `judge_reasoning`; visibility sliceable by buyer persona; (4) **packaged AI Visibility Report** — `composeVisibilityReport` returns a 0–100 score + grade, per-model × per-persona breakdown, share-of-voice vs competitors, citation gaps ("sources AI trusts that aren't you"), and prioritized recommendations, on `GET /products/mentions/:brandId/report`. Also fixed a latent bug: competitor share-of-voice keyed on `[object Object]` because `toMentionRows` cast competitor objects to strings. New suite `ai-visibility` (30 tests); 16 → 17 suites. **Operator step to light up multi-model:** set `OPENAI_API_KEY` / `GEMINI_API_KEY` / `PERPLEXITY_API_KEY` / `ANTHROPIC_API_KEY` on `high-signal-api`; without them it runs single-endpoint as before. Agent-Eval multi-model fan-out deferred (Mentions powers the report).
- **2026-07-04** — Completed plan 0009 brief email delivery (wired the sweep into the `*/30` `scheduled()` cron, live-brief compose, HMAC one-click unsubscribe, 3-strike auto-disable; fixed 3 typecheck errors that left the feature non-compiling). Added `rankEvidenceUrls` to fix a credibility-critical defect: brief citations were leading with off-entity/low-authority sources (Bajaj article under HCL, crates.io under Alphabet, Manifold markets under Intel). Then fixed the root cause upstream in the Python generator: title-weighted attribution with a min-strength floor + a conservative evidence-relevance filter, so off-entity events are no longer attributed or cited (Planned #14, DONE). Then two ranking/guard follow-ups: prediction markets are demoted below all non-market evidence in `rankEvidenceUrls` (crowd opinion never leads), and `buildStocks` drops prediction-market-only signals at read time (canonical `isPredictionMarketOnly` lifted into `@high-signal/shared`, shared with `auto-publish-rules.ts`). **Merged (PRs #34/#35/#36) and deployed to production** (`high-signal-api` + `high-signal-web` Workers); verified live: the market-only Intel signal is gone, Alphabet/HCL lead with on-topic sources, 0 market-only signals in the brief. Test suites 15 → 16 (TS) + `test_entity_attribution.py` (11, Python); `evidence-ranking` 19.
- **2026-07-02** — Added `app.onError()` global error handler to API worker (`workers/api/src/index.ts`).
- **2026-06-09:** Production deploy verified (web + api Workers).
- **Migrations 0000–0007:** Applied; canonical D1 schema for signals, evidence, entities, markets, etc.
- **Migrations 0008–0013:** Applied to remote D1 (2026-06-28). 0008 was manually applied earlier (column + index existed); marked as applied and 0009–0013 applied via `wrangler d1 migrations apply --remote`.
- **Plan 0007:** Lab substrate — partial (local docker Postgres, HN ingest, scorer, FastAPI feed); parked as product infrastructure.
- **Plans 0008–0011:** Claim provenance, brief delivery, watchlists, and OpenLens visibility are wired. Plans 0008, 0010, and 0011 local-code follow-ups are complete; remaining external/operator work is tracked separately.
- **2026-06-30:** Added and scaffolded plan 0012 after reviewing Octolens, Peekaboo, and Subreddit Signals. Decision: beat them by combining AI visibility, citation/source gaps, community buyer intent, proof tasks, and Daily Brief/report outputs instead of copying separate social-listening, GEO, or Reddit-lead dashboards.
- **2026-07-02:** Revamped `/` and `/brief` first viewport around the product loop: market change, buyer intent, AI visibility, and proof gaps. The UI now uses a sharper Aceternity-inspired dark grid treatment while keeping the app surface evidence-first and dense.
- **2026-07-03:** Collapsed the active product shell around data, signals, history, and evals. `/` now renders the signals feed, with Global / US / China / India scopes, default company/idea focus lists, and a fixed sidebar. `/data` is a compact clickable source directory: only sources with stored events open, and they open the latest available source-day view. Signal detail pages link cited evidence back to source-day data when the evidence source maps to the catalog.
- **README status date (2026-05-30)** lags this file for day-to-day scope; `PROJECT_STATUS.md` + `package.json` scripts are authoritative.

## Product and supporting surfaces

| Product surface | Route / entry | Role |
| --- | --- | --- |
| Daily Brief | `/`, `/brief` | Today and yesterday across three evidence-qualified categories |
| Signals & proofs | `/signals`, `/signals/[slug]` | Chronological record and detailed source-backed proof pages |
| Track Record | `/track-record` | Public ledger of matured directional calls |
| Verification | `/data`, `/methodology`, `/editorial-policy`, `/api-docs` | Source inventory, evidence rules, and public read contracts |
| Contextual research | `/case-studies`, `/markets`, `/entities`, `/sectors`, `/convergence` | Addressable evidence and context linked when relevant; not global product destinations |
| Public explainers | `/daily-intelligence-brief`, `/startup-intelligence-platform`, `/market-intelligence-for-founders`, `/technology-trend-intelligence` | Evidence-led explanations that return readers to the core workflow |
| Communities input | operator-only | Tracked-subreddit digests → brief sections 2–3 |
| Unmapped gazetteer | `/unmapped` | Ticker/bare-entity candidates for enrichment |
| Operator / admin | `/review`, `/admin/*` | Review queue, ingest hooks, delivery admin |
| Legal & docs | `/about`, `/methodology`, `/methodology/data-parity`, `/privacy`, `/terms`, `/api-docs` | Public trust and data-parity surfaces |

## Features (shipped)

### Product shell & navigation

- Primary nav is Brief, Signals, and Track Record.
- `/explore` redirects to the Brief and is excluded from public discovery.
- Footer is grouped Read / Verify / Project; research indexes and operator tools are not global links.
- Public pages: `/about`, `/methodology`, `/editorial-policy`, `/api-docs`, `/privacy`, `/terms`.
- Agent-readable public corpus: 27 static surfaces plus dated briefs, signals,
  signal taxonomies, entities, entity-month archives, case studies, and
  company-universe pagination share the same server-rendered source as HTML;
  private/operator and non-HTML routes are excluded by tested route rules.
- Successful anonymous canonical Markdown responses are cached at the edge
  before repeated OpenNext work; public content, eligibility, and TTL remain
  identical on misses and hits.
- Four public intelligence guides use one typed content registry and reusable
  renderer, with visible evidence receipts, breadcrumbs, contextual product
  links, page-matched JSON-LD, canonical metadata, and Markdown parity.
- Region picker on the public brief; no sign-in anywhere.
- SEO JSON-LD tests (`pnpm seo:test`).

### Daily Brief

- `/` and `/brief` render the public news, stocks, business-opportunity, and trend sections with hit-rate inline on stock claims.
- Public stock cards enforce two unique citations at read time and reject
  prediction-market-only evidence; live community ideas and trends require a
  valid source thread before entering the brief.
- Worker `GET /brief/daily?region=&date=` composes from retained D1 evidence. Empty and unavailable states remain explicit.
- Section 02 ideas now render Opportunity Brief context: verdict, confidence, target user/problem, evidence mix, why-now, risk, next validation step, and prior hit-rate where present.
- Today and yesterday are selected on the homepage; earlier records live under Signals. Signal RSS/Atom and the complete daily JSON API remain available.
- Convergence callout above composer pulls multi-source entity hits + prediction-market drift.

### Signals, evidence, track record

- D1 tables: `signals`, `evidence`, `score_runs`, `entities`, `relationships`, `events`, `source_documents`.
- Git-versioned markdown store; `pnpm signals:sync:*` scripts.
- Public routes: `/signals`, `/signals/[slug]`, `/signals/types`, `/signals/types/[type]`, `/embed/[slug]`.
- `/signals` supports Global / US / China / India scopes plus company/idea focus lists. Signed-out users get a default watchlist for immediate testing; signed-in users can replace it with configured mention brands.
- `/signals/[slug]` shows confidence score, confidence band, source-class reasons, quotes/excerpts, and source-day links back into `/data/:source?date=YYYY-MM-DD` when the evidence maps to the catalog.
- Worker: `GET /signals`, `/signals/facets`, `/signals/:slug`, `/signals/by-entity/:entityId`.
- Review queue `/review`; auto-publish rules (`scripts/auto-publish-drafts.ts`, 29+ rule tests).
- Track record: `/track-record`, `/track-record/labels`, `/backtest-workbench`.
- Worker: `GET /track-record`, `/cohorts`, `/series`, `/workbench`, `/labels`.
- Label backtest replayed weekly by `cron-backtest.yml`.

### Plan 0008 — Signal provenance editor

- Migration `0009_claim_provenance.sql` — **Applied to remote D1** (2026-06-28).
- Tables (local schema): `claim_records`, `claim_evidence_links`, `claim_timeline_events`.
- Shared helpers: `packages/shared/src/claim-provenance.ts`.
- Read routes: `GET /claims/:id`, `GET /claims/by-signal/:slug`.
- Admin write routes: POST/DELETE claim evidence, status, corrections.
- Web: inline provenance editor on `/review`; public provenance section on `/signals/[slug]`.
- Auto-publish consumes structured evidence when claims exist; `/review` lazily backfills historical signals through an authenticated idempotent route; stock brief cards expose compact provenance.
- Tests: `scripts/claim-provenance.test.ts` (36 unit tests) plus structured auto-publish coverage.

### Plan 0009 — Brief distribution (local surfaces complete; gates below)

- Migration `0010_brief_delivery.sql` — **Applied to remote D1** (2026-06-28).
- Migration `0019_delivery_retry_schedule.sql` — **Applied to remote D1** (2026-07-13); adds nullable `delivery_log.next_attempt_at` plus its retry-schedule index.
- Tables: `delivery_preferences`, `delivery_log`, `delivery_snapshots`.
- Worker `/delivery/*`: preferences, log, test, owner-scoped manual retry, compact JSON, cron `POST /delivery/internal/run`; automatic failures persist and enforce the 15m/1h/4h retry schedule, with attempt four terminal.
- Email: Cloudflare `send_email` binding; MIME in `workers/api/src/lib/email.ts`.
- Next.js proxy: `/api/delivery/[...path]`.
- Private feeds: stable opaque per-user RSS token; token-authenticated daily-brief RSS/Atom while no-token requests retain the public weekly digest.
- Web: `/settings/delivery` with failed-row retry and private-feed controls, `/admin/delivery`; admin summary `GET /admin/delivery/summary`.
- Tests: `scripts/brief-delivery.test.ts` (54 assertions) plus worker delivery-completion contract/auth/feed/schedule coverage (214 worker tests total).

### Plan 0010 — Entity watchlists & impact chains

- Migration `0011_watchlists.sql` — **Applied to remote D1** (2026-06-28).
- Tables: `watchlists`, `watchlist_entities`, `watchlist_suppressions`, `watchlist_delta_log`.
- Worker `/watchlists/*`: list/create, add/remove entities, suppressions CRUD, `GET /:id/impact`.
- Next.js proxy: `/api/watchlists/[...path]`.
- Web: `/watchlist/entities`, `/watchlist` hub; "Watch" on `/entities/[id]`.
- Shared impact composer: `packages/shared/src/watchlist-impact.ts`.
- Signed-in `/brief/daily?owner=...` responses include a fault-isolated `watching` block; every surfaced item is linked to an evidence-backed claim and renders relationship/provenance context in `/brief`.
- Tests: `scripts/watchlist-impact.test.ts` (22 unit tests).

### Plan 0011 — OpenLens visibility (scaffolded)

- Migration `0012_cited_url_index.sql` — **Applied to remote D1** (2026-06-28).
- Table: `cited_url_index`.
- Worker under `/products/mentions/:brandId/*`: visibility-matrix, share-of-voice, cited-sources, trends, report.
- Worker: `GET /products/agent-eval/:auditId/attributes`.
- Shared: `packages/shared/src/openlens-visibility.ts`.
- Web: `/mentions/[brandId]` (visibility, sources, trends, report tabs); `/agent-eval/[auditId]/attributes`.
- Tests: `scripts/openlens-visibility.test.ts` (32 focused assertions).

### Plan 0012 — AI visibility and Reddit intent response (local acceptance complete)

- Competitor references: Octolens (broad social listening, API/webhooks/MCP, Slack/email), Peekaboo (AI visibility score, AI-engine tracking, citations/content pickup, GSC/Looker/GA/CMS integrations), Subreddit Signals (Reddit buyer-intent classification, subreddit discovery, reply guidance, managed service).
- Product decision: do not create three standalone products and do not reopen a broad "steal list." Most primitives already exist in Mentions, Agent Eval, plan 0011, `opportunities.py`, and brief sections 4/5.
- Migration `0014_intent_opportunities.sql` — **Applied to remote D1** (2026-07-13; additive table + indexes, no existing-row changes).
- Worker routes under `/products/mentions/:brandId/intent-opportunities`: list, refresh from recent D1 community events, best-effort Agent Eval evidence-task linking, status update, and optional AI reply-draft generation. Mention checks also trigger a defensive background intent refresh.
- Web: `/mentions/[brandId]?tab=intent` renders the brand intent inbox with refresh, draft, done, and dismiss actions; linked evidence tasks are indicated inline; report tab includes top open intent items.
- Daily Brief: owner-scoped sections 4 and 5 now include source-linked intent context and deduplicated next actions; intent query failure preserves existing personal sections.
- Local D1: migration 0014 verified on 2026-07-13 against isolated storage (table + all three indexes).
- Remote verification: `intent_opportunities` and all three expected indexes are present; the migration ledger has no pending entries.
- Plan file: `plans/0012-ai-visibility-and-reddit-intent-response.md`.

### Source ingest pipeline

The Python `Event` type and D1 `events` table are normalized source
observations, not actionable product conclusions. `SignalCandidate` and
`signals` own the actionable interpretation boundary; no `normalized_events`
model exists.

- The seed gazetteer includes recurring `/unmapped` and source-quality
  candidates for Notion, Cursor/Anysphere, Figma, Arc Search, Coinbase,
  Robinhood, Duolingo, Reddit, and Roblox. Curated App Store and Play Store
  reviews assign their known entity IDs directly; Gemini and Copilot extend
  those existing bounded lists without introducing another firehose.

Python adapters under `python/ingest/src/high_signal_ingest/sources/` — all wired on daily or wider-window cron unless noted:

- **Capital/filings:** SEC EDGAR (8-K, 10-Q/K, Form D/S-1/4/13F), HKEX, IR pages, SEC XBRL fundamentals, Companies House (optional key), USPTO PatentsView (API transition — may return empty).
- **Equities:** Universe 3,226 tickers; yfinance EOD via `equities_daily.py`; `/equities` page; `cron-equities.yml` 21:30 UTC weekdays; tier-1 derivations + tier-2 macro (ECB FX, optional FRED).
- **Jobs:** Greenhouse, Lever, Ashby public boards (curated slugs).
- **Builder:** GitHub releases/trending/archive, Hugging Face Hub, npm/PyPI + OSV, starboard stars.
- **Research:** Semantic Scholar (the papers source). A dedicated arXiv adapter was built and then removed — papers are already covered by Semantic Scholar, no second firehose wanted. OpenAlex remains **not implemented** (was previously over-claimed here).
- **Litigation:** **CourtListener** (`courtlistener.py`, keyless Free Law Project API) — antitrust / IP / M&A opinions; queries scoped to tech/finance and deliberately low-volume/high-precision (case captions like "Brandt v. nVidia" map to entities; the downstream entity gate drops the rest). Corroboration role, classified `official`.
- **Discourse:** **Hacker News** (`hackernews.py`, keyless Algolia API — direct pipeline source, ~10 domain queries × 2 pages, points floor; was previously Lab-only), **Stack Overflow** (`stackexchange.py`, keyless — 15 AI-infra tags, tech-adoption signal; thin post-LLM but functional), Reddit (13 subs), YouTube discovery + transcripts, Bluesky (optional auth), Lobste.rs, Substack RSS, Techmeme, Podcast Index.
- **YouTube brand-awareness probe (2026-07-09):** `YOUTUBE_API_KEY` is stored in Infisical (`dev`) and unlocks official YouTube Data API search/view-count ranking for `scripts/youtube-brand-awareness-probe.py` / `pnpm youtube:brand-probe`. Probe learning: official API is useful for discovery and `>10k views` filtering; it does **not** provide arbitrary third-party transcripts. No-key transcript extraction via `youtube-transcript-api`/`yt-dlp` worked briefly on sample brands (Perplexity, Cursor, Lovable) but then hit IP blocks / HTTP 429, so production transcript coverage needs a provider/proxy-backed lane. Treat YouTube as brand-awareness/perception weak evidence, not cite-or-kill primary evidence.
- **Energy:** **EIA** (`eia.py`) — monthly industrial electricity price for 14 states; numeric-series-as-events. **LIVE** (2026-06-26): key obtained autonomously (Playwright drives the signup form + AgentMail receives verification + key emails), stored in Infisical (Fleet/`dev`) + GitHub repo secret + wired into `cron-ingest`. 56 events.
- **Startups / demand:** **Product Hunt** (`producthunt.py`, keyless RSS — new launches; avoids the OAuth API), **Google Trends** (`google_trends.py`, keyless daily-trends RSS — demand-side signal for new-ideas; noisy, curated downstream), **Apple App Store** (`appstore.py`, keyless top-free chart RSS — consumer *traction*, distinct from PH *launches*). 35 / 20 / 50 events.
- **Reviews / perception (§4 + idea-mining):** **App Store reviews** (`appstore_reviews.py`, keyless iTunes RSS — resolves brand→app-id via the free Search API) and **Google Play reviews** (`playstore_reviews.py`, free `google-play-scraper` lib, lazy-imported optional dep, seeded package names). Real user reviews (1★ complaints = pain-points/idea fuel) for a curated app set + `APPSTORE_REVIEW_APPS`/`PLAYSTORE_REVIEW_APPS` override (point at a connected brand for §4). 95 / 180 events. **SaaS web review sites (Trustpilot/G2) have no free API** — Cloudflare-walled; the only free path is *headed* Playwright (works, but needs xvfb on CI + is anti-bot-fragile), deferred until §4 perception is a priority.
- **Policy:** Federal Register, Regulations.gov (optional), SAM/SBIR/USAspending; **OpenStates** (`openstates.py`) — state-legislature bills (federal→state→municipal policy stack). **LIVE** (2026-06-26): key provided by operator, stored in Infisical + GitHub repo secret + cron-wired. 71 events (Virginia data-center bills: site assessment, sound profile, water use). Classified `official`.
- **Municipal land-use (GatherGov-style):** `legistar.py` — free, key-less Legistar/Granicus Web API across ~18 city/county councils, biased to data-center/fab corridors verified reachable on the API (Phoenix, Mesa, Goodyear, **Maricopa County**, San Jose, Santa Clara, San Antonio, Columbus, Atlanta, **Mecklenburg/Charlotte**, **Racine County** = Microsoft Mount Pleasant; `LEGISTAR_CLIENTS`-overridable). Keyword-filters recent `Matters` to data-center / rezoning / power-purchase / development-agreement items (procedural minutes/communications dropped); classified `official` (counts toward cite-or-kill). **Role = corroboration, not standalone signal** (decided 2026-06-26): municipal records are overwhelmingly entity-less (parcels, local LLCs, thematic items) — verified true entity-map rate ≈1/48 in a 30-day window — so they publish only when they name a tracked data-center operator (5C, QTS, Compass, Vantage — added to the seed; common in NoVA campus filings) or corroborate an existing signal as an official 2nd source. A thematic `data_center_buildout` signal type exists in `signal_types.yaml` and is offered to the LLM for entity-mapped clusters; **standalone entity-less municipal signals are deferred** (would require generator changes to the publish path — see Planned #10). **Tier C (meeting-video transcription, GatherGov's actual moat) is out of scope** — company-sized ASR effort; reopen only if a watchlisted data-center jurisdiction publishes *only* video and its signal is proven valuable. The highest-value region (NoVA Data Center Alley — Loudoun/Prince William/Fairfax/Henrico) and marquee fab towns (Intel Ohio/Oregon, Samsung Taylor, Micron Syracuse) are **not** on Legistar; reaching them needs per-jurisdiction agenda/PDF scraping (CivicPlus/self-hosted), also deferred under the corroboration-only decision.
- **Markets:** Polymarket, Manifold, Kalshi, Metaculus (optional token) — probabilities only, not equity prices; **CoinGecko** (`coingecko.py`, keyless) — crypto trending coins + 24h movers (fills the zero crypto-coverage gap), **DeFiLlama** (`defillama.py`, keyless) — on-chain protocol TVL + 1d moves (capital flows, non-redundant with CoinGecko prices). 15 / ~5 events.
- **Macro:** ECB FX + FRED (`macro_rates.py`); **BLS** (`bls.py`, keyless v1 API, optional `BLS_API_KEY` for v2 limits) — latest CPI / core CPI / unemployment / nonfarm payrolls / earnings / PPI prints as dated events (release-timing gap that FRED's series don't give). 6 events. **SEC Form D** (private fundraising / "who just raised") is already ingested by `edgar` — surfacing it as a startups funding feed is a brief-composition task, not a new source.
- **News:** GDELT, 50+ RSS feeds, Guardian (optional key).
- **US government RSS:** `us_gov_rss.py` — SEC litigation, FTC, DOJ, CFTC, GAO, Nasdaq halts (keyless RSS, 42 events). Historical temporal — enforcement actions and halts have lasting relevance.
- **US government APIs:** `us_gov_api.py` — CFTC COT, Treasury, BEA, Census, Congress, FEC, LDA, CFPB, FDA, NIH, NSF, USGS, NOAA, USDA (1,524 events). Series temporal — macro indicators, legislative tracking, grants. Keyed via api.data.gov.
- **India government:** `india_gov.py` — SEBI, RBI, MOSPI, BSE, NSE, AMFI, NPCI, data.gov.in (11 events). Series temporal. Keyless except data.gov.in.
- **Global macro:** `global_macro.py` — IMF, World Bank, BIS, UN Comtrade (39 events). Series temporal. Keyless.
- **Crypto on-chain:** `crypto_onchain.py` — mempool.space, L2Beat, CoinMetrics, Etherscan, Token Unlocks (4 events). Series temporal. 3 of 5 sub-sources keyless.
- **AI benchmarks:** `ai_benchmarks.py` — LMSYS Arena (keyless), Artificial Analysis, OpenRouter (1 event). Series temporal. LMSYS works keyless; other two need keys.
- **Developer ecosystems:** `dev_ecosystems.py` — Papers with Code, GitLab, Docker Hub, dev.to, libraries.io, Replicate (90 events). 4 of 6 sub-sources keyless.
- **Attention:** Wikipedia pageviews API `GET /attention/:article`; Wikidata enrichment `/enrich/ticker`. The live Digg technology-cluster overlay under issue #130 polls five documented feeds every 30 minutes, preserves dedicated raw snapshots, associates attention with signals, and powers three Daily Brief sections. Its schema hard-codes derived attention with no evidence/confidence contribution.
- **Security:** NVD CVE, CISA KEV.
- **Temporal relevance classification (2026-06-28):** Each source tagged `recent` (29 sources — news, social, RSS, stale after days), `historical` (14 — patents, filings, court cases, full archive has value), or `series` (9 — macro, rates, benchmarks, on-chain, both recent prints and historical trends matter). Surfaced in the data directory UI with icons (● ▤ ∿) and contextual notes on source detail pages.

**Operator tooling:** `pnpm source:diagnose`, `pnpm source:quality -- --json`, `docs/operations/runbooks/ingest.md`, `docs/operations/source-coverage.md`. Source document dedupe by `document_key` (migration `0008_source_document_keys.sql` — **applied to remote D1** 2026-06-28: column + unique index + backfill). `/admin/events` preserves rich payloads with error logging.

**Data catalog, directory & grouping (2026-06-26 — "get all data and group them, no RAG"):**
- **Storage model** — *extract info and keep the link*: events persist `source_url` + a short extracted `title`/`content` summary (cap 20 KB, usually <2 KB) + dedup hash; raw HTML/PDF/JSON that's one query away is **not** stored. Footprint ≈ KB/day of new signals, low-MB total in D1.
- **`docs/operations/source-catalog.md`** — the data-source table (provider, access/auth, history depth, official-class, role, temporal relevance, extracted fields). Single source of truth `source_catalog.py` (CATALOG), regenerated via `python -m high_signal_ingest.source_catalog`; a test asserts it matches the pipeline `Source` list (no drift). 52 sources.
- **`data_directory.py`** — `python -m high_signal_ingest.data_directory` runs the parallel `fetch('all')`, buckets by source, and writes `data-directory/` (git-ignored, regenerable): `INDEX.md` + one JSON of recent samples per source. Verified live: **180,537 events across 43 source families** in D1 (2026-06-28).
- **`grouping.py`** — deterministic, no-vector grouping of *all* events (incl. entity-less, which the generator drops) by entity + theme (keyword buckets) + source family + day, with a **convergence view** ranking groups by distinct-source corroboration (the cite-or-kill precursor).
- **`dedupe.py`** — deterministic cross-source de-duplication (no embeddings): union-find over **shared canonical URL** (scheme/www/query/fragment stripped; HN's embedded article link extracted) + **title token-Jaccard** (≥0.6, guarded by same-day or shared entity). Collapses the same story from HN/Reddit/Techmeme/news into one, **keeping the distinct-source count as corroboration** (dedup ≠ discard the signal). Wired into `opportunities.py` (no duplicate opportunities) and `data_directory.py` (INDEX reports raw→unique + corroborated count).
- **`opportunities.py`** — RedShip-style (redship.io) monitored, scored inbox over the community sources (Reddit/HN/Stack Overflow/Lobsters/Substack): each item scored 0-100 by brand-keyword relevance + buying/pain intent (reuses `analysis.lightweight_nlp`) + recency, ranked. Deterministic; LLM reply-drafts/alerts/SEO-ranking deferred (map to the existing **Mentions**/**Communities** lenses — see below).

### Lenses & intelligence helpers

- **Markets:** `/markets`, `/markets/history`; prediction-market quotes with auto-publish guardrails; worker `/markets/*`.
- **Communities:** Tracked-subreddit CRUD and digest generation remain operator-only inputs feeding brief sections 2–3; worker `/products/communities/*` remains for composition.
- **Convergence:** `/convergence`; `GET /convergence?hours=&min_sources=` — multi-source entity aggregation + market overlay.
- **Unmapped:** `/unmapped`; `GET /unmapped?hours=` — ticker/bare-entity candidates with one-click CSV row via `/enrich/ticker`.
- **Entities & graph:** `/entities`, `/entities/[id]`, `/entities/[id]/[period]`, `/sectors`.
- **Company Universe:** `/case-studies` and company detail/pagination routes from official directory evidence.
- **Parked internals:** Mentions, Agent Eval, Domains/drank, equities UI, and the Lab substrate may retain code or data adapters but have no public product route.

### Operator, automation & CI

- Shared Ultracite lint baseline with a clean 377-file check.
- Admin worker routes: sync, scores, events, quotes, ingest-runs, llm-runs, audit summary, pending-scores, backfill-entities.
- GitHub Actions: `ci.yml`, `cron-ingest.yml`, `cron-score.yml`, `cron-markets.yml`, `cron-equities.yml`, `cron-backtest.yml`, `cron-publish.yml`, `personal-brief.yml`, `weekly.yml`, `backfill.yml`.
- Personal command brief scripts → SaaS Maker task sync (`pnpm personal:brief sync-tasks --apply`).
- In-process lightweight annotation with contract tests (`pnpm annotation:test`).
- Static asset requests bypass the OpenNext Worker only through the verified
  `assets.run_worker_first` exclusions; all application routes remain
  Worker-first by default, with a focused routing regression test.
- **Automation readiness (2026-07-19):** machine-readable job inventory
  (`docs/operations/jobs.json`), data durability registry
  (`docs/operations/data-durability.md`), Foundry safe-actions registry
  (`scripts/foundry-safe-actions.json`), coverage audit
  (`pnpm automation-coverage` → `reports/automation-coverage/<date>.{json,md}`),
  sanitized Foundry evidence snapshot (`pnpm foundry-evidence` →
  `reports/foundry-evidence/<date>.json`), and idempotency-guard tests
  (`pnpm idempotency-guards:test`). No data migration, rate-limit change,
  credential change, or production deploy. Closes the `automate-high-signal`
  OpenSpec change.

## Work queue

Open work is tracked only in [GitHub Issues](https://github.com/High-Signal-App/high-signal/issues).
An open issue is a to-do, a linked pull request is in progress, and merge plus
issue closure makes the work done.

### 2026-09-09 dependency release gate

PR #151 also patches the six newly failing dependency advisories with Next 16.3.3, Astro 7.2.8, and scoped Sharp 0.35.4, js-yaml 4.3.2 and SVGO 4.1.0 resolutions. Astro retains the previous HTML whitespace behavior. The production Next/OpenNext/docs bundle and static landing build pass; the landing preserves visible text and all 11 links. Full local quality passes: 32 repository suites and 364 API tests, with zero critical findings and no newly unaccepted high findings (32 existing high findings total, 7 production). No exception or baseline was widened. Mobile production-build guest rendering returns 200 without horizontal overflow; this does not qualify a useful daily edition or authenticated behavior.

## September 10 — published syndication correction

Filed the [append-only correction receipt](docs/operations/2026-09-10-syndication-correction.md). The original Anthropic signal is corrected and excluded from the public list; the successor remains draft with one originating report. Existing evidence/history is preserved.

## September 11 — production dependency qualification

Scoped resolutions update protobufjs to 7.6.1, fast-xml-builder to 1.1.7 and
nanoid to 3.3.18 without adding a direct dependency. The production audit now
reports zero critical/high findings (previously seven high); 15 moderate and
six low findings remain. The full quality gate, all 32 repository test suites
and the production Next build pass. The dependency guard now caps production
high findings at zero and total high findings at the remaining 25 development
findings. Exact-source CI 34535459623 and Docs 34535459625 passed. Web deployment
34536708022 passed its production smoke checks; Cloudflare deployment
092bb8f6-1b56-4165-a5a6-49c9a8d4b47b serves version
4edfc3b7-cee4-4af0-8525-7a536d9ee44d at 100%, tagged with
edc2950858ffff1be17c7f0cc45f8edfed863021. No API deployment was needed for this
web dependency change.

The useful-output gate still fails: September 11 has zero public brief items,
with ideas withheld by the publication gate; MCP agrees with that empty result.
News-only ingestion 34536796400 succeeded with 527 acknowledged events, nine
exact duplicates collapsed, 358 events without a matched entity, 158 events
without a qualifying story cluster, and one generation request with no provider
failure. It generated no draft. The retained LLM audit identifies that cluster
as two Google-owned update pages, not independent corroboration; no signal was
forced through the gate. The public mobile view at 390px has no horizontal
overflow, and Signals, Sources and Track Record return HTTP 200.

Issuer-announcement replay 34537377898 succeeded: 225 events acknowledged,
16 retained-evidence lookups, six semantic story comparisons, and one draft.
Draft 7cdd56e0041c9268 was then marked killed through the admin API after
source review found unsupported supplier roles and order/capacity assertions
in its analysis. Its underlying source announcement and independent report
support the wafer milestone, not those extra claims. The row remains retained.
The full Reddit archive 34535029309 succeeded, including R2 manifest and
complete consumer-pointer verification. Full ingestion 34537916675 subsequently
completed with 4,438 acknowledged events and zero drafts; see the current
qualification above.

The rejected draft exposed a publication bypass: structured claim eligibility
plus a sufficient source count could skip semantic review of the body. The
publisher now requires semantic review for every otherwise eligible draft,
sends the complete body (up to 16,000 characters), and withholds larger bodies
rather than approving a truncated excerpt. Its prompt explicitly checks facts
in every section, including supplier/customer roles and purported orders.
A regression reproduced the old inappropriate publish verdict. All 38 rubric
checks, CLI regressions for complete-body review and oversized rejection, and
the full quality gate pass (32 suites, 376 API tests). These changes do not
prove model judgments infallible or qualify a useful edition.

The API and operator-import repairs above address both history-overwrite paths;
live replay acceptance remains pending.
Useful-output acceptance remains open in issue 133.
