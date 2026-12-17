// File-backed storage for accounts and claim history.
// The account file format is pluggable: plain login.json for the CLI/server, and an encrypted
// file in the desktop app (passwords sealed with the OS keychain).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseAccounts, type Account, type AccountResult } from './claim.js';

const MAX_RUNS = 30;

export interface RunRecord {
  id: string;
  trigger: string;
  startedAt: string;
  finishedAt?: string;
  total: number;
  accountIds: string[];
  results: AccountResult[];
  error?: string;
}

export interface History {
  runs: RunRecord[]; // newest first
  last: Record<string, AccountResult>; // latest result per account id
}

/** Converts between the in-memory account list and what is written to disk. */
export interface AccountCodec {
  parse(raw: unknown, source: string): Account[];
  serialize(accounts: Account[]): unknown;
}

export const plainCodec: AccountCodec = { parse: parseAccounts, serialize: (accounts) => accounts };

export interface Store {
  readAccounts(): Promise<Account[]>;
  /** Applies `change` to the account list and saves it. */
  updateAccounts<T>(change: (accounts: Account[]) => T): Promise<T>;
  readHistory(): Promise<History>;
  recordResult(r: AccountResult): Promise<void>;
  recordRun(run: RunRecord): Promise<void>;
  forgetAccount(id: string): Promise<void>;
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === 'ENOENT';

async function writeJson(file: string, value: unknown) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
}

export function createStore(opts: { accountsFile: string; historyFile: string; codec?: AccountCodec }): Store {
  const codec = opts.codec ?? plainCodec;

  // Serialize all read-modify-write operations so concurrent requests can't clobber each other.
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = queue.then(fn);
    queue = p.catch(() => {});
    return p;
  };

  async function readAccounts(): Promise<Account[]> {
    try {
      return codec.parse(JSON.parse(await readFile(opts.accountsFile, 'utf8')), opts.accountsFile);
    } catch (err) {
      if (isMissing(err)) return [];
      throw err;
    }
  }

  async function readHistory(): Promise<History> {
    try {
      const h = JSON.parse(await readFile(opts.historyFile, 'utf8')) as Partial<History>;
      return { runs: h.runs ?? [], last: h.last ?? {} };
    } catch (err) {
      if (isMissing(err)) return { runs: [], last: {} };
      throw err;
    }
  }

  const updateHistory = (change: (h: History) => void) =>
    exclusive(async () => {
      const h = await readHistory();
      change(h);
      await writeJson(opts.historyFile, h);
    });

  return {
    readAccounts,
    readHistory,
    updateAccounts: (change) =>
      exclusive(async () => {
        const accounts = await readAccounts();
        const result = change(accounts);
        await writeJson(opts.accountsFile, codec.serialize(accounts));
        return result;
      }),
    recordResult: (r) =>
      updateHistory((h) => {
        h.last[r.id] = r;
      }),
    recordRun: (run) =>
      updateHistory((h) => {
        h.runs = [run, ...h.runs.filter((x) => x.id !== run.id)].slice(0, MAX_RUNS);
      }),
    forgetAccount: (id) =>
      updateHistory((h) => {
        delete h.last[id];
      }),
  };
}
