import { describe, expect, it, vi } from 'vitest';
import { planBriefRecovery } from '../lib/brief-recovery';
import { workflowsDueAt } from '../lib/workflow-scheduler';

const published = (editionDate: string) => async () => editionDate;
const complete = async () => null;
const slots = (day: string) =>
  Array.from({ length: 48 }, (_, i) => new Date(Date.parse(day + 'T00:00:00Z') + i * 1800000));

describe('static daily Brief scheduling', () => {
  it('skips a delayed validation after the IST day changes', async () => {
    const at = new Date('2026-12-04T04:00:00Z');
    const ensure = vi.fn(async () => {});
    const planned = await planBriefRecovery(
      at,
      workflowsDueAt(at),
      ensure,
      published('2026-12-03'),
      complete,
      new Date('2026-12-04T19:00:00Z')
    );
    expect(planned.some((v) => v.purpose === 'validate')).toBe(false);
    expect(ensure).not.toHaveBeenCalled();
  });

  it('uses one qualified candidate check each weekday and leaves an already published edition untouched', async () => {
    const ensure = vi.fn(async () => {});
    const markers = vi.fn();
    for (const day of ['2026-12-03', '2026-12-04']) {
      const daily: string[] = [];
      for (const at of [...slots(day), new Date(day + 'T00:17:00Z')]) {
        const date = at.getUTCHours() === 4 && at.getUTCMinutes() === 0 ? '2026-12-02' : day;
        markers.mockImplementation(published(date));
        const planned = await planBriefRecovery(at, workflowsDueAt(at), ensure, markers, complete);
        const validator = planned.find((v) => v.purpose === 'validate');
        if (validator) {
          expect(planned[0]).toEqual(validator);
          daily.push(at.toISOString().slice(11, 16));
        }
        expect(planned.some((v) => v.inputs?.['fetch_only'] === 'true')).toBe(false);
      }
      expect(daily).toEqual(['04:00']);
    }
    expect(ensure).toHaveBeenCalledTimes(2);
    expect(markers).toHaveBeenCalledTimes(8);
  });

  it('rechecks regional candidates at the final slot after a published-day failure', async () => {
    const at = new Date('2026-12-04T04:00:00Z');
    const ensure = vi.fn(async () => {});
    const check = vi.fn(async () => {
      throw new Error('KV read unavailable');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const plan = await planBriefRecovery(
        at,
        workflowsDueAt(at),
        ensure,
        published('2026-12-04'),
        check
      );
      expect(plan.map((v) => v.purpose)).toEqual(['digg', 'mts']);
      expect(check).toHaveBeenCalledOnce();
      for (const time of ['04:30', '05:00', '05:30', '06:00']) {
        const next = new Date(`2026-12-04T${time}:00Z`);
        const due = await planBriefRecovery(
          next,
          workflowsDueAt(next),
          ensure,
          published('2026-12-04'),
          check
        );
        expect(due.map((v) => v.purpose)).toEqual(['digg', 'mts']);
        expect(check).toHaveBeenCalledTimes(time < '05:30' ? 1 : 2);
      }
      expect(ensure).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('recovers a missed validation, refreshes old evidence only once and stops after the bounded window', async () => {
    const ensures: string[] = [];
    const validations: string[] = [];
    const refreshes: string[] = [];
    for (const at of slots('2026-12-04')) {
      const time = at.toISOString().slice(11, 16);
      const planned = await planBriefRecovery(
        at,
        workflowsDueAt(at),
        async () => {
          ensures.push(time);
        },
        published('2026-12-03'),
        complete
      );
      if (planned[0]?.purpose === 'validate') validations.push(time);
      const refresh = planned.find((v) => v.inputs?.['fetch_only'] === 'true');
      if (refresh) {
        expect(refresh).toEqual({
          workflow: 'cron-ingest.yml',
          purpose: 'ingest',
          inputs: { days: '1', source: 'news', fetch_only: 'true' },
        });
        refreshes.push(time);
      }
    }
    expect(ensures).toEqual(['04:00', '04:30', '05:30']);
    expect(validations).toEqual(ensures);
    expect(refreshes).toEqual(['05:00']);
  });

  it('keeps the remaining stages when a recovery fails and avoids speculative ingestion on marker failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const fetcher = async () => {
        throw new Error('timeout');
      };
      const ensure = vi.fn(async () => {
        throw new Error('D1 unavailable');
      });
      const planned = async (hour: string) => {
        const at = new Date(`2026-12-04T${hour}:00Z`);
        return (await planBriefRecovery(at, workflowsDueAt(at), ensure, fetcher, complete)).map(
          (v) => v.purpose
        );
      };
      expect(await planned('04:00')).toEqual(['validate', 'digg', 'mts']);
      expect(await planned('05:00')).toEqual(['digg', 'mts']);
      expect(await planned('05:30')).toEqual(['validate', 'digg', 'mts']);
      expect(await planned('06:00')).toEqual(['digg', 'mts']);
      expect(ensure).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
