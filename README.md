# KOP Daily Rewards

A small desktop app that claims your **daily Rise of Castles web-store rewards** for you, every day, for all your accounts:

- the **7-day login calendar** gift
- the daily **points tasks**: Check-in (+10) and Browse the store (+10)

It runs quietly in your menu bar / system tray, claims at a time you choose, retries anything that isn't ready yet, and tells you when it's done.

> **Unofficial.** This project is not affiliated with, endorsed by, or connected to IM30, KOP or Rise of Castles. It uses the same web requests your browser makes on the store website. Automating the store may be against its terms; **use it at your own risk**. Your accounts could be restricted.

---

## Download

Get the latest version from the **[Releases page](https://github.com/samvu-beerus/roc-kpay/releases/latest)**:

| System | File |
|---|---|
| macOS (Apple Silicon: M1/M2/M3/M4) | `KOP-Daily-Rewards-x.y.z-mac-arm64.dmg` |
| macOS (Intel) | `KOP-Daily-Rewards-x.y.z-mac-x64.dmg` |
| Windows | `KOP-Daily-Rewards-x.y.z-win-x64.exe` |
| Linux (Ubuntu, Debian, Mint…) | `…-linux-amd64.deb` |
| Linux (Fedora, RHEL, openSUSE…) | `…-linux-x86_64.rpm` |
| Linux (any) | `…-linux-x86_64.AppImage` |

### "Unverified developer" warnings: why, and how to open it

The app is **not signed with a paid developer certificate**, because those publish the developer's legal name. Your system will warn you the first time you open it. The full source code is in this repository if you want to check what it does.

**macOS**
1. Open the `.dmg` and drag **KOP Daily Rewards** into **Applications**.
2. Open it. macOS says it *"could not verify"* the app → click **Done**.
3. Go to **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to *KOP Daily Rewards*. Confirm with your password.

You only need to do this once (and again after each manual update).

**Windows**
1. Run the `.exe` installer.
2. If you see *"Windows protected your PC"*, click **More info → Run anyway**.

**Linux**
- `.deb`: `sudo apt install ./KOP-Daily-Rewards-*.deb`
- `.rpm`: `sudo dnf install ./KOP-Daily-Rewards-*.rpm`
- `.AppImage`: `chmod +x KOP-Daily-Rewards-*.AppImage` and run it.

---

## Using it

1. **Add your accounts**: click **+ Add account** and enter your player ID and **store password** (the one you use on the web store). Or click **Import…** to load a JSON file:
   ```json
   [
     { "id": "AB12CD34", "pswd": "your-store-password" },
     { "id": "EF56GH78", "pswd": "your-store-password" }
   ]
   ```
2. **Pick a time** in **Settings**. The store's daily rewards open around **00:15–00:40 UTC-2** (the app shows this in your own time zone) and the default claim time is just after that. If something isn't ready yet, the app retries every 30 minutes.
3. **Close the window.** The app keeps running in the menu bar / tray and claims every day. Right-click (or click) the tray icon for *Claim all now*, the next claim time, and *Quit*.

Settings also has:
- **Start automatically when I log in**: starts hidden in the tray.
- **Keep running in the background** when the window is closed.
- **Notifications** after scheduled claims, including which accounts need attention.

If your computer was off or asleep at claim time, the app claims shortly after it starts or wakes up.

### How many accounts?

The store limits **calendar claim attempts per internet connection (IP address) per day**: roughly 18–20 were observed. The app only tries to claim when a gift is actually available, so each account costs at most one attempt per day. **About 10–12 accounts per internet connection** is a safe amount. Accounts over the limit show an **IP limit** badge.

---

## Privacy

- Your accounts and passwords **stay on your computer**. Passwords are encrypted with your operating system's keychain (macOS Keychain, Windows DPAPI, Linux Secret Service).
- The app talks to **only two places**: the Rise of Castles web store (to log in and claim), and GitHub (to check for new versions).
- No analytics, no telemetry, no accounts, no servers.
- Your data folder (accounts, claim history, log): **Settings → Open data folder**.

## Updates

- **Windows / Linux:** new versions download in the background and install the next time the app restarts.
- **macOS:** the app tells you when a new version is out (notification + tray menu). Download it and replace the app in Applications. Unsigned Mac apps can't update themselves.

---

## For developers

Requires Node.js 22+.

```bash
npm install
npm run app          # build and run the desktop app from source
npm run dist:mac     # build installers locally (also dist:win, dist:linux)
npm run icons        # regenerate the icons in build/ and assets/
```

**Other ways to run it**
- `npm run test` claims once for the accounts in `login.json` (same format as the import file), then exits.
- `npm run dev` runs a headless server with the same dashboard at `http://127.0.0.1:7900` and a daily schedule (see `Dockerfile` / `docker-compose.yml`). **The dashboard has no login**: only run it on a private machine, never expose it to the internet.

**Releasing:** bump `version` in `package.json`, commit, then `git tag v1.2.3 && git push origin v1.2.3`. GitHub Actions builds every platform and uploads them to a **draft** release; review it and click **Publish release**.

**Layout**
- `src/`: store API client (`kop.ts`), claim logic, storage, scheduler, API routes, CLI and server.
- `electron/`: the desktop app (tray, window, settings, encrypted storage, updates).
- `public/index.html`: the dashboard UI (shared by the app and the server).

## License

[MIT](LICENSE) © Ashborn
