// @ts-check
// F-090-T10: the Coding jobs card on /full end to end in Chrome (run `npm run build` first): a running job's output
// streams from the service, redacted; it ends with the job; a reload shows it again; Italian, axe in Simple and Eva,
// dark and light, and at 320 px. Neutral invented data and an invented secret only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const AXE = axeRun('nerv-coding-jobs-card');
const NO_FINDINGS = { violations: [], undecided: [] };
const SELECT = { lang: 0, theme: 1, mode: 2 };
const choose = (evaluate, index, value) =>
  evaluate(
    `(() => { const s = document.querySelectorAll('nerv-dashboard select')[${index}]; s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`,
  );

test('the Coding jobs card streams a running job’s redacted output until it ends', { timeout: 180000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-coding-card-'));
  const web = join(root, 'web');
  cpSync(resolve('dist/web/browser'), web, { recursive: true });
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  const store = new Store(join(root, 'nerv.db'));
  /** @type {(t: string) => void} */
  let say = () => {};
  /** @type {() => void} */
  let finish = () => {};
  const finished = new Promise((r) => (finish = () => r(undefined)));
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async (_w, _p, _s, onOutput) => {
      say = (t) => onOutput?.(t);
      await finished;
      return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
    },
    notify: () => {},
  });
  const token = 'c'.repeat(32);
  const server = makeServer(store, token, { webRoot: web, language: 'en', timeZone: 'Europe/Rome' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
    const { jobId } = store.codingJobs.start(
      { repoId: 'sample', agent: 'opencode', model: 'qwen3-coder:30b', prompt: 'p', stepId: 'F-153-T06' },
      sortie,
    );
    await new Promise((r) => setTimeout(r, 50));
    say('installing\nusing ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 to read\n');
    await browser(async ({ page, evaluate, until, errors }) => {
      const open = async () => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/full#code=' + login.code });
        await until(`!!document.querySelector('nerv-coding-jobs-card li[data-job="${jobId}"] .toggle')`, 30000);
      };
      await open();
      const row = `nerv-coding-jobs-card li[data-job="${jobId}"]`;
      assert.match(
        await evaluate(`document.querySelector('${row} .title').textContent`),
        /F-153-T06 · sample · opencode/,
      );
      await evaluate(`document.querySelector('${row} .toggle').click()`);
      await until(
        `document.querySelector('${row} [data-testid="cj-output"]')?.textContent.includes('[redacted]')`,
        10000,
      );
      const shown = await evaluate(`document.querySelector('${row} [data-testid="cj-output"]').textContent`);
      assert.ok(!shown.includes('ghp_'), 'the secret never reaches the page');
      assert.equal(await evaluate(`document.querySelector('${row} .toggle').getAttribute('aria-expanded')`), 'true');

      await evaluate(AXE_SOURCE);
      for (const theme of ['simple', 'eva'])
        for (const mode of ['dark', 'light']) {
          await choose(evaluate, SELECT.theme, theme);
          await choose(evaluate, SELECT.mode, mode);
          await new Promise((r) => setTimeout(r, 100));
          assert.deepEqual(await evaluate(AXE), NO_FINDINGS, `axe ${theme} ${mode}`);
        }

      say('12 passing\n');
      finish();
      await until(
        `document.querySelector('${row} [data-testid="cj-output"]')?.textContent.includes('12 passing')`,
        10000,
      );
      await until(`document.querySelector('${row} .meta')?.textContent.includes('The job has ended')`, 10000);

      // A reload shows the output again, from what the service keeps.
      await page('Page.reload', { ignoreCache: true });
      await until(
        `!!document.querySelector('${row} .toggle') && document.querySelector('${row} .toggle').getAttribute('aria-expanded') === 'false'`,
        30000,
      );
      await evaluate(`document.querySelector('${row} .toggle').click()`);
      await until(
        `document.querySelector('${row} [data-testid="cj-output"]')?.textContent.includes('installing')`,
        10000,
      );
      assert.match(await evaluate(`document.querySelector('${row} .state').textContent`), /completed/);

      await choose(evaluate, SELECT.lang, 'it');
      await until(`document.querySelector('${row} .toggle')?.textContent.includes('Nascondi output')`, 5000);
      assert.match(await evaluate(`document.querySelector('${row} .state').textContent`), /finito/);
      assert.match(await evaluate(`document.querySelector('${row} .meta').textContent`), /Il lavoro è finito/);

      await page('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true });
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(await evaluate('document.documentElement.scrollWidth <= 320'), true, 'no sideways scroll at 320 px');
      await evaluate(AXE_SOURCE);
      assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe at 320 px');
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
});
