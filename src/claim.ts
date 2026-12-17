import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { CalendarDay, KopClient, TaskStatus, type PointsTask } from './kop.js';

/** One account: { "id": "AB12CD34", "pswd": "...", "label"?: "...", "enabled"?: false } */
export interface Account {
  id: string;
  pswd: string;
  label?: string;
  enabled?: boolean;
  country?: string;
}

export interface AccountResult {
  id: string;
  ok: boolean;
  /** ISO time the account finished. */
  at: string;
  nickname?: string;
  /**
   * 'not-open-yet': the server said "no gifts available" but today's Check-in task is still not done,
   *   i.e. the calendar day hasn't rolled over yet (it resets later than the points tasks).
   * 'ip-limit': the store refused because this IP address used up its daily calendar sign-ins.
   */
  calendar?: 'claimed' | 'already-claimed' | 'not-open-yet' | 'ip-limit';
  /** True when something couldn't be claimed yet and a later retry should pick it up. */
  pending?: boolean;
  /** 7-day calendar progress after this run, e.g. { claimed: 5, total: 7 }. */
  calendarDay?: { claimed: number; total: number };
  browse?: 'visited' | 'visited-but-not-completed' | 'not-needed';
  claimedTasks: { task: string; points: number }[];
  balance?: number;
  error?: string;
}

/**
 * Opens a store page while logged in, for the "Browse" points task. Implemented with Playwright
 * for the CLI/server and with a hidden Electron window in the desktop app.
 */
export interface StoreVisitor {
  visit(bearer: string, path: string, seconds: number): Promise<void>;
  close(): Promise<void>;
}
export type VisitorFactory = () => Promise<StoreVisitor>;

const DEFAULT_COUNTRY = process.env.DEFAULT_COUNTRY ?? 'IN';
const BROWSE_SECONDS = Number(process.env.BROWSE_SECONDS ?? 8);

export const isEnabled = (a: Account) => a.enabled !== false;

export function parseAccounts(raw: unknown, source: string): Account[] {
  if (!Array.isArray(raw)) throw new Error(`${source} must contain a JSON array`);
  return raw.map((entry, i) => {
    if (typeof entry?.id !== 'string' || !entry.id || typeof entry?.pswd !== 'string') {
      throw new Error(`${source}[${i}] needs string "id" and "pswd" fields`);
    }
    const account: Account = { id: entry.id.trim(), pswd: entry.pswd };
    if (typeof entry.label === 'string' && entry.label) account.label = entry.label;
    if (entry.enabled === false) account.enabled = false;
    if (typeof entry.country === 'string' && entry.country) account.country = entry.country;
    return account;
  });
}

export async function loadAccounts(file: string): Promise<Account[]> {
  return parseAccounts(JSON.parse(await readFile(file, 'utf8')), file);
}

const findTask = (tasks: PointsTask[], type: string) => tasks.find((t) => t.task_type === type);

async function claimAccount(account: Account, getVisitor: () => Promise<StoreVisitor>): Promise<AccountResult> {
  const result: AccountResult = { id: account.id, ok: false, at: '', claimedTasks: [] };
  try {
    const client = new KopClient(account.id);
    result.nickname = await client.login(account.pswd, account.country ?? DEFAULT_COUNTRY);

    // The store caps calendar claim *attempts* per IP per day (~18–20 observed), and "already claimed"
    // attempts count too. So only call the claim endpoint when today's gift is actually available:
    // the calendar details (free to read) mark it with status 1. If the details can't be read, try anyway.
    const before = await client.calendarDays();
    result.calendar =
      before.length === 0 || before.includes(CalendarDay.Available) ? await client.claimCalendar() : 'already-claimed';
    // Give the server a moment to unlock the Check-in points task after a calendar claim.
    if (result.calendar === 'claimed') await sleep(2_000);

    let tasks = await client.taskList();
    if (findTask(tasks, 'Browse')?.status === TaskStatus.NotDone) {
      await (await getVisitor()).visit(client.bearer, '/en', BROWSE_SECONDS);
      tasks = await client.taskList();
      result.browse =
        findTask(tasks, 'Browse')?.status === TaskStatus.NotDone ? 'visited-but-not-completed' : 'visited';
    } else {
      result.browse = 'not-needed';
    }

    // Claim everything that is ready: Checkin, Browse, and any purchase tasks done by hand.
    for (const task of tasks.filter((t) => t.status === TaskStatus.Claimable)) {
      await client.receivePoints(task.player_task_id);
      result.claimedTasks.push({ task: task.task_type, points: task.points_num });
    }

    // The Check-in points task only unlocks once today's calendar reward is claimed, so it tells us
    // whether today's calendar is really done.
    const checkinLocked = findTask(tasks, 'Checkin')?.status === TaskStatus.NotDone;
    if (result.calendar === 'ip-limit' && !checkinLocked) {
      result.calendar = 'already-claimed'; // the store says "IP limit" even to accounts that already claimed
    } else if (checkinLocked && result.calendar !== 'ip-limit') {
      // Not claimed and no gift available yet: the calendar hasn't opened for the new day. Retry later
      // (cheap: retries only read the calendar until a gift shows up). An IP-limit refusal is not
      // retried, since the same IP won't get more attempts today.
      if (result.calendar === 'already-claimed') result.calendar = 'not-open-yet';
      result.pending = true;
    }

    const days = await client.calendarDays();
    if (days.length) result.calendarDay = { claimed: days.filter((s) => s === CalendarDay.Claimed).length, total: days.length };

    result.balance = await client.pointsBalance();
    result.ok = true;
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }
  result.at = new Date().toISOString();
  return result;
}

/**
 * Claims all rewards for each account, one after another. The browser used for the Browse task is
 * only started if some account actually needs it.
 */
export async function claimAll(
  accounts: Account[],
  createVisitor: VisitorFactory,
  onResult?: (r: AccountResult) => void | Promise<void>,
): Promise<AccountResult[]> {
  const results: AccountResult[] = [];
  let visitor: Promise<StoreVisitor> | undefined;
  const getVisitor = () => (visitor ??= createVisitor());
  try {
    for (const [i, account] of accounts.entries()) {
      // Small random gap between accounts so requests don't arrive in a burst.
      if (i > 0) await sleep(3_000 + Math.random() * 7_000);
      const r = await claimAccount(account, getVisitor);
      results.push(r);
      await onResult?.(r);
    }
  } finally {
    if (visitor) await (await visitor).close().catch(() => {});
  }
  return results;
}

export function formatResult(r: AccountResult): string {
  if (!r.ok) return `${r.id} ✗ ${r.error}`;
  const tasks = r.claimedTasks.map((t) => `${t.task} +${t.points}`).join(', ') || 'no points tasks ready';
  const pending = r.pending
    ? ' | PENDING: check-in not unlocked yet, will retry'
    : r.calendar === 'ip-limit'
      ? ' | WARNING: store says this IP reached its daily calendar sign-in limit'
      : '';
  const day = r.calendarDay ? ` (day ${r.calendarDay.claimed}/${r.calendarDay.total})` : '';
  return `${r.id} ✓ calendar: ${r.calendar}${day} | points: ${tasks} | browse: ${r.browse} | balance: ${r.balance}${pending}`;
}
