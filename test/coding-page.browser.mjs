// @ts-check
// F-174-T11 (owner 2026-12-14: "coding page up"; the page was decided 2026-12-04, docs/decisions/web-terminals.md
// section 1): the Coding page at /coding, with a nav entry on the Dashboard and the Workshop; the coding job list and
// the job view moved there from the Dashboard, which keeps one line per running job (project and step, agent, state)
// linking to /coding. In Chrome (run `npm run build` first), English and Italian, axe clean, no sideways scroll at
// 390 px. Neutral invented jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    nav: 'Coding',
    none: 'No coding job is running.',
    summary: '2 jobs running · 1 waiting · 1 failed in the last day',
    line: ['NERV F-164-T53 · claude · running', 'Harness F-119-T12 · claude · running'],
  },
  it: {
    nav: 'Coding',
    none: 'Nessun lavoro di codice in corso.',
    summary: '2 lavori in corso · 1 in attesa · 1 non riuscito nell’ultimo giorno',
    line: ['NERV F-164-T53 · claude · in corso', 'Harness F-119-T12 · claude · in corso'],
  },
};
const NO_FINDINGS = { violations: [], undecided: [] };

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the Coding page holds the coding jobs; the Dashboard keeps one line per running job (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-coding-page-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-coding-page-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const job = (repoId, stepId, started, state = 'running') => ({
        jobId: `job-${repoId}-${stepId}`,
        worktreeJob: `job-${repoId}-${stepId}`,
        repoId,
        agent: 'claude',
        model: null,
        stepId,
        started,
        state,
      });
      let jobs = [
        job('nerv', 'F-164-T53', '2026-12-06T10:00:00.000Z'),
        job('project-harness', 'F-119-T12', '2026-12-06T10:05:00.000Z'),
        job('nerv', 'F-164-T50', '2026-12-06T09:00:00.000Z', 'completed'),
      ];
      const store = new Store(':memory:', undefined, { home });
      let listFails = false;
      Object.assign(store, {
        codingJobList: async () => {
          if (listFails) throw new Error('Coding jobs unavailable');
          return jobs;
        },
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const signIn = async (page, route) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: 'about:blank' });
        await page('Page.navigate', { url: origin + route + '#code=' + login.code });
      };
      const lines = `[...document.querySelectorAll('[data-testid="cj-line"]')].map((a) => a.textContent.replace(/\\s+/g, ' ').trim())`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          // The Dashboard: one line per running job, each a link to /coding; the full card is gone.
          await signIn(page, '/full');
          await until(`document.querySelectorAll('[data-testid="cj-line"]').length === 2`, 30000);
          // The page takes NERV's language from the feed a moment after it draws.
          await until(`JSON.stringify(${lines}) === ${JSON.stringify(JSON.stringify(WORDS[language].line))}`, 10000);
          assert.equal(
            await evaluate(`!!document.querySelector('nerv-coding-jobs-card')`),
            false,
            'the card left /full',
          );
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('[data-testid="cj-line"]')].map((a) => a.getAttribute('href'))`,
            ),
            ['/coding', '/coding'],
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('nerv-running-agents[lines]')),
            NO_FINDINGS,
            'axe on the Dashboard lines',
          );

          // The nav entry on the Dashboard opens the Coding page, where the job list and the job view are.
          const nav = `document.querySelector('nerv-dashboard nav a[href="/coding"]')`;
          // Owner 2026-12-14 ("Workshop link yes"): the Dashboard and the Coding page link to the Workshop.
          const workshopLink = `document.querySelector('nerv-dashboard nav a[href="/workshop"]')?.getAttribute('href') ?? ''`;
          // F-121-T13: and to the Print window, in the owner's language.
          const printLink = `(() => { const a = document.querySelector('nerv-dashboard nav a[href="/print"]'); return a && a.textContent.trim(); })()`;
          const printName = language === 'it' ? 'Stampa' : 'Print';
          assert.equal(await evaluate(workshopLink), '/workshop', 'Workshop link on the Dashboard');
          assert.equal(await evaluate(printLink), printName, 'Print link on the Dashboard');
          assert.equal(await evaluate(`${nav}?.textContent.trim()`), WORDS[language].nav);
          await evaluate(`${nav}.click()`);
          await until(
            `location.pathname === '/coding' && !!document.querySelector('nerv-coding-jobs-card li[data-job]')`,
            30000,
          );
          assert.equal(await evaluate('document.title'), 'NERV · Coding');
          assert.equal(await evaluate(`document.querySelectorAll('nerv-coding-jobs-card li[data-job]').length`), 3);
          assert.equal(
            await evaluate(`!!document.querySelector('[data-testid="cj-line"]')`),
            false,
            'no lines on /coding',
          );
          assert.equal(
            await evaluate(`!!document.querySelector('nerv-dashboard .glance')`),
            false,
            'no Dashboard sections',
          );
          assert.equal(
            await evaluate(
              `document.querySelector('nerv-dashboard nav a[href="/coding"]')?.getAttribute('aria-current')`,
            ),
            'page',
            'the page itself is marked among the links',
          );
          assert.equal(await evaluate(workshopLink), '/workshop', 'Workshop link on the Coding page');
          assert.equal(await evaluate(printLink), printName, 'Print link on the Coding page');
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('nerv-dashboard main')),
            NO_FINDINGS,
            'axe on /coding (the header strip is measured in running-agents.browser.mjs)',
          );

          // A line on the Dashboard leads to the job view on /coding.
          await signIn(page, '/full');
          await until(`!!document.querySelector('[data-testid="cj-line"]')`, 30000);
          await evaluate(`document.querySelector('[data-testid="cj-line"]').click()`);
          await until(
            `location.pathname === '/coding' && !!document.querySelector('nerv-coding-jobs-card li[data-job="job-nerv-F-164-T53"] .toggle')`,
            30000,
          );

          // The Workshop has the entry too; /coding opened directly signs in and shows the list.
          await signIn(page, '/workshop');
          await until(`!!${nav}`, 30000);
          await signIn(page, '/coding');
          await until(`document.querySelectorAll('nerv-coding-jobs-card li[data-job]').length === 3`, 30000);
          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await new Promise((done) => setTimeout(done, 300));
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px',
          );
          // The Dashboard at 390 px too; with no job running it says so, and it never says so while the list fails.
          await signIn(page, '/full');
          await until(`document.querySelectorAll('[data-testid="cj-line"]').length === 2`, 30000);
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px on the Dashboard',
          );
          // F-216-T05: over the lines, how many run, wait for their limit and failed in the last day, one link.
          const summary = `document.querySelector('[data-testid="cj-summary"]')`;
          const recent = new Date(Date.now() - 3_600_000).toISOString();
          jobs = [
            ...jobs,
            { ...job('nerv', 'F-164-T60', recent, 'failed'), ended: recent },
            { ...job('nerv', 'F-164-T61', '2026-12-05T09:00:00.000Z', 'failed'), ended: '2026-12-05T10:00:00.000Z' },
            {
              ...job('nerv', 'F-164-T62', recent, 'failed'),
              ended: recent,
              goesOn: new Date(Date.now() + 3_600_000).toISOString(),
            },
          ];
          await signIn(page, '/full');
          await until(
            `${summary}?.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(WORDS[language].summary)}`,
            30000,
          );
          assert.equal(await evaluate(`${summary}.getAttribute('href')`), '/coding');
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-running-agents[lines]')), NO_FINDINGS, 'axe on the summary');
          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            'no sideways scroll at 390 px with the summary',
          );
          const empty = `document.querySelector('nerv-running-agents[lines] .empty')?.textContent ?? ''`;
          jobs = [];
          await signIn(page, '/full');
          await until(`${empty}.includes(${JSON.stringify(WORDS[language].none)})`, 30000);
          listFails = true;
          await signIn(page, '/full');
          await until(`!!document.querySelector('nerv-running-agents[lines] .nerv-panel')`, 30000);
          await new Promise((done) => setTimeout(done, 1000));
          assert.equal(await evaluate(empty), '', 'a failed list never reads as no job running');
          assert.equal(
            await evaluate(`!!document.querySelector('nerv-running-agents[lines] a[href="/coding"]')`),
            true,
          );
          assert.deepEqual(errors, [], 'no page errors');
        });
      } finally {
        await new Promise((done) => {
          server.close(() => done(undefined));
          server.closeAllConnections();
        });
        store.close();
        for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
      }
    },
  );
}

test('F-276-T01: an outside agent without a step is listed by its name', { timeout: 120000 }, async () => {
  const store = new Store(':memory:');
  const agents = store.outsideAgents();
  agents.start(null, 'reads the logs', null, undefined, 'Reader');
  agents.start('beta:F-002-T01', 'reviews the plan', 7, undefined, 'Reviewer');
  const token = 'k'.repeat(32);
  const server = makeServer(store, token, { webRoot: resolve('dist/web/browser'), language: 'en', timeZone: 'UTC' });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
  try {
    await browser(async ({ page, evaluate, until, errors }) => {
      const login = await (
        await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
      ).json();
      await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
      const text = (/** @type {string} */ part) =>
        `[...document.querySelectorAll('nerv-coding-jobs-card li[data-job] ${part}')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim())`;
      await until(`${text('.title')}.length === 2`, 30000);
      const [titles, whats] = [await evaluate(text('.title')), await evaluate(text('.what'))];
      assert.deepEqual(titles.toSorted(), ['Beta F-002-T01', 'Reader']);
      assert.deepEqual(whats.toSorted(), ['reads the logs', 'reviews the plan · #7']);
      // The Dashboard's line names it once.
      await page('Page.navigate', { url: origin + '/full' });
      const lines = `[...document.querySelectorAll('[data-testid="cj-line"]')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim())`;
      await until(`${lines}.length === 2`, 30000);
      assert.deepEqual((await evaluate(lines)).toSorted(), [
        'Beta F-002-T01: reviews the plan (#7) · Reviewer · running',
        'Reader: reads the logs · running',
      ]);
      assert.deepEqual(errors, []);
    });
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
  }
});
