// Bridge between the dashboard page and the app. The page gets exactly these functions and
// nothing else from Node/Electron.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kop', {
  desktop: true,
  /** Same routes as the server's /api/*, answered in-process: resolves to { status, body }. */
  request: (method, path, body) => ipcRenderer.invoke('kop:api', { method, path, body }),
  /** Opens a file picker and imports accounts from a login.json-style file. */
  importAccounts: () => ipcRenderer.invoke('kop:import'),
  /** Opens the folder with the app's data and log file. */
  openDataFolder: () => ipcRenderer.invoke('kop:open-data-folder'),
  /** Restarts into a downloaded update (Windows/Linux) or opens the download page (macOS). */
  installUpdate: () => ipcRenderer.invoke('kop:install-update'),
  /** Calls `callback` when the app changed something on its own (scheduled run, tray action). */
  onChanged: (callback) => ipcRenderer.on('kop:changed', () => callback()),
});
