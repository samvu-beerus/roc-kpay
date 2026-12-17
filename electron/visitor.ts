// Browse-task visitor for the desktop app: a hidden window using Electron's own Chromium,
// so the app doesn't need to ship Playwright or a second browser.
import { BrowserWindow, session } from 'electron';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { VisitorFactory } from '../src/claim.js';
import { BASE_URL, USER_AGENT } from '../src/kop.js';

export const createElectronVisitor: VisitorFactory = async () => ({
  async visit(bearer, path, seconds) {
    // A throwaway in-memory session per visit (no "persist:" prefix), so accounts never share cookies.
    const ses = session.fromPartition(`kop-visit-${randomUUID()}`);
    await ses.cookies.set({ url: BASE_URL, name: 'site-token', value: encodeURIComponent(bearer), path: '/', secure: true });
    await ses.cookies.set({ url: BASE_URL, name: 'lang', value: 'en', path: '/' });

    const win = new BrowserWindow({
      show: false,
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    win.webContents.setAudioMuted(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    try {
      // loadURL can reject on in-page redirects; the visit still counts, so carry on.
      await Promise.race([win.loadURL(BASE_URL + path, { userAgent: USER_AGENT }).catch(() => {}), sleep(60_000)]);
      await sleep(seconds * 1000);
    } finally {
      win.destroy();
      await ses.clearStorageData().catch(() => {});
    }
  },
  async close() {},
});
