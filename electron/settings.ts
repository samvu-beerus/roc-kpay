// Desktop app settings, stored as JSON in the app's user-data folder.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface AppSettings {
  /** Daily claim time in the user's local time, "HH:MM". */
  time: string;
  /** Start the app (hidden, in the tray) when the user logs in. */
  openAtLogin: boolean;
  /** Closing the window keeps the app running in the tray instead of quitting. */
  runInBackground: boolean;
  /** Show a notification after scheduled claims. */
  notifications: boolean;
}

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The store's calendar reward opens roughly 15–40 minutes after its 00:00 UTC-2 daily reset, so the
 * default is 02:50 UTC (00:50 UTC-2), shown in the user's local time.
 */
export function defaultClaimTime(): string {
  const d = new Date();
  d.setUTCHours(2, 50, 0, 0);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const defaults = (): AppSettings => ({
  time: defaultClaimTime(),
  openAtLogin: true,
  runInBackground: true,
  notifications: true,
});

export async function loadSettings(file: string): Promise<AppSettings> {
  try {
    return applyPatch(defaults(), JSON.parse(await readFile(file, 'utf8')));
  } catch {
    return defaults();
  }
}

export async function saveSettings(file: string, settings: AppSettings): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(settings, null, 2) + '\n');
}

/** Returns `current` with the valid fields of `patch` applied; throws on invalid values. */
export function applyPatch(current: AppSettings, patch: Record<string, unknown>): AppSettings {
  const next = { ...current };
  if (patch.time !== undefined) {
    if (typeof patch.time !== 'string' || !TIME_PATTERN.test(patch.time)) throw new Error('Time must be HH:MM (24-hour)');
    next.time = patch.time;
  }
  for (const key of ['openAtLogin', 'runInBackground', 'notifications'] as const) {
    if (patch[key] === undefined) continue;
    if (typeof patch[key] !== 'boolean') throw new Error(`"${key}" must be true or false`);
    next[key] = patch[key];
  }
  return next;
}

/** Daily cron expression for an "HH:MM" local time. */
export function cronFor(time: string): string {
  const [h, m] = time.split(':').map(Number);
  return `${m} ${h} * * *`;
}

/** The most recent moment the daily claim was due (today at `time`, or yesterday if that's still ahead). */
export function lastDueTime(time: string, now = new Date()): Date {
  const [h, m] = time.split(':').map(Number);
  const due = new Date(now);
  due.setHours(h, m, 0, 0);
  if (due > now) due.setDate(due.getDate() - 1);
  return due;
}
