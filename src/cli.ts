// One-off run: `npm run test` (or `npm run test -- other-file.json`)
// Claims every available reward for all enabled accounts in login.json.
import { isEnabled, loadAccounts } from './claim.js';
import { consoleLog as log } from './log.js';
import { createPlaywrightVisitor } from './playwright-visitor.js';
import { createRunner } from './runner.js';
import { createStore } from './store.js';

const file = process.argv[2] ?? process.env.ACCOUNTS_FILE ?? './login.json';
const all = await loadAccounts(file).catch((err: Error) => {
  console.error(`Could not read accounts from ${file}: ${err.message}`);
  console.error('Create it like login.example.json: [{ "id": "AB12CD34", "pswd": "..." }]');
  process.exit(1);
});
const accounts = all.filter(isEnabled);
if (accounts.length < all.length) log(`Skipping ${all.length - accounts.length} disabled account(s)`);

const store = createStore({ accountsFile: file, historyFile: process.env.HISTORY_FILE ?? './data/history.json' });
const runner = createRunner({ store, createVisitor: createPlaywrightVisitor, log });
const run = await runner.start(accounts, 'cli').done;
process.exitCode = run.error || run.results.some((r) => !r.ok) ? 1 : 0;
