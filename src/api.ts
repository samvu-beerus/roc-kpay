// The dashboard's API. Transport-independent: the Node server serves it over HTTP and the
// desktop app over IPC, so both use exactly the same routes.
import { isEnabled, type Account } from './claim.js';
import type { Logger } from './log.js';
import { ClaimInProgressError } from './runner.js';
import type { Scheduler } from './scheduler.js';
import type { Store } from './store.js';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Desktop-only settings (schedule time, start at login, …). The server has none. */
export interface SettingsProvider {
  get(): Promise<Record<string, unknown>>;
  update(patch: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface ApiResponse {
  status: number;
  body: unknown;
}
export type ApiHandler = (method: string, url: string, body?: unknown) => Promise<ApiResponse>;

const ID_PATTERN = /^[A-Za-z0-9]{4,24}$/;

function asObject(body: unknown): Record<string, unknown> {
  if (body === undefined || body === null) return {};
  if (typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  throw new HttpError(400, 'Body must be a JSON object');
}

function applyFields(account: Account, body: Record<string, unknown>) {
  if (body.pswd !== undefined && body.pswd !== '') {
    if (typeof body.pswd !== 'string' || body.pswd.length > 100) throw new HttpError(400, 'Invalid password');
    account.pswd = body.pswd;
  }
  if (body.label !== undefined) {
    if (typeof body.label !== 'string' || body.label.length > 60) throw new HttpError(400, 'Label must be ≤ 60 characters');
    if (body.label.trim()) account.label = body.label.trim();
    else delete account.label;
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw new HttpError(400, '"enabled" must be true or false');
    if (body.enabled) delete account.enabled;
    else account.enabled = false;
  }
}

type Route = [
  method: string,
  pattern: RegExp,
  handler: (params: string[], url: URL, body: Record<string, unknown>) => Promise<[number, unknown]>,
];

export function createApi(opts: { store: Store; scheduler: Scheduler; log: Logger; settings?: SettingsProvider }): ApiHandler {
  const { store, scheduler, log } = opts;

  /** Never send passwords to the UI. */
  async function publicAccounts() {
    const [accounts, history] = await Promise.all([store.readAccounts(), store.readHistory()]);
    return accounts.map((a) => ({
      id: a.id,
      label: a.label ?? '',
      enabled: isEnabled(a),
      country: a.country ?? '',
      last: history.last[a.id] ?? null,
    }));
  }

  async function claim(ids: string[] | undefined, wait: boolean) {
    const all = await store.readAccounts();
    const accounts = ids ? all.filter((a) => ids.includes(a.id)) : all.filter(isEnabled);
    if (accounts.length === 0) throw new HttpError(400, ids ? 'No matching accounts' : 'No enabled accounts');
    return scheduler.runManual(accounts, wait);
  }

  const routes: Route[] = [
    ['GET', /^\/api\/status$/, async () => [200, scheduler.status()]],
    ['GET', /^\/api\/accounts$/, async () => [200, await publicAccounts()]],
    [
      'POST',
      /^\/api\/accounts$/,
      async (_p, _u, body) => {
        const id = typeof body.id === 'string' ? body.id.trim().toUpperCase() : '';
        if (!ID_PATTERN.test(id)) throw new HttpError(400, 'Player ID must be 4–24 letters/numbers');
        if (typeof body.pswd !== 'string' || !body.pswd) throw new HttpError(400, 'Password is required');
        await store.updateAccounts((accounts) => {
          if (accounts.some((a) => a.id === id)) throw new HttpError(409, `${id} already exists`);
          const account: Account = { id, pswd: '' };
          applyFields(account, body);
          accounts.push(account);
        });
        return [201, { id }];
      },
    ],
    [
      'PUT',
      /^\/api\/accounts\/([^/]+)$/,
      async ([id], _u, body) => {
        await store.updateAccounts((accounts) => {
          const account = accounts.find((a) => a.id === id);
          if (!account) throw new HttpError(404, `${id} not found`);
          applyFields(account, body);
        });
        return [200, { id }];
      },
    ],
    [
      'DELETE',
      /^\/api\/accounts\/([^/]+)$/,
      async ([id]) => {
        await store.updateAccounts((accounts) => {
          const i = accounts.findIndex((a) => a.id === id);
          if (i < 0) throw new HttpError(404, `${id} not found`);
          accounts.splice(i, 1);
        });
        await store.forgetAccount(id);
        return [200, { id }];
      },
    ],
    // Claim all enabled accounts (or body {"ids": [...]}). Add ?wait=1 to block until finished.
    [
      'POST',
      /^\/api\/claim$/,
      async (_p, url, body) => {
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : undefined;
        const wait = url.searchParams.has('wait');
        return [wait ? 200 : 202, await claim(ids, wait)];
      },
    ],
    [
      'POST',
      /^\/api\/accounts\/([^/]+)\/claim$/,
      async ([id], url) => {
        const wait = url.searchParams.has('wait');
        return [wait ? 200 : 202, await claim([id], wait)];
      },
    ],
    ['GET', /^\/api\/history$/, async () => [200, (await store.readHistory()).runs]],
    ['GET', /^\/api\/settings$/, async () => [200, opts.settings ? { desktop: true, ...(await opts.settings.get()) } : { desktop: false }]],
    [
      'PUT',
      /^\/api\/settings$/,
      async (_p, _u, body) => {
        if (!opts.settings) throw new HttpError(404, 'Settings are only available in the desktop app');
        return [200, { desktop: true, ...(await opts.settings.update(body)) }];
      },
    ],
  ];

  return async (method, rawUrl, rawBody) => {
    const url = new URL(rawUrl, 'http://local');
    try {
      const body = asObject(rawBody);
      for (const [m, pattern, handler] of routes) {
        const match = url.pathname.match(pattern);
        if (!match || m !== method) continue;
        const [status, out] = await handler(match.slice(1).map(decodeURIComponent), url, body);
        return { status, body: out };
      }
      return { status: 404, body: { error: 'Not found' } };
    } catch (err) {
      if (err instanceof HttpError) return { status: err.status, body: { error: err.message } };
      if (err instanceof ClaimInProgressError) return { status: 409, body: { error: err.message } };
      log(`API error: ${err instanceof Error ? err.stack : String(err)}`);
      return { status: 500, body: { error: err instanceof Error ? err.message : String(err) } };
    }
  };
}
