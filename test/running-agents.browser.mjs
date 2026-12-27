// @ts-check
// F-170-T07: the header strip names the running agents (project and step each) next to the usage bar, on the Workshop
// and on /full; since F-174-T07 (requirement changed) a press opens the agents panel, whose link opens the coding jobs on
// /coding (F-174-T11); nothing shows when no agent runs and NERV has no queues. In Chrome (run `npm run build`
// first), Italian and English, axe clean, no sideways scroll at 390 px. Neutral invented jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

const WORDS = {
  en: '2 agents: NERV F-164-T53 · Harness F-119-T12',
  it: '2 agenti: NERV F-164-T53 · Harness F-119-T12',
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the header names the running agents (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-agents-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-agents-home-'));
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
    Object.assign(store, { codingJobList: async () => jobs });
    const token = 'g'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const strip = `document.querySelector('[data-testid="running-agents"]')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${strip}`, 30000);
        const text = `${strip}?.textContent.replace(/\\s+/g, ' ').trim()`;
        await until(`${text} === ${JSON.stringify('● ' + WORDS[language])}`, 10000);
        await evaluate(AXE_SOURCE);
        // axe cannot decide a one-character mark; its contrast is measured instead.
        assert.deepEqual(
          await evaluate(axeRun('nerv-running-agents', { '.dot': 'measured by textContrast below' })),
          { violations: [], undecided: [] },
          'axe',
        );
        assert.deepEqual(await evaluate(textContrast('nerv-running-agents .dot')), [], 'the dot is readable');
        // A click opens the coding jobs, on the Coding page since F-174-T11.
        await evaluate(`${strip}.querySelector('button').click()`);
        const link = `document.querySelector('[data-testid="agents-panel"] dialog[open] a[href="/coding"]')`;
        await until(`!!${link}`, 10000);
        await evaluate(`${link}.click()`);
        await until(`location.pathname === '/coding' && !!document.querySelector('nerv-coding-jobs-card')`, 30000);
        await until(`!!${strip}`, 30000);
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
        // No agent running: nothing shows.
        jobs = [];
        await page('Page.reload', {});
        await until(`!!document.querySelector('nerv-running-agents')`, 30000);
        await new Promise((done) => setTimeout(done, 1000));
        assert.equal(await evaluate(`!!${strip}`), false);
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
  });
}
