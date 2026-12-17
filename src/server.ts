// Headless/self-hosted mode: the dashboard over HTTP + a daily schedule (no desktop app).
// It has no login of its own, so it only listens on 127.0.0.1 unless HOST says otherwise.
import { createServer } from 'node:http';
import { access, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApi } from './api.js';
import { consoleLog as log } from './log.js';
import { createPlaywrightVisitor } from './playwright-visitor.js';
import { createRunner } from './runner.js';
import { createScheduler } from './scheduler.js';
import { createStore } from './store.js';

const PORT = Number(process.env.PORT ?? 7900);
const HOST = process.env.HOST ?? '127.0.0.1';
// Default: 00:45 daily in UTC-2. Points tasks reset at 00:00 UTC-2, but the calendar reward opens a bit
// later (seen between 00:15 and 00:37), so run after that; pending accounts are retried anyway. "off" disables it.
const CRON_SCHEDULE = process.env.CRON_SCHEDULE ?? '45 0 * * *';
const CRON_TIMEZONE = process.env.CRON_TIMEZONE ?? 'Etc/GMT+2';

const store = createStore({
  accountsFile: process.env.ACCOUNTS_FILE ?? './login.json',
  historyFile: process.env.HISTORY_FILE ?? './data/history.json',
});
const runner = createRunner({ store, createVisitor: createPlaywrightVisitor, log });
const scheduler = createScheduler({
  store,
  runner,
  log,
  retryMinutes: Number(process.env.RETRY_MINUTES ?? 30),
  retryMax: Number(process.env.RETRY_MAX ?? 8),
});
if (CRON_SCHEDULE !== 'off') scheduler.setSchedule(CRON_SCHEDULE, CRON_TIMEZONE);
const api = createApi({ store, scheduler, log });

// public/index.html sits next to src/ when run with tsx, and two levels up from dist/src/ when built.
async function findUiFile(): Promise<string> {
  for (const rel of ['../public/index.html', '../../public/index.html']) {
    const file = fileURLToPath(new URL(rel, import.meta.url));
    if (await access(file).then(() => true, () => false)) return file;
  }
  throw new Error('public/index.html not found');
}
const uiFile = await findUiFile();

const server = createServer(async (req, res) => {
  const url = req.url ?? '/';
  const path = new URL(url, 'http://local').pathname;
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(await readFile(uiFile));
  }
  if (req.method === 'GET' && path === '/health') return send(200, { ok: true });

  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 64_000) return send(413, { error: 'Request body too large' });
  }
  let body: unknown;
  try {
    body = raw.trim() ? JSON.parse(raw) : undefined;
  } catch {
    return send(400, { error: 'Body must be JSON' });
  }
  const out = await api(req.method ?? 'GET', url, body);
  send(out.status, out.body);
});

server.listen(PORT, HOST, () => {
  log(`Dashboard: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost') {
    log('WARNING: the dashboard has no login. Anyone who can reach this address can manage your accounts.');
  }
  const cron = scheduler.status().cron;
  log(cron ? `Schedule "${cron.schedule}" (${cron.timezone}), next run: ${cron.nextRun}` : 'Schedule disabled');
});
