// Daily schedule + automatic retries.
// The calendar reward can open a little later than the scheduled time, and the network can hiccup.
// Accounts that come back pending (or failed for a non-login reason) are retried every
// `retryMinutes`, up to `retryMax` times.
import { Cron } from 'croner';
import { isEnabled, type Account, type AccountResult } from './claim.js';
import type { Logger } from './log.js';
import { ClaimInProgressError, type Runner } from './runner.js';
import type { RunRecord, Store } from './store.js';

export interface SchedulerStatus {
  running: RunRecord | null;
  retry: { at: string; ids: string[]; attempt: number; max: number } | null;
  cron: { schedule: string; timezone: string; nextRun: string | null } | null;
}

export interface Scheduler {
  /** Sets (or with null, removes) the daily schedule. Without a timezone it uses local time. */
  setSchedule(expr: string | null, timezone?: string): void;
  status(): SchedulerStatus;
  /** Runs the given accounts now; their unfinished results feed into the retry list. */
  runManual(accounts: Account[], wait: boolean): Promise<RunRecord>;
  /** Runs all enabled accounts as a scheduled run (cron or catch-up), with retries. */
  runScheduled(trigger: string): Promise<void>;
  stop(): void;
}

const needsRetry = (r: AccountResult) =>
  r.pending || (!r.ok && !/Login failed|user does not exist|Store access blocked/i.test(r.error ?? ''));

export function createScheduler(opts: {
  store: Store;
  runner: Runner;
  log: Logger;
  retryMinutes?: number;
  retryMax?: number;
}): Scheduler {
  const { store, runner, log } = opts;
  const retryMinutes = opts.retryMinutes ?? 30;
  const retryMax = opts.retryMax ?? 8;
  let job: Cron | undefined;
  let jobInfo: { schedule: string; timezone: string } | undefined;
  let retry: { at: string; ids: string[]; attempt: number; timer: NodeJS.Timeout } | null = null;

  function scheduleRetry(ids: string[], attempt: number, delayMinutes = retryMinutes) {
    if (retry) clearTimeout(retry.timer);
    retry = null;
    if (ids.length === 0) return;
    if (attempt > retryMax) {
      log(`retry: giving up on ${ids.join(', ')} after ${retryMax} retries`);
      return;
    }
    const at = new Date(Date.now() + delayMinutes * 60_000);
    const timer = setTimeout(() => void run(`retry ${attempt}/${retryMax}`, ids, attempt), at.getTime() - Date.now());
    retry = { at: at.toISOString(), ids, attempt, timer };
    log(`retry ${attempt}/${retryMax} for ${ids.join(', ')} at ${retry.at}`);
  }

  async function run(trigger: string, ids: string[] | null, attempt: number) {
    try {
      const all = (await store.readAccounts()).filter(isEnabled);
      const accounts = ids ? all.filter((a) => ids.includes(a.id)) : all;
      if (accounts.length === 0) return scheduleRetry([], attempt);
      const result = await runner.start(accounts, trigger).done;
      scheduleRetry(result.results.filter(needsRetry).map((r) => r.id), attempt + 1);
    } catch (err) {
      if (err instanceof ClaimInProgressError) {
        // A manual run is going on; try again shortly with the same set.
        return scheduleRetry(ids ?? (await store.readAccounts()).filter(isEnabled).map((a) => a.id), attempt, 5);
      }
      log(`${trigger}: failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    setSchedule(expr, timezone) {
      job?.stop();
      job = undefined;
      jobInfo = undefined;
      if (!expr) return;
      job = new Cron(expr, { timezone, protect: true }, () => void run('scheduled', null, 1));
      jobInfo = { schedule: expr, timezone: timezone ?? 'local' };
    },

    status: () => ({
      running: runner.current(),
      retry: retry ? { at: retry.at, ids: retry.ids, attempt: retry.attempt, max: retryMax } : null,
      cron: job && jobInfo ? { ...jobInfo, nextRun: job.nextRun()?.toISOString() ?? null } : null,
    }),

    async runManual(accounts, wait) {
      const { run: live, done } = runner.start(accounts, 'manual');
      // Fold this run's outcome into the pending retry list (drop accounts it fixed, add ones still pending).
      const settled = done.then((r) => {
        const ranIds = new Set(r.accountIds);
        const stillPending = r.results.filter(needsRetry).map((x) => x.id);
        const others = (retry?.ids ?? []).filter((id) => !ranIds.has(id));
        const ids = [...new Set([...others, ...stillPending])];
        if (ids.join() !== (retry?.ids ?? []).join()) scheduleRetry(ids, retry?.attempt ?? 1);
        return r;
      });
      return wait ? await settled : live;
    },

    runScheduled: (trigger) => run(trigger, null, 1),

    stop() {
      job?.stop();
      if (retry) clearTimeout(retry.timer);
      retry = null;
    },
  };
}
