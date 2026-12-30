// @ts-check
// F-256-T14: the live rules map on the Workshop's Summary tab, in Chrome (run `npm run build` first): a line per project
// with its counts, the CI of its main and how old the reading is; a line opens its rules with what stands behind each. A
// project that cannot be read says so, and the page is all green only when every project is. Italian and English; axe
// clean; phone width. Neutral invented data. NERV_SHOTS names a folder that keeps the pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { ruleId } from '../tools/check-rules.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { rulesClones } from './fixtures/rules-clones.ts';

const AXE = axeRun('[data-testid="sm-sec-rules"]', {});
const CHECKED = 'Every lamp has a **switch**, and `npm test` presses it.';
const JUDGED = 'A lamp suits its room.';
// A long answer is cut in its cell and whole in its tip, so the rule keeps the width.
const REVIEWER = 'the independent reviewer of the pull request, who reads the plan of the hall';
const CUT = 'the independent reviewer of the pull request, w…';
const LATER = 'A cable is never longer than the hall it crosses, whatever the plan of the hall says about it.';

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      tab: 'Summary',
      bad: 'Projects not green: 3 of 3.',
      good: 'All green: every rule of every project has a check or a person who decides.',
      green: 'Green',
      open: 'Open: 1',
      uncounted: 'Procedures not counted',
      unread: 'Not read',
      procedures: 'Not counted yet',
      ci: 'Green, ',
      age: '5 min ago',
      kinds: ['Open step', 'Check', 'A person decides'],
    },
  ],
  [
    'it',
    {
      tab: 'Riepilogo',
      bad: 'Progetti non verdi: 3 su 3.',
      good: 'Tutto verde: ogni regola di ogni progetto ha un controllo o una persona che decide.',
      green: 'Verde',
      open: 'Aperte: 1',
      uncounted: 'Procedure non contate',
      unread: 'Non letto',
      procedures: 'Non ancora contate',
      ci: 'Verde, ',
      age: '5 min fa',
      kinds: ['Passo aperto', 'Controllo', 'Decide una persona'],
    },
  ],
])) {
  test(`the Summary's rules map says what stands behind every rule (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-rules-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-rules-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const fixture = rulesClones();
    const files = (/** @type {object} */ later, open = 0, counted = true) => ({
      'AGENTS.md': `- ${CHECKED}\n- ${JUDGED}\n- ${LATER}\n`,
      'package.json': '{}',
      'tools/rules-enforced.json': JSON.stringify({
        open: 0,
        rules: { [ruleId(CHECKED)]: { by: 'check', check: 'check:lamps', proof: 'harness' } },
        ...(counted ? { procedures: {} } : {}),
      }),
      'docs/rules-enforced.json': JSON.stringify({
        open,
        rules: { [ruleId(JUDGED)]: { by: 'judgement', who: REVIEWER }, [ruleId(LATER)]: later },
      }),
    });
    const checked = { by: 'check', check: 'test/cable.test.ts', proof: 'test/cable.test.ts' };
    fixture.commit('alpha', files(checked, 0, false));
    fixture.commit('beta', files({ by: 'open', step: 'F-001-T01' }, 1));
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [],
      edges: [],
      repos: ['alpha', 'beta', 'gamma'].map((id) => ({ id, emoji: null, label: id[0]?.toUpperCase() + id.slice(1) })),
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexHealth: () => ({
        state: 'ready',
        projects: ['alpha', 'beta', 'gamma'].map((repo) => ({
          repo,
          harnessVersion: null,
          lastAudit: null,
          reviews: [],
          readAt: new Date(Date.now() - 5 * 60_000 - 5000).toISOString(),
          activities: [
            {
              kind: 'ci',
              last: '2026-12-29',
              next: null,
              state: 'fine',
              evidence: `https://github.com/voidbrain/${repo}/actions/runs/1`,
            },
          ],
        })),
      }),
    });
    const token = 'm'.repeat(32);
    const server = makeServer(store, token, {
      webRoot: root,
      language,
      timeZone: 'Europe/Rome',
      indexClones: fixture.clones,
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const at = (/** @type {string} */ id) => `document.querySelector('[data-testid="${id}"]')`;
    const row = (/** @type {string} */ name) =>
      `[...${at('rm-projects')}.querySelectorAll('tbody tr')].find((r) => r.textContent.trim().startsWith('${name}'))`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const text = (/** @type {string} */ of) => evaluate(`${of}?.textContent.replace(/\\s+/g, ' ').trim() ?? ''`);
        const size = (/** @type {number} */ width, /** @type {number} */ height, mobile = false) =>
          page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
        const shot = async (/** @type {string} */ name) => {
          if (!process.env.NERV_SHOTS) return;
          await evaluate(`${at('sm-sec-rules')}.scrollIntoView({ block: 'start' })`);
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(process.env.NERV_SHOTS, `rules-map-${language}-${name}.png`), Buffer.from(data, 'base64'));
        };
        await size(1440, 1000);
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`${at('li-tab-summary')}?.textContent.trim() === ${JSON.stringify(words.tab)}`, 30000);
        await evaluate(`${at('li-tab-summary')}.click()`);
        await until(`${at('rm-projects')}?.querySelectorAll('tbody tr').length === 3`, 15000);

        assert.equal(await text(at('rm-all')), words.bad);
        const alpha = await text(row('Alpha'));
        for (const part of [words.uncounted, words.procedures, words.ci, words.age])
          assert.ok(alpha.includes(part), `${part} in "${alpha}"`);
        assert.ok(!alpha.replace(words.ci, '').includes(words.green), `not green while part is not counted: ${alpha}`);
        assert.ok((await text(row('Beta'))).includes(words.open));
        const gamma = await text(row('Gamma'));
        assert.ok(gamma.includes(words.unread), gamma);
        assert.doesNotMatch(gamma, /\b0\b/, 'a project that was not read has no number');
        assert.ok(!gamma.replace(words.ci, '').includes(words.green), `only its CI is green: ${gamma}`);
        assert.equal(
          await evaluate(`${row('Alpha')}.querySelector('a')?.href`),
          'https://github.com/voidbrain/alpha/actions/runs/1',
        );
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe, closed');

        // A line opens its rules, what is open first, each as plain words with what stands behind it.
        await evaluate(`${row('Beta')}.querySelector('button').click()`);
        await until(`${at('rm-rules')}?.querySelectorAll(':scope tbody tr').length === 3`, 5000);
        const rules = await evaluate(
          `[...${at('rm-rules')}.querySelectorAll(':scope tbody tr')].map((r) => [...r.children].map((c) => { const seen = c.cloneNode(true); seen.querySelectorAll('.bx-data-table-sr-only').forEach((x) => x.remove()); return seen.textContent.replace(/\\s+/g, ' ').trim(); }))`,
        );
        assert.deepEqual(
          rules.map((/** @type {string[]} */ r) => r.slice(0, 3)),
          [
            [LATER, words.kinds[0], 'F-001-T01'],
            ['Every lamp has a switch, and npm test presses it.', words.kinds[1], 'check:lamps'],
            [JUDGED, words.kinds[2], CUT],
          ],
        );
        assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe, open');
        await shot('desktop');

        // Why a project was not read stands in its panel.
        await evaluate(`${row('Gamma')}.querySelector('button').click()`);
        await until(`!!${at('rm-unread')}`, 5000);
        assert.match(await text(at('rm-unread')), /clone/);

        // A phone: the page does not scroll sideways, the table does inside itself.
        await size(390, 844, true);
        await evaluate(`${row('Beta')}.querySelector('button').click()`);
        await until(`!!${at('rm-rules')}`, 5000);
        assert.ok(
          await evaluate(
            `${at('sm-sec-rules')}.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth`,
          ),
          'no sideways scroll at 390 px',
        );
        await shot('phone');

        // All green only once nothing is open; Refresh reads main again.
        await size(1440, 1000);
        fixture.commit('alpha', files(checked));
        fixture.commit('beta', files(checked));
        fixture.commit('gamma', files(checked));
        await evaluate(`${at('ws-refresh')}.querySelector('button').click()`);
        await until(
          `${at('rm-all')}?.textContent.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(words.good)}`,
          15000,
        );
        assert.deepEqual(errors, []);
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      fixture.close();
      rmSync(root, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
}
