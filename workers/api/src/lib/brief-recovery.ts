import { istDay } from '@high-signal/shared';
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
  readPublishedDay: () => Promise<string | null>,
  checkPublishedCandidates: () => Promise<unknown>,
  executedAt: Date = scheduledAt
): Promise<ScheduledWorkflow[]> {
  const time = scheduledAt.toISOString().slice(11, 16);
  if (!['04:00', '04:30', '05:00', '05:30'].includes(time)) return workflows;

  const regular = workflows.filter((workflow) => workflow.purpose !== 'validate');
  if (istDay(executedAt) !== istDay(scheduledAt)) return regular;
  let missing: boolean | undefined;
  try {
    const receipt = await readPublishedDay();
    const today = istDay(scheduledAt);
    if (receipt && /^\d{4}-\d{2}-\d{2}$/.test(receipt) && receipt <= today)
      missing = receipt < today;
  } catch (error) {
    console.warn('[cron] static edition marker unavailable', error);
  }
  if (missing === false) {
    // One final indexed check catches a missed or incomplete first pass.
    // A complete regional set skips the rebuild on both ticks.
    if (time === '04:00' || time === '05:30') {
      try {
        await checkPublishedCandidates();
      } catch (error) {
        console.error('[cron] published API candidate check failed', error);
      }
    }
    return regular;
  }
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
