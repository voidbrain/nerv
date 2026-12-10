// @ts-check
// F-187-T01: the Workshop's graph problems in a folded section with their count; one line per cause, each saying who
// acts; a repository the index could not read is one line. Italian and English; axe clean; no sideways scroll at
// phone width. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: {
    summary: 'Graph problems (4)',
    repo: /beta: the index could not read this repository .*; 3 references wait on it\./,
    who: /Who acts: an agent/,
  },
  it: {
    summary: 'Problemi del grafo (4)',
    repo: /beta: l’indice non ha potuto leggere questo repository .*; 3 riferimenti lo aspettano\./,
    who: /Chi agisce: un agente/,
  },
};
const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`graph problems fold into one line per cause, saying who acts (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-problems-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-problems-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const ref = (n) => ({
      kind: 'unknown-reference',
      repo: 'alpha',
      from: 'alpha:F-001-T01',
      target: `beta:F-002-T0${n}`,
      message: `alpha:F-001-T01 depends on unknown reference beta:F-002-T0${n}`,
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Invented step',
          status: 'planned',
          state: 'blocked',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
          source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      problems: [
        {
          kind: 'unreadable-repository',
          repo: 'beta',
          message: 'beta: docs/work/records/F-002.json is not valid JSON',
        },
        ref(1),
        ref(2),
        ref(3),
      ],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="wg-problems"] summary')}`, 30000);
        assert.equal(
          await evaluate(`${q('[data-testid="wg-problems"] summary')}.textContent.trim()`),
          WORDS[language].summary,
        );
        assert.equal(await evaluate(`${q('[data-testid="wg-problems"] details')}.open`), false, 'folded by default');
        await evaluate(`${q('[data-testid="wg-problems"] summary')}.click()`);
        const lines = await evaluate(
          `[...document.querySelectorAll('[data-testid="wg-problems"] li')].map((li) => li.textContent.replace(/\\s+/g, ' ').trim())`,
        );
        assert.equal(lines.length, 1, 'the unreadable repository and the references into it are one line');
        assert.match(lines[0], WORDS[language].repo);
        assert.match(lines[0], WORDS[language].who);

        await evaluate(AXE_SOURCE);
        const ax = await evaluate(axeRun('[data-testid="wg-problems"]'));
        assert.deepEqual(ax.violations, [], 'axe');
        await page('Emulation.setDeviceMetricsOverride', {
          width: 320,
          height: 740,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 120));
        assert.equal(
          await evaluate(`${q('[data-testid="wg-problems"]')}.getBoundingClientRect().right <= window.innerWidth`),
          true,
          'no sideways scroll at phone width',
        );
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
}
