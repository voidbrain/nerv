// @ts-check
// F-181-T15 (river v2, second pass point 5): the plan column's Unplanned zone lists the owner's steps with no kept
// session, each on one line; a step goes to a day by drag and drop onto the calendar, or by Assign to… (right-click on
// a pool chip, Shift+F10 on an Unplanned card): a bx-menu of the next sessions and "A day…". Either way the session is
// kept in the shared forecast settings (F-170-T10), so the calendar, Planned and the river show the same. An agent
// step goes to a night (F-170-T15), and the column says so when no night queue is set. Italian and English; axe clean. In Chrome (run `npm run build`
// first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

import { riverMock } from './fixtures/river-mock.mjs';

// B-347: one fixed clock (a Monday morning) for this process, the server in it and the page.
const CLOCK = pinClock();

const WORDS = {
  en: { unplanned: 'Unplanned', aDay: 'A day…', ownerOnly: /^Only your steps/, placed: /placed on/ },
  it: { unplanned: 'Da pianificare', aDay: 'Un giorno…', ownerOnly: /^Solo i tuoi passi/, placed: /messo il/ },
};

const step = (stepId, over) => ({
  id: `alpha:${stepId}`,
  repo: 'alpha',
  stepId,
  parent: 'F-001',
  kind: 'step',
  status: 'planned',
  state: 'available',
  areas: ['core'],
  area: 'core',
  agentHours: 1,
  remainingHours: 1,
  dependsOn: [],
  source: { file: `docs/work/tasks/${stepId}.json`, url: null },
  ...over,
});
const owner = (stepId, placement, title) =>
  step(stepId, { title, placement, ownerKind: 'check', ownerHours: 0.25, agentHours: 0, remainingHours: 0.25 });

/** A local YYYY-MM-DD `days` from today. */
const dayFrom = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the plan column's Unplanned zone, drag to a day and Assign to… (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-assign-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-assign-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          step('F-001-T01', { title: 'Invented agent step', placement: 1 }),
          owner('F-001-T02', 2, 'Invented owner check with a title long enough to need an ellipsis in the column'),
          owner('F-001-T03', 3, 'Invented second owner check'),
          step('F-001-T04', {
            title: 'Invented later agent step',
            placement: 4,
            state: 'locked',
            agentReady: false,
            dependsOn: ['alpha:F-001-T02'],
          }),
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 's'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const saved = async () =>
        (
          await (
            await fetch(origin + '/api/live-index/forecast-settings', { headers: { authorization: 'Bearer ' + token } })
          ).json()
        ).confirmed ?? {};
      const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
      const plan = q('[data-testid="rv-plan"]');
      const unplanned = `[...${plan}.querySelectorAll('[data-testid="rv-unplanned"]')]`;
      const menuItems = `[...document.querySelectorAll('[data-testid="rv-assign-menu"] [role="menuitem"]')]`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${q('[data-testid="li-tab-graph"]')}`, 30000);
          // The page is English until NERV's language arrives.
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`${q('[data-testid="li-tab-graph"]')}.click()`);
          await until(`!!${q('[data-testid="wg-view-river"] button')}`, 10000);
          await evaluate(`${q('[data-testid="wg-view-river"] button')}.click()`);
          await until(`!!${plan}?.querySelector('bx-calendar')`, 10000);
          await until(`document.documentElement.lang === '${language}'`, 10000);

          // The Unplanned zone: the two owner steps, by name, each on one line with its whole text as the title.
          assert.equal(
            await evaluate(`${plan}.querySelector('[data-panel="unplanned"] .bx-dock-heading').textContent.trim()`),
            w.unplanned,
          );
          await until(`${unplanned}.length === 2`, 10000);
          const cards = await evaluate(
            `${unplanned}.map((c) => [c.querySelector('.bx-sc-id').textContent.trim().split(' ')[0], c.querySelector('button').title, c.getAttribute('draggable') ?? c.querySelector('[draggable]')?.getAttribute('draggable'), [...c.querySelectorAll('button > span')].every((s) => s.getClientRects().length <= 1 && s.getBoundingClientRect().height < 2 * parseFloat(getComputedStyle(s).fontSize) + 4)])`,
          );
          assert.deepEqual(
            cards.map(([id]) => id),
            ['Alpha:F-001-T02', 'Alpha:F-001-T03'],
          );
          assert.match(cards[0][1], /^Alpha:F-001-T02 Invented owner check with a title long enough/);
          assert.equal(cards[0][2], 'true', 'an Unplanned card drags');
          assert.ok(
            cards.every((c) => c[3]),
            `no text breaks across lines: ${JSON.stringify(cards)}`,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('[data-testid="rv-plan"]')), { violations: [], undecided: [] });

          // Drag and drop: the first card onto a later day the calendar shows (today when the week ends today).
          const target = await evaluate(`(() => {
            const days = [...${plan}.querySelectorAll('bx-calendar [data-cal-day]')].map((c) => c.dataset.calDay);
            const day = days.find((d) => d > '${dayFrom(0)}') ?? '${dayFrom(0)}';
            const card = ${unplanned}[0];
            const data = new DataTransfer();
            card.querySelector('button').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: data }));
            const cell = ${plan}.querySelector('bx-calendar [data-cal-day="' + day + '"]');
            cell.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
            cell.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
            return day;
          })()`);
          await until(`${unplanned}.length === 1`, 10000);
          // B-347: the page shows the card placed before its save reaches the server; wait for the save.
          for (let i = 0; i < 50 && (await saved())['alpha:F-001-T02'] !== target; i++)
            await new Promise((done) => setTimeout(done, 100));
          assert.equal((await saved())['alpha:F-001-T02'], target, 'kept in the shared forecast settings');
          assert.match(await evaluate(`${q('[data-testid="rv-assign-note"]')}.textContent.trim()`), w.placed);

          // Assign to… from the keyboard: Shift+F10 on the other card, then the first session offered.
          await evaluate(
            `${unplanned}[0].querySelector('button').dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))`,
          );
          await until(`${menuItems}.length >= 2`, 5000);
          const labels = await evaluate(`${menuItems}.map((b) => b.textContent.trim())`);
          assert.equal(labels.at(-1), w.aDay, `the last item picks a day: ${JSON.stringify(labels)}`);
          await evaluate(`${menuItems}[0].click()`);
          await until(`${unplanned}.length === 0`, 10000);
          // B-347: the same wait for the second card's save.
          for (let i = 0; i < 50 && !(await saved())['alpha:F-001-T03']; i++)
            await new Promise((done) => setTimeout(done, 100));
          assert.ok((await saved())['alpha:F-001-T03'], 'the second owner step is kept too');
          assert.ok(
            await evaluate(
              `[...${plan}.querySelectorAll('[data-testid="rv-plan-planned"] [data-testid="rv-slot"]')].some((c) => /${language === 'it' ? 'confermata' : 'kept'}/.test(c.textContent))`,
            ),
            'Planned shows a kept session',
          );

          // A right-click on an agent step's pool chip: it cannot be placed yet, and the column says so.
          // F-181-T33: the pool opens as the mock's flow; this case reads its grouped list, a click away.
          await until(
            `document.querySelectorAll('[data-testid="wg-river"] bx-river .bx-rv-views button').length === 2`,
            10000,
          );
          await evaluate(
            `document.querySelectorAll('[data-testid="wg-river"] bx-river .bx-rv-views button')[1].click()`,
          );
          const chip = `${q('[data-testid="wg-river"] bx-river .bx-rv-pool')}.querySelector('[data-pool-step="Alpha:F-001-T04"]')`;
          await until(`!!${chip}`, 10000);
          await evaluate(
            `${chip}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }))`,
          );
          await until(`/${w.ownerOnly.source}/.test(${q('[data-testid="rv-assign-note"]')}.textContent.trim())`, 5000);
          assert.equal(await evaluate(`${menuItems}.length`), 0, 'no menu for an agent step');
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

// A night-run step in no night is listed with the owner's, and goes to a night queue's draft (F-170-T15): Assign to…
// names the first night with room, and a drop on that night does the same. The batch still waits for the owner's Confirm.
const NIGHT = {
  en: {
    meta: /Night run · 1 h/,
    item: /^Night run Q-08 \w+ \d+ \w+ 23:00$/,
    note: /F-001-T70[^]*Q-08[^]*confirm/,
    only: /^Only your steps/,
  },
  it: {
    meta: /Notte · 1 h/,
    item: /^Notte Q-08 \w+ \d+ \w+ 23:00$/,
    note: /F-001-T70[^]*Q-08[^]*conferm/,
    only: /^Solo i tuoi passi/,
  },
};
for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`a night-run step goes from Unplanned to a night (${language})`, { timeout: 180000 }, async () => {
    const w = NIGHT[language];
    /** @type {import('../src/store.ts').Store | undefined} */
    let store;
    const fixture = await riverMock({ language, clock: CLOCK, nightRun: [70, 71], setup: (s) => (store = s) });
    const drafts = () =>
      store
        ?.queues()
        .nightPlans()
        .find((n) => n.queue === 8)?.drafts ?? [];
    const plan = `document.querySelector('[data-testid="rv-plan"]')`;
    const card = (/** @type {number} */ n) =>
      `[...${plan}.querySelectorAll('[data-testid="rv-unplanned"]')].find((c) => c.textContent.includes('F-001-T${n}'))`;
    const items = `[...document.querySelectorAll('[data-testid="rv-assign-menu"] [role="menuitem"]')]`;
    const note = `(document.querySelector('[data-testid="rv-assign-note"]')?.textContent.trim() ?? '')`;
    try {
      await browser(async (b) => {
        const { evaluate, until, errors } = b;
        await fixture.open(b);
        await until(`!!${plan} && !!${card(70)} && !!${card(71)}`, 15000);
        assert.match(await evaluate(`${card(70)}.textContent.replace(/\\s+/g, ' ')`), w.meta);
        // The panel scrolls (F-261-T01): the hint under its steps is read whole, not cut at the panel's edge.
        await evaluate(`${plan}.querySelector('[data-panel="unplanned"] .bx-dock-body').scrollTop = 1e4`);
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="rv-plan"]')), { violations: [], undecided: [] });
        await evaluate(
          `${card(70)}.querySelector('button').dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))`,
        );
        await until(`${items}.length > 0`, 5000);
        const labels = await evaluate(`${items}.map((x) => x.textContent.trim())`);
        assert.equal(labels.length, 1, `a night per night queue, no session: ${JSON.stringify(labels)}`);
        assert.match(labels[0], w.item);
        assert.equal(drafts().length, 2, 'nothing drafted by opening the menu');
        await evaluate(`${items}[0].click()`);
        await until(`!${card(70)}`, 10000);
        assert.deepEqual(drafts().slice(2), ['alpha:F-001-T70']);
        await until(`${w.note}.test(${note})`, 5000);
        const planned = `[...${plan}.querySelectorAll('[data-testid="rv-plan-planned"] [data-testid="rv-slot"]')]`;
        const night = `${planned}.find((s) => s.textContent.includes('F-001-T70'))`;
        await until(`!!${night}`, 5000);
        // A drop on an owner session places nothing; on a night it drafts the step.
        const drop = (/** @type {string} */ slot) => `(() => {
          const data = new DataTransfer();
          ${card(71)}.querySelector('button').dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: data }));
          for (const type of ['dragover', 'drop'])
            ${slot}.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
        })()`;
        const session = `${planned}.find((s) => /${language === 'it' ? 'Sessione' : 'Session'}/i.test(s.textContent))`;
        await until(`!!${session}`, 5000);
        await evaluate(drop(session));
        await until(`${w.only}.test(${note})`, 5000);
        assert.equal(drafts().length, 3);
        await evaluate(drop(night));
        await until(`!${card(71)}`, 10000);
        assert.deepEqual(drafts().slice(3), ['alpha:F-001-T71']);
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      fixture.close();
    }
  });
}
