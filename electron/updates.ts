// Update checks against this project's GitHub Releases.
//  - Windows / Linux: downloaded in the background and installed on restart (electron-updater).
//  - macOS: releases aren't Developer-ID signed, and macOS only auto-installs signed updates,
//    so the app just tells the user a new version is out and opens the download page.
import { app, shell } from 'electron';
import updater from 'electron-updater';
import type { Logger } from '../src/log.js';

const REPO = 'samvu-beerus/roc-kpay';
const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

export interface UpdateState {
  version: string;
  /** Windows/Linux: downloaded and installs on restart. macOS: download it from `url`. */
  ready: boolean;
  url: string;
}

function isNewer(latest: string, current: string): boolean {
  const a = latest.replace(/^v/, '').split('.').map(Number);
  const b = current.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

export function startUpdateChecks(opts: { log: Logger; onUpdate: (state: UpdateState) => void }) {
  let state: UpdateState | null = null;
  const found = (next: UpdateState) => {
    if (state?.version === next.version && state.ready === next.ready) return;
    state = next;
    opts.log(`update: v${next.version} ${next.ready ? 'downloaded, installs on restart' : 'available'}`);
    opts.onUpdate(next);
  };

  async function checkMac() {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    const release = (await res.json()) as { tag_name?: string; html_url?: string };
    if (release.tag_name && isNewer(release.tag_name, app.getVersion())) {
      found({ version: release.tag_name.replace(/^v/, ''), ready: false, url: release.html_url ?? RELEASES_URL });
    }
  }

  const { autoUpdater } = updater;
  if (process.platform !== 'darwin') {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('update-downloaded', (info) => found({ version: info.version, ready: true, url: RELEASES_URL }));
    autoUpdater.on('error', (err) => opts.log(`update: ${err.message}`));
  }

  const check = () => {
    const run = process.platform === 'darwin' ? checkMac() : autoUpdater.checkForUpdates();
    void Promise.resolve(run).catch((err) => opts.log(`update check failed: ${err instanceof Error ? err.message : err}`));
  };

  if (!app.isPackaged) return { current: () => state, install: () => {} }; // nothing to update when running from source
  setTimeout(check, 60_000);
  setInterval(check, CHECK_EVERY_MS);

  return {
    current: () => state,
    /** Restarts into the downloaded update, or opens the download page on macOS. */
    install() {
      if (state?.ready) autoUpdater.quitAndInstall();
      else void shell.openExternal(state?.url ?? RELEASES_URL);
    },
  };
}
