// @ts-check
// F-239-T02: the question about a repository's Git settings on the page, end to end in Chrome (run `npm run build`
// first): the production build, the real service and real Git repositories, in English and Italian. It stands above the
// Workshop, its river of queues and Home; each button does what it says; axe clean, no sideways scroll at 390 px.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GIT_SETTINGS_WORDS } from '../src/git-settings-text.ts';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const CLEAN = { violations: [], undecided: [] };
const TOKEN = 'g'.repeat(32);

for (const language of /** @type {const} */ (['en', 'it']))
  test(
    `F-239-T02: the owner answers about the Git settings on the page (${language})`,
    { timeout: 180000 },
    async () => {
      const words = GIT_SETTINGS_WORDS[language];
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-git-settings-web-')));
      const [home, web] = [join(root, 'home'), join(root, 'web')];
      mkdirSync(home);
      cpSync(resolve('dist/web/browser'), web, { recursive: true });
      const repos = ['alpha', 'beta'].map((id) => ({ id, localPath: join(root, id), defaultBranch: 'main' }));
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ port: 4317, language, timeZone: 'Europe/Rome', codingRepos: repos }),
      );
      const file = (/** @type {number} */ i) => join(repos[i].localPath, '.git', 'config');
      const from = JSON.stringify(new URL('../src/shared-git-config.ts', import.meta.url).href);
      const before = repos.map(({ localPath }, i) => {
        execFileSync('git', ['init', '-q', '-b', 'main', localPath]);
        const script = join(root, 'stop.ts');
        const args = [join(localPath, '.git'), 'coding/cut', home].map((x) => JSON.stringify(x)).join(', ');
        writeFileSync(
          script,
          `import { joinSharedConfig } from ${from};\nawait joinSharedConfig(${args});\nprocess.exit(9);\n`,
        );
        assert.throws(() => execFileSync(process.execPath, [script], { stdio: 'pipe' }), { status: 9 });
        const text = readFileSync(file(i), 'utf8');
        writeFileSync(file(i), `${text}[invented]\n\ton = true\n\tname = private-value\n`);
        return text;
      });
      const store = new Store(join(home, 'nerv.db'), undefined, { home });
      const server = makeServer(store, TOKEN, { webRoot: web, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const size = (/** @type {number} */ width, /** @type {number} */ height) =>
            page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
          const shot = async (/** @type {string} */ name) => {
            if (!process.env.NERV_SHOT_DIR) return;
            const { data } = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(join(process.env.NERV_SHOT_DIR, `${language}-${name}.png`), Buffer.from(data, 'base64'));
          };
          const open = async (/** @type {string} */ path) => {
            const codes = await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + TOKEN },
            });
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: `${origin}${path}#code=${(await codes.json()).code}` });
          };
          const asked = `[...document.querySelectorAll('[data-testid="git-settings"]')]`;
          const press = (/** @type {string} */ repo, /** @type {string} */ words) =>
            evaluate(
              `[...${asked}.find((a) => a.textContent.includes(${JSON.stringify(repo)})).querySelectorAll('button')]` +
                `.find((b) => b.textContent.trim() === ${JSON.stringify(words)}).click()`,
            );

          for (const path of ['/', '/workshop', '/coding']) {
            await open(path);
            await until(`${asked}.length === 2`, 30000);
          }
          const text = await evaluate(`${asked}[0].innerText`);
          for (const said of [words.title.replace('{repo}', 'alpha'), words.why, 'invented.on', 'invented.name'])
            assert.ok(text.includes(said), `${said} in ${text}`);
          assert.ok(!text.includes('private-value'));
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-git-settings')), CLEAN, 'axe');
          await shot('1440');
          await size(390, 844);
          assert.ok(await evaluate(`document.documentElement.scrollWidth <= 390`), 'no sideways scroll');
          assert.deepEqual(await evaluate(axeRun('nerv-git-settings')), CLEAN, 'axe at 390');
          await shot('390');

          await press('alpha', words.restore);
          await until(`${asked}.length === 1`);
          assert.equal(readFileSync(file(0), 'utf8'), before[0]);

          // They change once more between the look and the press: nothing is done, and the page says it.
          writeFileSync(file(1), `${before[1]}[invented]\n\tother = x\n`);
          await press('beta', words.keep);
          await until(`${asked}[0].innerText.includes(${JSON.stringify(words.changed)})`);
          await until(`${asked}[0].innerText.includes('invented.other')`);
          await press('beta', words.keep);
          await until(`${asked}.length === 0`);
          assert.equal(readFileSync(file(1), 'utf8'), `${before[1]}[invented]\n\tother = x\n`);
          assert.equal(store.gitSettings?.open().length, 0);
          const inbox = store.inboxHistory(0, 50).items.filter((i) => i.message.includes(words.keep));
          assert.equal(inbox.length, 2, 'one notice for each repository');
          assert.deepEqual(errors, []);
        });
      } finally {
        await new Promise((done) => {
          server.close(done);
          server.closeAllConnections();
        });
        store.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
