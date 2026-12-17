// Runs claims one batch at a time and records the results to history.
import { randomUUID } from 'node:crypto';
import { claimAll, formatResult, type Account, type VisitorFactory } from './claim.js';
import type { Logger } from './log.js';
import type { RunRecord, Store } from './store.js';

export class ClaimInProgressError extends Error {
  constructor() {
    super('A claim run is already in progress');
  }
}

export interface Runner {
  /** The run in progress, if any (its results fill in as accounts finish). */
  current(): RunRecord | null;
  /** Starts claiming in the background. Only one run at a time. */
  start(accounts: Account[], trigger: string): { run: RunRecord; done: Promise<RunRecord> };
}

export function createRunner(opts: {
  store: Store;
  createVisitor: VisitorFactory;
  log: Logger;
  onFinished?: (run: RunRecord) => void;
}): Runner {
  const { store, log } = opts;
  let current: RunRecord | null = null;

  return {
    current: () => current,
    start(accounts, trigger) {
      if (current) throw new ClaimInProgressError();
      const run: RunRecord = {
        id: randomUUID(),
        trigger,
        startedAt: new Date().toISOString(),
        total: accounts.length,
        accountIds: accounts.map((a) => a.id),
        results: [],
      };
      current = run;
      log(`${trigger}: claiming for ${accounts.length} account(s)`);

      const done = claimAll(accounts, opts.createVisitor, async (r) => {
        run.results.push(r);
        log(`${trigger}: ${formatResult(r)}`);
        await store.recordResult(r).catch((err) => log(`could not save result: ${err}`));
      })
        .catch((err) => {
          run.error = err instanceof Error ? err.message : String(err);
          log(`${trigger}: run failed: ${run.error}`);
        })
        .then(async () => {
          run.finishedAt = new Date().toISOString();
          current = null;
          await store.recordRun(run).catch((err) => log(`could not save run: ${err}`));
          log(`${trigger}: done, ${run.results.filter((r) => r.ok).length}/${run.total} succeeded`);
          opts.onFinished?.(run);
          return run;
        });

      return { run, done };
    },
  };
}
