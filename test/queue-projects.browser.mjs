// @ts-check
// F-185-T78: + Queue takes whole projects, in the built app: "All that nobody works on" ticks the projects no queue,
// job or session holds and names them before the save, and the saved run carries them. English and Italian, at 1440
// and 390 px. In Chrome (run `npm run build` first). Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

const WORDS = {
  en: { idle: 'All that nobody works on', named: 'Nobody works on: Alpha, Beta' },
  it: { idle: 'Tutti quelli a cui nessuno lavora', named: 'A cui nessuno lavora: Alpha, Beta' },
};

const SIZES = [
  { width: 1440, height: 1000, mobile: false },
  { width: 390, height: 844, mobile: true },
];

const node = (repo, n) => ({
  id: `${repo}:F-001-T0${n}`,
  repo,
  stepId: `F-001-T0${n}`,
  parent: 'F-001',
  kind: 'step',
  title: `Invented step ${repo} ${n}`,
  status: 'planned',
  state: 'available',
  areas: ['core'],
  area: 'core',
  agentHours: 1,
  remainingHours: 1,
  dependsOn: [],
  placement: n + (repo === 'beta' ? 10 : 0),
  source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
});

for (const language of /** @type {const} */ (['en', 'it'])) {
  for (const size of SIZES) {
    test(
      `+ Queue takes the projects nobody works on (${language}, ${size.width} px)`,
      { timeout: 240000 },
      async () => {
        const w = WORDS[language];
        const root = mkdtempSync(join(tmpdir(), 'nerv-queue-projects-web-'));
        const home = mkdtempSync(join(tmpdir(), 'nerv-queue-projects-home-'));
        cpSync(resolve('dist/web/browser'), root, { recursive: true });
        const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
          version: 1,
          nodes: [node('alpha', 1), node('alpha', 2), node('beta', 1)],
          edges: [],
          repos: [
            { id: 'alpha', emoji: null, label: 'Alpha' },
            { id: 'beta', emoji: null, label: 'Beta' },
          ],
        });
        const store = new Store(':memory:', undefined, { home });
        Object.assign(store, {
          liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
          queueControls: () => [],
          queueControl: () => undefined,
          creditLimits: () => ({ jobUsd: 1, dayUsd: 5 }),
        });
        const token = 's'.repeat(32);
        const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
        await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
        const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
        const saved = async () =>
          await (
            await fetch(origin + '/api/live-index/forecast-settings', { headers: { authorization: 'Bearer ' + token } })
          ).json();
        const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
        try {
          await browser(async ({ page, evaluate, until, errors }) => {
            await page('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1 });
            const login = await (
              await fetch(origin + '/api/session/codes', {
                method: 'POST',
                headers: { authorization: 'Bearer ' + token },
              })
            ).json();
            await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
            await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
            await until(`document.documentElement.lang === '${language}'`, 10000);
            await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
            await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
            await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
            const open = q('nerv-queue-form [data-testid="qf-open"] button');
            await until(`!!${open}`, 10000);
            await evaluate(`${open}.click()`);
            await until(`!!${q('[data-testid="qf-projects"]')}`, 5000);

            // The choice names the projects it found before the save.
            assert.equal(await evaluate(`${q('[data-testid="qf-idle"] button')}.textContent.trim()`), w.idle);
            assert.equal(await evaluate(`${q('[data-testid="qf-idle-names"]')}.textContent.trim()`), w.named);
            await evaluate(`${q('[data-testid="qf-idle"] button')}.click()`);
            await evaluate(`${q('[data-testid="qf-save"] button')}.click()`);

            let s = await saved();
            for (let i = 0; i < 50 && !s.runs; i++) s = await new Promise((r) => setTimeout(r, 100)).then(saved);
            assert.deepEqual(s.runs[0].projects, ['alpha', 'beta']);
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
      },
    );
  }
}
