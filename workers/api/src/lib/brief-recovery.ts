import { dailyPublicationStatus } from '@high-signal/shared/daily-publication-status.mjs';
import type { ScheduledWorkflow } from './workflow-scheduler';

const validate: ScheduledWorkflow = { workflow: 'cron-validate-brief.yml', purpose: 'validate' };
const refreshNews: ScheduledWorkflow = {
  workflow: 'cron-ingest.yml',
  purpose: 'ingest',
  inputs: { source: 'news', days: '1', fetch_only: 'true' },
};

/**
 * The publisher normally writes the candidate at 03:30 UTC. Only the morning
 * validation window may recover it. The immutable static marker is independent
 * of the D1 candidate and of optional work in the publishing workflow.
 */
export async function planBriefRecovery(
  scheduledAt: Date,
  workflows: ScheduledWorkflow[],
  ensureCandidate: () => Promise<void>,
  fetcher: typeof fetch = fetch
): Promise<ScheduledWorkflow[]> {
  const time = scheduledAt.toISOString().slice(11, 16);
  if (!['04:00', '04:30', '05:00', '05:30'].includes(time)) return workflows;

  const regular = workflows.filter((workflow) => workflow.purpose !== 'validate');
  let missing: boolean | undefined;
  try {
    missing = (await dailyPublicationStatus(fetcher, scheduledAt)).ready;
  } catch (error) {
    console.warn('[cron] static edition marker unavailable', error);
  }
  if (missing === false) return regular;
  // The two-hour material-evidence limit can expire between retries. Refresh
  // the news feed once, without drafting, only for a confirmed missing edition.
  if (time === '05:00') return missing ? [refreshNews, ...regular] : regular;

  try {
    await ensureCandidate();
  } catch (error) {
    // Preserve independent validator diagnostics and the other scheduled jobs.
    console.error('[cron] daily Brief recovery failed', error);
  }
  return [validate, ...regular];
}
