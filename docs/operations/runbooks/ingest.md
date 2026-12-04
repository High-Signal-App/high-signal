# Ingest runbook

How to inspect, debug, and recover the Python ingest pipeline running in GitHub
Actions, locally, or through the manual Modal entry points.

The pipeline emits three audit streams to the API (admin-token gated) on every
run; you read them back to answer *did the cron fire?*, *what did it see?*,
and *what blew up?*.

## Where state lives

| Place                              | What's there                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| `ingest_runs` (D1)                 | One row per source per cron tick — counts of fetched / dropped / drafted, error count, error sample. |
| `events` (D1)                      | Raw fetched events with `fetch_run_id` so a single tick is replayable.                            |
| `llm_runs` (D1)                    | Each generator LLM call, with token usage and outcome.                                            |
| `signals/YYYY-MM-DD/*.md`          | Drafted signal markdown that the writer emitted. Source of truth on disk + git.                  |
| `.tmp/signals-sync-cache-*.json`   | Local skip-cache used by `pnpm signals:sync:*`.                                                  |
| `signal-recovery/*.md`            | Undelivered candidates in the process working directory, separate from published history.       |

## Generation scope

### Private NSE dashboard preview

Prepare a read-only projection of an already retained archive; this performs no
network collection. The output must stay in the repository's ignored `.fleet-local/`
directory so it cannot accidentally become a public asset:

```bash
uv run --project python/ingest python scripts/prepare-stock-dashboard-preview.py --root /path/to/retained-nse-archive --out .fleet-local/stock-preview.json
pnpm stock:preview --file .fleet-local/stock-preview.json --port 4317
```

Open `http://127.0.0.1:4317/equities/preview`. The dedicated launcher binds Next
to `127.0.0.1` and sets its server-only binding marker and JSON **file** path.
Setting only `NSE_DASHBOARD_PREVIEW_FILE` on the regular development server does
not enable the preview. Do not set its binding marker on another server.
The Host check also rejects non-loopback hostnames. Production rejects this
route before streaming, even with both variables set; analytics are disabled
only for this local development mode. Freshness is recomputed on each render
using the canonical weekday deadline; exchange holidays remain unconfirmed.
Local inspection does not qualify public display or TechData redistribution.

The reported-net-assets adapter replays retained NSE integrated-filing indexes
and XML into the same canonical fact/evidence ledger. Repeat `--index` for each
retained page. Default replay performs no source requests:

```bash
uv run --project python/ingest python -m high_signal_ingest.stock_data_collectors.nse_financials --root /path/to/retained-nse-archive --index /path/to/index.json --xml-cache .fleet-local/nse-financials/xml --store .fleet-local/reported-net-assets.sqlite --out .fleet-local/reported-net-assets.json
uv run --project python/ingest python scripts/prepare-stock-dashboard-preview.py --root /path/to/retained-nse-archive --financials .fleet-local/reported-net-assets.json --out .fleet-local/stock-preview.json
```

`--fetch --from-date YYYY-MM-DD --to-date YYYY-MM-DD` explicitly collects both
boards without a company cap. Access-denied/rate-limited responses stop further
downloads. Index duplicates, missing or unsupported statements, share-count
mismatches and unavailable prices remain coverage failures. No recurring filing
job is activated by this command. Reported assets less external liabilities can
include noncontrolling interests; keep that ratio separate from parent-common
price-to-book and investment NAV. The drawer retains original units, dates,
source hashes, fact IDs and model/snapshot versions.

Regenerate the listed-equity coverage audit from the retained official main-board
and SME CSV files. The audit excludes listings after the price session and keeps
each reference URL and SHA-256:

```bash
uv run --project python/ingest python -m high_signal_ingest.stock_data.listing_audit --root /path/to/retained-nse-archive --mainboard .fleet-local/nse-financials/mainboard-listed.csv --sme .fleet-local/nse-financials/sme-listed.csv --out .fleet-local/nse-financials/listing-coverage.json
```

Pass `--universe-audit .fleet-local/nse-financials/listing-coverage.json` to the
preview preparation command. It validates the snapshot, counts and source
references before displaying coverage. Downloaded financial cache sidecars must
include the observation timestamp and matching SHA-256; missing or altered
provenance is rejected. Rejected filing date/basis checks retain the original
evidence while keeping its facts out of the ledger.

The initial October 29 corpus used a bounded session bootstrap before the
tracked collector was complete. Its sidecars recorded SHA-256 directly from
the HTTP response bytes at download time; hashes were not backfilled. The exact
bootstrap sources and hashes are retained in the private canonical ledger and
`.fleet-local/nse-financials/acquisition-receipt.json`. This is operator-attested
acquisition history, not independent timestamp attestation. Later collection
uses the tracked adapter above. Cache writes replace each file atomically and
commit the hash sidecar last; an interrupted or invalid cache is refetched only
when explicit online collection is enabled. Offline replay fails closed.
Recovery records an append-only cache-integrity event before refetching. A
replacement has a new observation time and cannot satisfy an earlier `--as-of`
replay; historical availability is never backdated to repair a broken cache.

Launch policy lives in `docs/operations/source-coverage.md`.

Current production cadence:

- `cron-ingest.yml`: daily market signal draft run over the bounded 28-source
  `all` group.
- `cron-source-cadences.yml`: daily fetch-only context plus weekly and monthly
  source groups.
- `cron-markets.yml`: prediction-market resource polling every 4 hours.
- `cron-score.yml`: daily scoring for matured signal windows.
- `backfill.yml`: manual historical replay, usually `gdelt,edgar`.

## Add a public publication feed

Open `/review` with operator Access and paste a website or direct RSS/Atom URL
under **publication sources**. The API discovers advertised feeds (or Substack's
public feed), validates the XML, and saves the source without a code change.
Known public Batch, free Stratechery, Beehiiv and Cerebras archive listings use
the same controls. Archive validation checks article discovery; recurring
collection additionally requires an actual publication date and public body.
The next daily news refresh collects it; **refresh sources** reloads collection
status, not the publisher. **Inspect collected records** opens its retained
source evidence. Pausing stops future fetches, including a matching curated seed;
already-retained reporting remains available. Matching legacy Substack fetches
are suppressed for managed URLs so they cannot bypass a pause or collect twice.

The manual `cron-ingest.yml` workflow also accepts an optional `feed_url` with
`source=news` and `fetch_only=true` to add a source and refresh without AI drafting.
Its existing protected server credentials stay within Actions. A successful URL
check is not a successful fetch: check the per-feed count/error after ingestion.
If the configured registry is unavailable, news RSS collection fails closed to
preserve operator pauses; repair the registry/API and retry `source=news`.
Public feed excerpts can substitute for inaccessible linked pages. This does not
supply paid email-only text or bypass a publisher's private feed credentials.

For a bounded repair, use `source=news:<curated-source-id>` with the required
lookback and `fetch_only=true`; it honors managed overrides and pauses while
recording the individual publication's fetch receipt.

API releases initialize migration `0031_feed_source_archives.sql` through the deployed
Worker's existing D1 binding and operator authorization. This fixed operation
accepts only the compiled 0030/0031 registry migrations, applies 0030 first when
needed, checks schema, and records the usual Wrangler
migration receipt in the same batch. Repeated releases preserve sources and
pauses. A recorded migration with a missing/incompatible table fails closed;
it does not recreate an empty registry. The deployment workflow reads the
registry back before reporting success. General remote migrations retain the
manual Wrangler path; no new D1 management token permission is required for this
one publication-source table.

Before Brief precomputation, a bounded operator research pass uses leads from
the canonical retained Reddit archive and recent retained primary reporting.
Community leads never count as proof. A generated report needs an independent
verification of every visible factual field, exact retained passage references,
and the existing primary-plus-independent-origin publication gate. Digest,
published claim, supporting links and model audit commit atomically. Insufficient
proof stays quiet; model/storage failures are recorded as unavailable. The
gateway uses the existing free-AI binding with model `auto`. No private mailbox
or alternate Reddit collection is introduced.

## Diagnosing a zero-draft day

A zero-draft run can exit 0 even when it produces no useful edition. These
receipts distinguish missing inputs, model decisions, proof failures and delivery:

- The run receipt (returned by `pipeline`, and stored in the `ingest_runs.notes`
  column) carries `candidates_generated`, `candidates_rejected_no_proof`, and a
  per-clause breakdown: `candidates_rejected_thin_evidence_urls`,
  `candidates_rejected_single_evidentiary_origin`,
  `candidates_rejected_single_provider`. `candidates_generated: 0` means no
  candidate reached proof checking; generation may have been skipped, failed,
  deliberately declined publication, or returned an empty batch. A high
  `candidates_rejected_single_evidentiary_origin` means the model returned
  candidates whose proofs were never marked aligned against distinct origins.
- `candidates_admitted_single_provider_authoritative` counts drafts that cleared
  the gate on two authoritative primary documents sharing one host (two SEC
  filings on `sec.gov`). It is an observation, not a failure.
- `clusters_reaching_generation` counts the proof-bearing stories actually
  handed to the generator, before any model call. Read it *with*
  `candidates_generated`: `clusters_reaching_generation: 0` means clustering had
  nothing to write about (look upstream at `events_no_entity` /
  `events_low_cluster`), while a high cluster count with a near-zero
  `candidates_generated` means the model saw plenty and declined it — usually
  because the surviving clusters are machine-generated churn (nightly build
  tags, model-upload batches, near-identical job requisitions) rather than
  reportable developments.
- `pipeline` prints a `::warning title=zero signal drafts::` annotation on
  stderr when a run fetched events yet drafted nothing, so the GitHub run page
  shows the drought instead of a silent green tick.
- `llm_runs.reason` records individual outcomes: `publish_false` is a deliberate
  decline, `ok:0/N` is a completed batch with no retained candidates, and
  `invalid_json` is an unusable model response. Inspect these existing audit
  records before changing prompts or adding diagnostics. An accepted audit row
  does not mean a signal was created or published.

Every generated candidate still needs verified independent support to pass the
ingestion proof gate, including low-confidence candidates. Retained source
events remain available when no candidate clears that gate.

## Delivery failures and recovery

In API mode, `signals_drafted` counts only acknowledged upserts. A protected
replay is a valid skip. Transport errors, failure receipts and malformed
acknowledgements increment `signals_delivery_failed` and `errors`; the pipeline
and backfill CLIs exit 4 even when other candidates were delivered successfully.
`signals_recovered` and `recovery_paths` report separately saved candidates,
never delivered drafts. If the recovery write also fails, the delivery error
remains and no recovery path is claimed.

The writer creates unique markdown files in `signal-recovery/` under its current
working directory. It never uses the published `signals/` tree for API-failure
recovery. GitHub's ingestion and backfill workflows upload only those recovery
files as `signal-recovery-<run-id>-<attempt>` artifacts, retained for 14 days.
Download them before expiry, inspect the failed run and existing signal status,
then retry the bounded source after repairing delivery. A timeout can occur
after the server committed, so a missing acknowledgement does not prove that
the database is empty. Do not bulk-import recovery files or replace reviewed
signals to make a run green.

The manual Modal entry points return the same failure counters, but their local
recovery paths are ephemeral; GitHub artifact retention does not cover Modal.

## Quick checks

Start with the read-only source diagnostic. It never prints secret values.
Production ingest/backfill should fail early unless persistence and SEC identity
are present:

```bash
pnpm source:diagnose
cd python/ingest && uv run python -m high_signal_ingest.source_diagnose \
  --require-persistence --require-sec-identity
```

`API_BASE` + `ADMIN_TOKEN` are the persistence pair. Without them, source fetches
can succeed while `events`, `ingest_runs`, `/data`, and quote history stay
unchanged.

For grouped selectors (`all`, `weekly`, `monthly`, or `context`), `ingest_runs`
contains both the aggregate row and per-adapter receipts linked by the `notes`
parent-run marker. This distinguishes an adapter that ran with zero yield from
one that failed or was not scheduled.

```bash
# Recent ingest activity, by source (last 7 days)
wrangler d1 execute high-signal-db --remote --config workers/api/wrangler.toml \
  --command "SELECT source, count(*) runs, sum(errors) errors, sum(signals_drafted) drafted
             FROM ingest_runs
             WHERE started_at >= unixepoch('now','-7 days')
             GROUP BY source ORDER BY runs DESC"

# Last 20 errors in detail
wrangler d1 execute high-signal-db --remote --config workers/api/wrangler.toml \
  --command "SELECT started_at, source, errors, error_sample
             FROM ingest_runs
             WHERE errors > 0
             ORDER BY started_at DESC LIMIT 20"

# Events fetched in the last 24 h, per source
wrangler d1 execute high-signal-db --remote --config workers/api/wrangler.toml \
  --command "SELECT source, count(*) n FROM events
             WHERE ingested_at >= unixepoch('now','-1 day')
             GROUP BY source ORDER BY n DESC"

# Recent generation decisions, without request or response bodies
wrangler d1 execute high-signal-db --remote --config workers/api/wrangler.toml \
  --command "SELECT datetime(created_at,'unixepoch') created_utc,
                    model, prompt_version, accepted, reason
             FROM llm_runs
             WHERE created_at >= unixepoch('now','-1 day')
             ORDER BY created_at DESC LIMIT 20"
```

Stored timestamps are Unix seconds. The protected `/admin/audit/summary` route
provides aggregate audit counts; it does not expose per-request reasons.

## Triage

1. **No new `ingest_runs` rows since the last cron tick.**
   - The workflow didn't run, or `API_BASE` / `ADMIN_TOKEN` aren't set for that
     runtime. Check the GitHub Actions job first; it runs `source_diagnose
     --require-persistence --require-sec-identity` before ingest. Audit pushes
     are best-effort and log on failure — see
     `python/ingest/src/high_signal_ingest/audit.py`.

2. **Rows exist but `events_fetched = 0` for one source.**
   - Source-specific outage. Inspect the per-source module under
     `python/ingest/src/high_signal_ingest/sources/` for HTTP error handling.
     `news` and `gdelt` are most flaky.

3. **`errors > 0` with `generate <entity>:` in `error_sample`.**
   - LLM call failed for that cluster. Check `llm_runs.created_at` within the
     ingest run's time window for token usage and failure reason. Common cause: AI gateway
     rate limit; rerun the single source with
     `uv run python -m high_signal_ingest.pipeline --source <s> --days <n>`.

4. **A candidate exists but no remote draft was acknowledged.**
   - Inspect `signals_delivery_failed`, `recovery_paths` and the existing signal
     status first. API ingestion writes directly to D1; recovery markdown is not
     evidence of delivery. A protected replay skip is expected. The separate
     disk importer must not be used to overwrite reviewed records.

## Recovery

- **Retry a bounded source.** Inspect the retained `events` by `fetch_run_id`,
  repair the demonstrated failure and rerun that source. There is no exact-run
  replay CLI; a new fetch has new provenance. Preserve existing audit rows.
- **Recheck the disk importer.** An explicitly approved
  `pnpm signals:sync:remote --force` bypasses only the local content-hash cache.
  Its guarded upserts still preserve published, corrected and killed records;
  it is not a way to bypass review protection or replay recovery artifacts.
- **Correct a reviewed signal.** Preserve its markdown and stored proof. Add a
  new correction that cites the original and follow the normal review workflow;
  do not delete history or replace the original row.

### Incremental seven-day raw archive

Simulate the last aging window on two completed local snapshots. This default
mode uses an in-memory ledger and object store and makes zero remote requests.

```sh
node scripts/rolling-raw-archive.mjs --events-snapshot /private/events.sqlite --documents-snapshot /private/documents.sqlite
```

For actual capture, the operator must pass `--apply-archive`, a private SQLite
`--ledger`, and a credential-free Wrangler JSON `--config` with explicit remote
`DB` and private Standard `RAW_HISTORY` bindings. Set `--storage-budget-bytes`,
`--monthly-class-a` and `--monthly-class-b` to this writer's remaining
allocation after reserving space and operations for existing backups and every
other account workload. The ledger pins the database and bucket, reserves the
run's worst-case usage before cloud access and records actual consumption on
success. Failed attempts keep their reservation pending reconciliation.

Each feed can advance 8,192 new rows per pass in 128-row indexed pages. Two
additional pages per feed revisit deferred records and repair backdated changes.
The daily default is bounded at 16,896 rows examined, 132 segment PUTs, 132
GETs and 16 MiB of compressed uploads. At one pass per day for 31 days this
caps requests at 4,092 per class. A thirty-day source measurement saw 188,146
rows age out, with 8,034 on the peak day. An unscheduled operator simulation
can be run for a past day using `--as-of`. Select `--pages`, `--page-size` and
`--max-packed-bytes` to lower the daily bounds. A UTC date permits one remote
attempt, including an interrupted attempt. The allocation across all dates
is capped at 200,000,000 compressed bytes for this operator ledger.

A row stays deferred until every applicable publication, ingestion, creation
and fetch timestamp is older than seven days. An unchanged revision needs no
R2 operation. Each gzip segment contains the original rowid, every column and
the linked source document's captured canonical URL. The ledger commits only
after R2 readback verifies compressed SHA-256 and exact decoded bytes. For
a consumer, `nextRetirementBatch(ledger)` verifies the local copy, skips
superseded rows and exposes external document IDs and URLs without a second
cloud read. Defer unresolved document IDs. Acknowledge a batch with
`acknowledgeRetirementBatch` only after every row has been processed or
durably deferred.

The R2 capture driver is manually invoked. A separate
retirement transaction must still compare all live source values, recheck
the linked document URL, verify inbound references from outside the batch,
and check the current publication/citation inventory. Review backlog and
shared account allowances before scheduling deletion.


For owner-local forward preparation, run
`node scripts/rolling-raw-local-capture.mjs /private/path/installation.json`
from the Mac scheduler. The private installation file identifies a single
read-only-use D1 binding config (`readBindings`), a dedicated owner-only local
directory (`privateRoot`), the exact installed Wrangler package metadata file
and version (`wranglerPackage`, `pinnedWrangler`), and the inclusive Unix epoch
at the end of the preceding archive (`fromEpoch`). The input binding contains
only `DB`. The scheduled reader permits indexed SELECTs and raw table schema
queries, records Cloudflare physical row metrics for each query, and stops
before starting another query once the read budget is reached. The daily
limits are 145 statements and 100,000 measured D1 rows with a 1,024-row
reservation for the upcoming bounded query. Each UTC date gets one attempt.

Verified gzip objects, the SQLite ledger and a `latest.json` receipt live on
the owner's disk. The separate `owner-local-only:` identity prevents these
receipts being consumed as verified remote objects. An operator can decompress
a local segment to recover its original row values. Remote retirement requires
its own durable R2 copy and publication checks.

### Remote promotion and citation-aware retirement

The operator libraries have native D1/R2 integration coverage. Production uses
the owner-local preparation stage. Activating the remote stages requires
an authoritative account allowance, verified private Standard bucket, a current
publication corpus, and an exclusive release lease shared by every publisher.

1. Pass a current allocation for storage and monthly operations to
   `promoteLocalSegments`. It reads the exact staged gzip from the owner's disk,
   verifies its receipt, uploads with a create-only condition and reads it back.
   Only a matching R2 response can advance the separate remote ledger. Promotion
   needs no D1 queries. Ambiguous attempts retain their budget reservation.
2. Check the schema hash against the operator's reviewed schema and open a
   retirement window. The maximum window is 30 minutes with one attempt per
   UTC date and a 4,097-entry changes ceiling. Its observers cover 26
   publication surfaces plus event/document relationships. Closing the window
   removes the observers. They stop writing after expiration even if the host
   loses power. `closeExpiredWindow` verifies the ledger's matching token and
   each observer before removing a stranded window.
3. Collect the reviewed external artifacts and archived alias graph under the
   active release lease. Recheck the deployed build, static edition and private
   edition pointer. Include published KV/R2 content, static Briefs and editorial
   history. The collector includes changes since the historical baseline,
   scans current ID and URL relationships, and follows normalized publication
   URLs and transitive document links. The scan stops above 1.2 million
   physical rows or 512 MiB of returned data.
4. Call `retireNext` only while publication remains serialized. Source values,
   both event clocks, all document clocks, incoming event links, the complete
   SQLite catalog and the citation changes watermark are checked in the
   DELETE statement. A changed watermark requires `inventory.refresh()`.
   Unknown ID formats and unresolved document relationships stay online.
5. Before releasing new citations, use `restoreNewCitations` until complete.
   Recovery verifies the retained local object against its remote checksum
   and preserves any authoritative current row. A physical rowid conflict,
   missing proof, missing document parent or lost publication lease stops
   release. Prior snapshot generations still require their own resolver.

The cross-publisher lease and restoration hook for all archive generations are
integration requirements. A public marker sampled between D1 statements cannot
provide mutual exclusion. This module exports no remote command or scheduled
activation.
