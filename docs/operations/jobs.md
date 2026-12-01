---
title: Scheduled Jobs & Workflows
description: Reference for the GitHub Actions cron jobs and deploy workflows that run the daily pipeline. Schedules live in .github/workflows/*.yml — this page documents the ordering, intent, and dependencies.
---

# Scheduled Jobs & Workflows

> **Schedules are authoritative in code.** Cloudflare-dispatched timings live
> in `workers/api/src/lib/workflow-scheduler.ts` and the Worker cadence lives in
> `workers/api/wrangler.toml`; remaining native GitHub crons live in
> `.github/workflows/*.yml`. This page documents the *intent, ordering, and
> dependencies*. If it disagrees with code, fix this page.
>
> **Machine-readable inventory:** [`jobs.json`](jobs.json) is the
> automation-readiness registry consumed by `scripts/automation-coverage.mjs`
> and `scripts/foundry-evidence.mjs`. Every recurring path MUST appear there.
> Data durability and provenance live in [`data-durability.md`](data-durability.md).

## Daily pipeline order (IST; cron remains UTC)

The API Worker's Cloudflare `*/30` and exact `00:17 UTC` crons are the
authoritative scheduler for timing-critical workflows. It dispatches
GitHub Actions through their `workflow_dispatch` entry points using a
repository-scoped Actions-write token.
Migration `0024` stores one lease per workflow/time slot, so a retried Worker
event cannot create duplicate runs. The matching native GitHub `schedule`
entries are intentionally absent; restoring them would create a dual scheduler.
`GITHUB_WORKFLOW_TOKEN` is mirrored from High Signal's `prod` Infisical project
to the API Worker and expires on 2027-08-28; rotate both copies before then.

The daily cycle is sequenced so each stage consumes the previous stage's output:

| Time (IST / UTC) | Workflow | Intent |
| --- | --- | --- |
| 05:47 / 00:17 | `cron-reddit-archive.yml` | Capture one exact prior-24-hour window from the complete curated subreddit roster (currently 99), preserve posts plus relevance-filtered comment trees as compact Zstd-22 JSONL packs in private R2, and publish a compressed event export for High Signal and approved sibling consumers. Successful collection also refreshes private Reddit Insights snapshots. Manual dispatch can run the 10-community canary or refresh snapshots only without collecting Reddit. |
| 06:30 / 01:00 | `cron-source-cadences.yml` | Fetch-only macro-rate and crypto on-chain context; no signal drafting. |
| 08:00 / 02:30 | `cron-ingest.yml` | Bounded 28-source `--source all --days 1` ingest run → events → draft signals. |
| 09:00 / 03:30 | `cron-publish.yml` | Mandatory shared publishability gate plus semantic/origin-aware claim judge; then authenticated brief rebuild and reader-facing freshness verification. The workflow cannot stay green with an empty public edition. |
| 09:30 / 04:00 | `cron-validate-brief.yml` | Assert the edition is dated today in IST and its newest material evidence is under two hours old. |
| After successful validation | `publish-reader.yml` | Publish the qualified edition once per IST day as Cloudflare static assets. A failed build keeps the prior edition online. |
| 14:30 / 09:00 | `cron-backtest.yml` | Read a bounded event/signal window through the operator API, replay convergence labels → next-24h hit-rates → `workers/api/src/lib/label-backtest.json`. Well clear of `cron-equities` (21:30 UTC). The commit ships with the next manual API deploy. |
| NSE after close + late retry; other markets after US close | `cron-equities.yml` | Canonical equity ingress: complete NSE CM master/bhavcopy → verified private archive; non-NSE yfinance + retained NSE rows → shared consumer projection. Exact schedules live in the workflow. A missing session stays explicitly missing. Feature-branch schedule awaits main activation; derived web commits ship with the next manual deploy. |
| 22:30 | `cron-score.yml` | Daily scoring for matured signal windows (after US market close). |

## High-frequency

| Cadence | Workflow | Intent |
| --- | --- | --- |
| Every 30m | `cron-digg.yml` | Poll five documented Digg feeds; material rank, velocity, or contributor crossings immediately trigger bounded original-source verification. Durable request/completion timestamps measure first-seen → candidate latency. Digg never enters evidence or confidence scoring. Cloudflare dispatches the GitHub workflow and D1 records each slot. |
| Every 30m | `cron-mts.yml` | Poll the documented public MTS Situations API; retain compact rank/reference history and immediately verify material rank, velocity, or source-breadth crossings against original publisher pages. MTS descriptions and post text are not mirrored, and MTS never enters evidence or confidence scoring. |
| Every 4h | `cron-markets.yml` | Prediction-market polling (`--source markets`: Polymarket / Manifold / Kalshi → `market_quotes`). Probabilities only—never equity prices or direct evidence. Metaculus is parked. |

## Weekly

| Day (UTC) | Workflow | Intent |
| --- | --- | --- |
| Sun 00:00 | `cron-source-cadences.yml` | Run the 7-source weekly group with a 14-day recovery window. |
| Mon 09:00 | `weekly.yml` | Quality check: runs `lint`, `typecheck`, `test`, `build` if the scripts exist. |

## Monthly

| Day (UTC) | Workflow | Intent |
| --- | --- | --- |
| Day 1, 00:30 | `cron-source-cadences.yml` | Run BLS, EIA, and global macro with a 120-day recovery window. |

## On-demand (`workflow_dispatch` only)

| Workflow | When to run |
| --- | --- |
| `backfill.yml` | Historical replay for track-record scoring (e.g. `gdelt,edgar` over a date range). |
| `backfill-sources.yml` | Wide-window backfill to populate D1 events for sources the daily `--days 1` cron leaves empty. Intentionally free (no AI key set → free-ai gateway / deterministic drafts). |
| `cron-source-cadences.yml` | Manually rerun the `context`, `weekly`, or `monthly` source group. |
| `deploy-web.yml` | Manually deploy `high-signal-web` with the dispatched Git SHA attached to the Worker version. |
| `deploy-api.yml` | Deploy `high-signal-api` Worker. |

The two manual application deploy workflows are `deploy-web.yml` and
`deploy-api.yml`. Daily Brief asset publication has its own workflow described
above. The former standalone annotation worker was decommissioned — annotation now runs
in-process via `annotateLightweightNlp` (see `packages/shared/src/nlp/`), so
there is no `workers/annotation` and no `deploy-annotation.yml`.

The web deploy smoke verifies Brief, Signals, Sources, Company Universe, the
agent catalog's canonical daily-dump and MCP resources, and the intentional
404s for removed products. The API deploy smoke verifies health, the daily
signals/evidence dump, the composed Daily Brief, and the exact three-tool MCP
contract.

Before either deploy is dispatched, the exact `main` SHA must have a successful
push-triggered CI run. A manual CI dispatch is useful diagnostics but does not
replace that release gate.

## Operator prerequisites

The cron jobs read secrets from GitHub Actions secrets. The persistence pair
that almost every cron needs is `API_BASE` + `ADMIN_TOKEN` (without them, source
fetches can succeed while `events`, `ingest_runs`, `/data`, and quote history
stay unchanged — see [`runbooks/ingest.md`](runbooks/ingest.md)). Other commonly
required secrets: `AI_API_KEY` / `AI_BASE_URL` / `AI_MODEL` (signal generation; falls back to
free-ai gateway / deterministic drafts when absent), `SEC_USER_AGENT` (EDGAR).
The backtest workflow uses `API_BASE` + `ADMIN_TOKEN` and requires no
Cloudflare account-level database credential.

Source-specific keys are listed in
[`source-catalog.md`](source-catalog.md) (the `Access` column) and in
`../../PROJECT_STATUS.md` ("Active source keys").

The Reddit archive additionally requires `REDDIT_CLIENT_ID`,
`REDDIT_CLIENT_SECRET`, `CLOUDFLARE_ACCOUNT_ID`, and an account-level token with
R2 Storage Edit permission. Prefer the dedicated `CLOUDFLARE_R2_API_TOKEN`;
the workflow falls back to `CLOUDFLARE_API_TOKEN` for compatibility. R2 access
is checked before Reddit collection so a storage-auth failure cannot consume a
full-roster API run. Scheduled runs use `ubuntu-latest`. A manual
dispatch may select `side-machine`, which requires an online GitHub Actions
runner with the cumulative labels `self-hosted`, `macOS`, `ARM64`, and
`high-signal`.

Each grouped source run writes one aggregate receipt plus one receipt per
adapter. A per-adapter row with `events_fetched=0, errors=0` means the adapter
ran successfully but produced no observations; `errors>0` means it failed after
bounded retries. On-demand, manual, and parked entries receive no scheduled
receipt.

## Why GitHub Actions (not Modal)

Modal was the original scheduler (2026-04-25) and was migrated to GitHub Actions
within one day (ADR-006 in [`../architecture/decisions.md`](../architecture/decisions.md)).
GitHub Actions is free for this workload, already in the repo, and the daily
ingest is CPU-bound (GLiNER entity extraction; optional FinBERT sentiment via an
undeclared `transformers` extra that falls back to rules when absent).
`python/ingest/modal_app.py` is kept only
for ad-hoc long backfills via `modal run`.

### Reddit Insights snapshot publication

The collection and redaction workflows publish bounded, author-minimized exports
to the existing private `reddit-insights-archive` bucket using the pinned Reddit
Insights publisher. Both publication jobs share a concurrency group. The
publisher discovers the canonical latest complete archive and rechecks every
published source manifest, replacing revised collections and renewing unchanged
24-hour leases. Missing expired derivatives are rebuilt from the verified source
archive; unavailable sources, permission failures and checksum mismatches still
fail publication. Collection failure does not extend serving leases. For a manual
refresh without ingestion, dispatch `cron-reddit-archive.yml` with
`refresh_snapshots_only=true`. Existing R2 credential references are reused;
no raw archive object is rewritten by publication.
