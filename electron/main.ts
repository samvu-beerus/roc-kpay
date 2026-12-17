// KOP Daily Rewards: desktop app (macOS, Windows, Linux).
// Runs in the system tray, claims on a daily schedule, and shows the dashboard in a window.
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  safeStorage,
  shell,
  Tray,
} from 'electron';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createApi, HttpError } from '../src/api.js';
import { parseAccounts, type Account } from '../src/claim.js';
import type { Logger } from '../src/log.js';
import { createRunner } from '../src/runner.js';
import { createScheduler } from '../src/scheduler.js';
import { createStore, type AccountCodec, type RunRecord } from '../src/store.js';
import { applyPatch, cronFor, lastDueTime, loadSettings, saveSettings, type AppSettings } from './settings.js';
import { startUpdateChecks, type UpdateState } from './updates.js';
import { createElectronVisitor } from './visitor.js';

const APP_ID = 'com.ashborn.kop';
const PRODUCT = 'KOP Daily Rewards';

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
app.setAppUserModelId(APP_ID); // needed for notifications on Windows

// KOP_DATA_DIR points the app at another data folder (used for testing).
if (process.env.KOP_DATA_DIR) app.setPath('userData', path.resolve(process.env.KOP_DATA_DIR));
const appRoot = app.getAppPath();
const dataDir = app.getPath('userData');
const files = {
  accounts: path.join(dataDir, 'accounts.json'),
  history: path.join(dataDir, 'history.json'),
  settings: path.join(dataDir, 'settings.json'),
  log: path.join(dataDir, 'logs', 'kop.log'),
};

// ---- logging: console + a log file in the user-data folder ----
const log: Logger = (message) => {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  void mkdir(path.dirname(files.log), { recursive: true })
    .then(() => appendFile(files.log, line + '\n'))
    .catch(() => {});
};

// ---- account storage: passwords sealed with the OS keychain (Keychain / DPAPI / libsecret) ----
function sealPassword(plain: string): string {
  if (safeStorage.isEncryptionAvailable()) return 'v1:' + safeStorage.encryptString(plain).toString('base64');
  log('WARNING: OS encryption unavailable; storing password only obfuscated');
  return 'plain:' + Buffer.from(plain).toString('base64');
}

function openPassword(entry: Record<string, unknown>): string {
  if (typeof entry.pswd === 'string') return entry.pswd; // imported/legacy plain entry
  const sealed = typeof entry.pswdEnc === 'string' ? entry.pswdEnc : '';
  try {
    if (sealed.startsWith('v1:')) return safeStorage.decryptString(Buffer.from(sealed.slice(3), 'base64'));
    if (sealed.startsWith('plain:')) return Buffer.from(sealed.slice(6), 'base64').toString();
  } catch (err) {
    log(`could not decrypt password for ${String(entry.id)}: ${err}`);
  }
  return ''; // login will fail with "wrong or missing password", and the user can re-enter it
}

const sealedCodec: AccountCodec = {
  parse(raw, source) {
    if (!Array.isArray(raw)) throw new Error(`${source} must contain a JSON array`);
    return parseAccounts(
      raw.map((e: Record<string, unknown>) => ({ ...e, pswd: openPassword(e) })),
      source,
    );
  },
  serialize: (accounts) => accounts.map(({ pswd, ...rest }) => ({ ...rest, pswdEnc: sealPassword(pswd) })),
};

// ---- state ----
let settings: AppSettings;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let updates: ReturnType<typeof startUpdateChecks> | null = null;

const store = createStore({ accountsFile: files.accounts, historyFile: files.history, codec: sealedCodec });
const runner = createRunner({ store, createVisitor: createElectronVisitor, log, onFinished: (run) => onRunFinished(run) });
const scheduler = createScheduler({ store, runner, log });

const settingsProvider = {
  get: async () => ({
    ...settings,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    loginItemSupported: app.isPackaged,
    version: app.getVersion(),
    update: updates?.current() ?? null,
  }),
  update: async (patch: Record<string, unknown>) => {
    try {
      settings = applyPatch(settings, patch);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    await saveSettings(files.settings, settings);
    applySettings();
    return settingsProvider.get();
  },
};
const api = createApi({ store, scheduler, log, settings: settingsProvider });

// ---- settings effects ----
function applySettings() {
  scheduler.setSchedule(cronFor(settings.time)); // local time
  void applyOpenAtLogin(settings.openAtLogin).catch((err) => log(`start-at-login: ${err}`));
  refreshTray();
}

async function applyOpenAtLogin(enabled: boolean) {
  if (!app.isPackaged) return; // only meaningful for the installed app
  if (process.platform === 'linux') {
    // Linux desktops start apps listed in ~/.config/autostart.
    const file = path.join(homedir(), '.config', 'autostart', `${APP_ID}.desktop`);
    if (!enabled) return rm(file, { force: true });
    const exec = process.env.APPIMAGE ?? process.execPath;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(
      file,
      `[Desktop Entry]\nType=Application\nName=${PRODUCT}\nExec="${exec}" --hidden\nX-GNOME-Autostart-enabled=true\n`,
    );
    return;
  }
  app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
}

// ---- scheduled run that was missed (computer off or asleep at the scheduled time) ----
async function catchUpIfMissed() {
  if (runner.current()) return;
  const due = lastDueTime(settings.time);
  const { runs } = await store.readHistory();
  const ranSinceDue = runs.some((r) => ['scheduled', 'catch-up'].includes(r.trigger) && new Date(r.startedAt) >= due);
  if (ranSinceDue || (await store.readAccounts()).length === 0) return;
  log(`catch-up: the ${settings.time} claim was missed, running now`);
  await scheduler.runScheduled('catch-up');
}

// ---- notifications ----
function onRunFinished(run: RunRecord) {
  refreshTray();
  win?.webContents.send('kop:changed');
  const automatic = run.trigger !== 'manual';
  if (!settings.notifications || !Notification.isSupported() || (!automatic && win?.isVisible())) return;
  const issues = run.results.filter((r) => !r.ok || r.pending || r.calendar === 'ip-limit');
  const n = new Notification({
    title: issues.length ? `Daily rewards: ${issues.length} need attention` : 'Daily rewards claimed',
    body: issues.length
      ? issues.map((r) => `${r.id}: ${r.error ?? (r.calendar === 'ip-limit' ? 'IP limit reached' : 'pending, will retry')}`).join('\n')
      : `${run.results.length} account(s) done`,
  });
  n.on('click', showWindow);
  n.show();
}

// ---- window ----
function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  if (process.platform === 'darwin') void app.dock?.show();
  win!.show();
  win!.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: PRODUCT,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#151412' : '#f6f5f2',
    icon: path.join(appRoot, 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(appRoot, 'electron', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  void win.loadFile(path.join(appRoot, 'public', 'index.html'));

  // Links open in the real browser; the app window itself never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  win.on('close', (e) => {
    if (quitting || !settings.runInBackground) return;
    e.preventDefault(); // keep running in the tray
    win?.hide();
    if (process.platform === 'darwin') app.dock?.hide();
  });
  win.on('closed', () => (win = null));
}

// ---- tray ----
function trayImage() {
  if (process.platform === 'darwin') {
    const img = nativeImage.createFromPath(path.join(appRoot, 'assets', 'trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(path.join(appRoot, 'assets', 'tray.png'));
}

function refreshTray() {
  if (!tray) return;
  const status = scheduler.status();
  const next = status.cron?.nextRun
    ? new Date(status.cron.nextRun).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    : 'off';
  const line = status.running
    ? `Claiming… ${status.running.results.length}/${status.running.total}`
    : status.retry
      ? `Retrying ${status.retry.ids.length} account(s) at ${new Date(status.retry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : `Next claim: ${next}`;
  tray.setToolTip(`${PRODUCT}\n${line}`);
  const update = updates?.current();
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: line, enabled: false },
      ...(update
        ? [{ label: update.ready ? `Restart to update to v${update.version}` : `Download update v${update.version}…`, click: () => updates?.install() }]
        : []),
      { type: 'separator' },
      { label: 'Open dashboard', click: showWindow },
      {
        label: 'Claim all now',
        enabled: !status.running,
        click: async () => {
          const res = await api('POST', '/api/claim', {});
          if (res.status >= 400) log(`tray claim: ${(res.body as { error?: string }).error}`);
          refreshTray();
          win?.webContents.send('kop:changed');
        },
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
}

// ---- IPC from the dashboard page ----
function fromOurPage(e: Electron.IpcMainInvokeEvent) {
  return e.senderFrame?.url.startsWith('file://') ?? false;
}

ipcMain.handle('kop:api', async (e, req: { method?: unknown; path?: unknown; body?: unknown }) => {
  if (!fromOurPage(e)) return { status: 403, body: { error: 'Forbidden' } };
  const res = await api(String(req?.method ?? 'GET'), String(req?.path ?? '/'), req?.body);
  if (res.status < 400 && req?.method !== 'GET') refreshTray();
  return res;
});

ipcMain.handle('kop:import', async (e) => {
  if (!fromOurPage(e)) return { error: 'Forbidden' };
  const pick = await dialog.showOpenDialog(win!, {
    title: 'Import accounts',
    message: 'Choose a JSON file like login.json: [{ "id": "...", "pswd": "..." }]',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (pick.canceled || !pick.filePaths[0]) return { canceled: true };
  try {
    const incoming = parseAccounts(JSON.parse(await readFile(pick.filePaths[0], 'utf8')), path.basename(pick.filePaths[0]));
    const { added, skipped } = await store.updateAccounts((accounts) => {
      const have = new Set(accounts.map((a) => a.id));
      const fresh: Account[] = incoming.filter((a) => /^[A-Za-z0-9]{4,24}$/.test(a.id) && !have.has(a.id.toUpperCase()));
      for (const a of fresh) accounts.push({ ...a, id: a.id.toUpperCase() });
      return { added: fresh.length, skipped: incoming.length - fresh.length };
    });
    log(`imported ${added} account(s), skipped ${skipped}`);
    refreshTray();
    return { added, skipped };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle('kop:open-data-folder', (e) => (fromOurPage(e) ? shell.openPath(dataDir) : 'Forbidden'));
ipcMain.handle('kop:install-update', (e) => {
  if (fromOurPage(e)) updates?.install();
});

function onUpdate(update: UpdateState) {
  refreshTray();
  win?.webContents.send('kop:changed');
  if (!settings.notifications || !Notification.isSupported()) return;
  const n = new Notification({
    title: `${PRODUCT} v${update.version} is available`,
    body: update.ready ? 'It will be installed the next time the app restarts.' : 'Click to download the new version.',
  });
  n.on('click', () => (update.ready ? showWindow() : updates?.install()));
  n.show();
}

// ---- lifecycle ----
app.on('second-instance', showWindow);
app.on('activate', showWindow); // macOS dock icon click
app.on('before-quit', () => {
  quitting = true;
  scheduler.stop();
});
app.on('window-all-closed', () => {
  if (!settings?.runInBackground) app.quit();
});

app.whenReady().then(async () => {
  settings = await loadSettings(files.settings);
  await saveSettings(files.settings, settings); // write defaults on first start
  const startHidden =
    process.argv.includes('--hidden') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);

  updates = startUpdateChecks({ log, onUpdate });
  tray = new Tray(trayImage());
  if (process.platform !== 'darwin') tray.on('click', showWindow);
  applySettings();
  setInterval(refreshTray, 60_000);

  createWindow();
  if (startHidden) {
    if (process.platform === 'darwin') app.dock?.hide();
  } else {
    win!.once('ready-to-show', showWindow);
  }

  log(`${PRODUCT} ${app.getVersion()} started; daily claim at ${settings.time} (local time); data in ${dataDir}`);
  setTimeout(() => void catchUpIfMissed(), 15_000);
  // After the computer wakes up, claim if the scheduled time passed while it was asleep.
  const catchUpSoon = () => setTimeout(() => void catchUpIfMissed(), 30_000);
  powerMonitor.on('resume', catchUpSoon);
  powerMonitor.on('unlock-screen', catchUpSoon);
});
