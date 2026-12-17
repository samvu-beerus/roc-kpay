// Browse-task visitor for the CLI and the Node server, using Playwright's Chromium.
// (The desktop app uses its own built-in Chromium instead, see electron/visitor.ts.)
import { chromium } from 'playwright';
import type { VisitorFactory } from './claim.js';
import { BASE_URL, USER_AGENT } from './kop.js';

export const createPlaywrightVisitor: VisitorFactory = async () => {
  const browser = await chromium.launch();
  return {
    async visit(bearer, path, seconds) {
      const context = await browser.newContext({ locale: 'en-GB', userAgent: USER_AGENT });
      try {
        const domain = new URL(BASE_URL).hostname;
        await context.addCookies([
          { name: 'site-token', value: encodeURIComponent(bearer), domain, path: '/', secure: true },
          { name: 'lang', value: 'en', domain, path: '/' },
        ]);
        const page = await context.newPage();
        await page.goto(BASE_URL + path, { waitUntil: 'networkidle', timeout: 60_000 });
        await page.waitForTimeout(seconds * 1000);
      } finally {
        await context.close();
      }
    },
    close: () => browser.close(),
  };
};
