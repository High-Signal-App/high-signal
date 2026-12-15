#!/usr/bin/env node
// Concurrent test runner for the high-signal monorepo.
//
// The previous root `test` script chained ~14 suites with `&&`, so every suite
// paid the full tsx cold-start serially (~10s wall, dominated by startup, not
// assertions). This runner spawns the same suites concurrently with a worker
// pool capped at the CPU count, aggregates pass/fail, prints captured output
// for failures, and exits non-zero if any suite fails.
//
// Intentionally NOT vitest — these suites are plain tsx scripts that assert and
// `process.exit(1)` on failure; a runner is a far smaller change than a migration.

import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

// Each job: { name, cmd, args }. tsx suites run directly via the local tsx bin;
// the workers/api vitest suite runs through pnpm so it uses the package config.
const TSX_SUITES = [
  ['seed-d1-additive', 'scripts/seed-d1.test.ts'],
  ['current-brief', 'apps/web/scripts/current-brief.test.ts'],
  ['reader-capture', 'apps/reader/scripts/capture-brief.test.ts'],
  ['traffic-summary', 'scripts/traffic-summary.test.ts'],
  ['app-health-worker', 'scripts/app-health-worker.test.ts'],
  ['app-health-ping', 'apps/web/scripts/ping.test.ts'],
  ['app-health-browser', 'scripts/app-health-browser.test.ts'],
  ['track-record-summary', 'scripts/track-record-summary.test.ts'],
  ['signals', 'scripts/sync-signals.test.ts'],
  ['signals:auto-publish', 'scripts/auto-publish-rules.test.ts'],
  ['signals:judge-transport', 'scripts/auto-publish-transport.test.ts'],
  ['access-jwt', 'apps/web/scripts/access-jwt.test.ts'],
  ['seo', 'scripts/seo-json-ld.test.ts'],
  ['feed-data-parity', 'scripts/feed-data-parity.test.ts'],
  ['stock-data-consumers', 'scripts/stock-data-consumers.test.ts'],
  ['market-snapshot', 'scripts/market-snapshot.test.ts'],
  ['claim-provenance', 'scripts/claim-provenance.test.ts'],
  ['publishability', 'scripts/publishability.test.ts'],
  ['evidence-ranking', 'scripts/evidence-ranking.test.ts'],
  ['company-universe-web-artifact', 'scripts/company-universe-web-artifact.test.ts'],
  ['company-universe-supplements', 'scripts/company-universe-supplements.test.ts'],
];

const tsxBin = resolve(ROOT, 'node_modules/.bin/tsx');

// Plain-node test suites (no tsx cold-start cost). These run alongside the
// tsx suites; the runner spawns them concurrently just like the others.
const NODE_SUITES = [
  ['historical-record-runtime', 'scripts/historical-record-runtime.test.mjs'],
  ['historical-objects', 'scripts/historical-objects.test.mjs'],
  ['rolling-raw-archive', 'scripts/rolling-raw-archive.test.mjs'],
  ['stock-explorer', 'scripts/stock-explorer.test.mjs'],
  ['community-research', 'scripts/research-community-brief.test.mjs'],
  ['public-discovery', 'scripts/public-discovery.test.mjs'],
  ['public-markdown-preserve', 'scripts/public-markdown-preserve.test.mjs'],
  ['public-record-markdown', 'scripts/public-record-markdown.test.mjs'],
  ['public-record-html', 'scripts/public-record-html.test.mjs'],
  ['attention-edition', 'scripts/attention-edition/edition-checksums.test.mjs'],
  ['reader-publication', 'scripts/reader-publication.test.mjs'],
  ['worker-health-runtime', 'apps/web/scripts/worker-health-runtime.test.mjs'],
  ['cache-workload', 'scripts/cache-workload.test.mjs'],
  ['brief-history-archive', 'scripts/build-brief-history-archive.test.mjs'],
  ['brief-fallback-cache', 'scripts/brief-fallback-cache.test.mjs'],
  ['abuse-guard', 'scripts/abuse-guard.test.mjs'],
  ['footer-contract', 'apps/web/scripts/footer-contract.test.mjs'],
  ['agent-markdown', 'scripts/agent-markdown.test.mjs'],
  ['automation-coverage', 'scripts/automation-coverage.test.mjs'],
  ['foundry-evidence', 'scripts/foundry-evidence.test.mjs'],
  ['foundry-safe-actions', 'scripts/foundry-safe-actions.test.mjs'],
  ['idempotency-guards', 'scripts/idempotency-guards.test.mjs'],
  ['worker-cache-policy', 'scripts/worker-cache-policy.test.mjs'],
  ['worker-routing', 'scripts/worker-routing.test.mjs'],
  ['verify-mcp-consumer', 'scripts/verify-mcp-consumer.test.mjs'],
  ['verify-daily-brief', 'scripts/verify-daily-brief.test.mjs'],
  ['inspect-signal-evidence', 'scripts/inspect-signal-evidence.test.mjs'],
  ['research-community-brief', 'scripts/research-community-brief.test.mjs'],
  ['public-corpus', 'scripts/public-corpus-policy.test.mjs'],
  ['public-sitemap', 'scripts/public-sitemap.test.mjs'],
  ['articles-discovery', 'apps/web/scripts/articles-discovery.test.mjs'],
  ['review-sample', 'scripts/review-sample.test.mjs'],
  ['public-corpus-receipt', 'scripts/public-corpus-receipt.test.mjs'],
  ['reddit-daily-archive', 'scripts/reddit-daily-archive.test.mjs'],
  ['scheduled-data-workflows', 'scripts/scheduled-data-workflows.test.mjs'],
];

const jobs = [
  // Workspace package tests (equivalent to the old `pnpm -r test`; only
  // workers/api defines a `test` script today — a Vitest run).
  { name: 'workers/api (vitest)', cmd: 'pnpm', args: ['-r', 'test'] },
  ...TSX_SUITES.map(([name, file]) => ({ name, cmd: tsxBin, args: [file] })),
  ...NODE_SUITES.map(([name, file]) => ({ name, cmd: 'node', args: [file] })),
];

const concurrency = Math.max(1, Math.min(jobs.length, availableParallelism()));

function runJob(job) {
  return new Promise((resolveJob) => {
    const started = Date.now();
    const child = spawn(job.cmd, job.args, {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', (error) => {
      resolveJob({
        job,
        code: 1,
        ms: Date.now() - started,
        stdout,
        stderr: `${stderr}\n${error.message}`,
      });
    });
    child.on('close', (code) => {
      resolveJob({ job, code: code ?? 1, ms: Date.now() - started, stdout, stderr });
    });
  });
}

async function main() {
  const startedAt = Date.now();
  const results = [];
  let cursor = 0;

  async function worker() {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      process.stdout.write(`  → ${job.name}\n`);
      const result = await runJob(job);
      results.push(result);
      const status = result.code === 0 ? 'PASS' : 'FAIL';
      process.stdout.write(`  ${status} ${job.name} (${(result.ms / 1000).toFixed(1)}s)\n`);
    }
  }

  console.log(`Running ${jobs.length} test suites with concurrency ${concurrency}...\n`);
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const failures = results.filter((r) => r.code !== 0);

  if (failures.length) {
    console.log(`\n${'='.repeat(60)}\nFAILURES (${failures.length})\n${'='.repeat(60)}`);
    for (const f of failures) {
      console.log(`\n----- ${f.job.name} (exit ${f.code}) -----`);
      if (f.stdout.trim()) console.log(f.stdout.trimEnd());
      if (f.stderr.trim()) console.error(f.stderr.trimEnd());
    }
  }

  const passed = results.length - failures.length;
  const totalMs = Date.now() - startedAt;
  console.log(
    `\n${failures.length ? '✗' : '✓'} ${passed}/${results.length} suites passed in ${(totalMs / 1000).toFixed(1)}s`
  );

  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
