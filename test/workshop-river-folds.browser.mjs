// @ts-check
// F-181-T28 (owner 2026-12-12 in chat: "river, future days and milestone expandable"): every future day group of the
// river's pool and every milestone folds to its count and hours and unfolds on a click or Enter (aria-expanded),
// through 🧱 Bricks bx-river's fold (0.30.0, F-033-T15); the open groups are kept on the device; a milestone unfolds
// into the pool steps it waits on; a folded group's lines end at its head. Italian and English, axe clean. In Chrome
// (run `npm run build` first) on one fixed clock. Neutral invented data.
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
import { pinClock } from './fixtures/clock.mjs';

const CLOCK = pinClock();
const WORDS = { en: { steps: /\d+ steps? · \d+(\.\d+)? h/ }, it: { steps: /\d+ pass[oi] · \d+(\.\d+)? h/ } };

const id = (n) => `F-00${n > 4 ? 2 : 1}-T${String(n).padStart(2, '0')}`;
const step = (n, over = {}) => ({
  id: `alpha:${id(n)}`,
  repo: 'alpha',
  stepId: id(n),
  parent: n > 4 ? 'F-002' : 'F-001',
  kind: 'step',
  title: `Invented step ${n}`,
  status: 'planned',
  state: 'available',
  areas: ['core'],
  area: 'core',
  agentHours: 1,
  remainingHours: 1,
  dependsOn: [],
  placement: n,
  source: { file: `docs/work/tasks/${id(n)}.json`, url: null },
  ...over,
});
// Four agent steps in the batches, then a chain of owner checks over the coming days, each with an agent step after it.
const owner = (n) =>
  step(n, {
    title: `Invented owner check ${n}`,
    ownerKind: 'check',
    ownerHours: 2,
    agentHours: 0,
    remainingHours: 2,
    ...(n > 5 ? { state: 'locked', agentReady: false, dependsOn: [`alpha:${id(n - 2)}`] } : {}),
  });
const after = (n) => step(n, { state: 'locked', agentReady: false, dependsOn: [`alpha:${id(n - 1)}`] });

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `every future day group and milestone of the river's pool folds and unfolds (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-folds-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-folds-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          ...[1, 2, 3, 4].map((n) => step(n)),
          ...Array.from({ length: 24 }, (_, i) => (i % 2 ? after(5 + i) : owner(5 + i))),
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'f'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const pool = `document.querySelector('[data-testid="wg-river"] bx-river .bx-rv-pool')`;
      const heads = `[...${pool}.querySelectorAll('.bx-rv-pool-group > .bx-rv-pool-label')]`;
      const head = (gid) => `${pool}.querySelector('[data-pool-group="${gid}"] > .bx-rv-pool-label')`;
      const chips = (gid) => `${pool}.querySelectorAll('[data-pool-group="${gid}"] [data-pool-step]').length`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
          const open = async () => {
            await until(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 30000);
            await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
            // F-181-T33: the pool opens as the mock's flow; the folds are read on its grouped list, a click away.
            const views = `document.querySelectorAll('[data-testid="wg-river"] bx-river .bx-rv-views button')`;
            await until(`${views}.length === 2`, 15000);
            await evaluate(`${views}[1].click()`);
            await until(`!!${pool} && ${heads}.length > 1`, 15000);
          };
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await open();
          /** @type {[string, string, string, string][]} */
          const groups = JSON.parse(
            await evaluate(
              `JSON.stringify(${heads}.map((h) => [h.parentElement.dataset.poolGroup, h.tagName, h.getAttribute('aria-expanded'), h.textContent.trim()]))`,
            ),
          );
          assert.ok(groups.length >= 3, `several day groups: ${JSON.stringify(groups)}`);
          for (const [gid, tag, , label] of groups) {
            assert.equal(tag, 'BUTTON', `${gid} folds`);
            assert.match(label, WORDS[language].steps, `${gid} says its count and hours`);
          }
          // A near group opens by default, the far ones fold to their count; each turns on a click.
          const [near] = groups.find(([, , expanded]) => expanded === 'true') ?? [];
          const [far] = groups.find(([, , expanded]) => expanded === 'false') ?? [];
          assert.ok(near && far, `an open group and a folded one: ${JSON.stringify(groups)}`);
          assert.ok((await evaluate(chips(near))) > 0, 'an open group shows its chips');
          assert.equal(await evaluate(chips(far)), 0, 'a folded group hides them');
          await evaluate(`${head(near)}.click()`);
          await until(`${head(near)}.getAttribute('aria-expanded') === 'false' && ${chips(near)} === 0`, 5000);
          // Enter on the focused head unfolds the far group (a native button: Enter and Space click it).
          await evaluate(`${head(far)}.focus()`);
          await page('Input.dispatchKeyEvent', {
            type: 'keyDown',
            text: '\r',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
          });
          await page('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: 'Enter',
            code: 'Enter',
            windowsVirtualKeyCode: 13,
          });
          await until(`${head(far)}.getAttribute('aria-expanded') === 'true' && ${chips(far)} > 0`, 5000);
          // A milestone folds to the pool steps it waits on and unfolds into their chips.
          const ms = `${pool}.querySelector('.bx-rv-milestone-fold')`;
          await until(`!!${ms}`, 5000);
          const msOpen = await evaluate(`${ms}.getAttribute('aria-expanded')`);
          await evaluate(`${ms}.click()`);
          await until(`${ms}.getAttribute('aria-expanded') !== ${JSON.stringify(msOpen)}`, 5000);
          if (msOpen === 'true') await evaluate(`${ms}.click()`);
          await until(`${pool}.querySelectorAll('[data-milestone] .bx-rv-chip').length > 0`, 5000);
          // The choice is kept on the device.
          await page('Page.reload');
          await open();
          assert.equal(await evaluate(`${head(near)}.getAttribute('aria-expanded')`), 'false', 'folded after a reload');
          assert.equal(await evaluate(`${head(far)}.getAttribute('aria-expanded')`), 'true', 'open after a reload');
          assert.equal(await evaluate(`${ms}.getAttribute('aria-expanded')`), 'true', 'the milestone stays open');
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            { violations: [], undecided: [] },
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
    },
  );
}
