// @ts-check
// B-297 (owner 2026-12-09 screenshot): in the Timeline's Week view the weekend session labels ran past the last day
// column and over each other. Each session card stays inside its day: no text spills out of it, a cut line ends in an
// ellipsis, and the whole label is in its tooltip. At 1440 px, Italian and English. In Chrome (run `npm run build`
// first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';

const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
// B-347: the forecast plans from the page's clock, a 19:00 session a day from the next one, and the week view shows
// the current week; on a Saturday evening only Sunday's session was left. The page's clock starts on a fixed Monday
// morning (in any time zone) and keeps ticking from there.
const MONDAY_MORNING = Date.parse('2026-12-07T08:00:00Z');
const PIN_CLOCK = `(() => {
  const RealDate = Date;
  const shift = ${MONDAY_MORNING} - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + shift); else super(...a); }
    static now() { return RealDate.now() + shift; }
  };
})();`;

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`session cards stay inside their day in the Timeline's week (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-session-chips-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-session-chips-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const id = (n) => `F-001-T${String(n).padStart(2, '0')}`;
    // Fourteen owner checks with long titles: a session a day for the whole week, each session holding several step cards (F-170-T16).
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: Array.from({ length: 14 }, (_, i) => ({
        id: `alpha:${id(i + 1)}`,
        repo: 'alpha',
        stepId: id(i + 1),
        parent: 'F-001',
        kind: 'step',
        title: `Invented owner check number ${i + 1} with a rather long title that cannot fit in one day column`,
        status: 'planned',
        state: 'available',
        ownerKind: 'check',
        ownerHours: 0.25,
        agentHours: 0,
        areas: ['core'],
        area: 'core',
        dependsOn: [],
        placement: i + 1,
        source: { file: `docs/work/tasks/${id(i + 1)}.json`, url: null },
      })),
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
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.addScriptToEvaluateOnNewDocument', { source: PIN_CLOCK });
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${q('[data-testid="wg-view-timeline"] button')}`, 30000);
        await evaluate(`${q('[data-testid="wg-view-timeline"] button')}.click()`);
        await until(`!!${q('nerv-timeline [data-cal-view="week"]')}`, 10000);
        await evaluate(`${q('nerv-timeline [data-cal-view="week"]')}.click()`);
        await until(`document.querySelectorAll('nerv-timeline bx-step-card[data-cal-session]').length >= 2`, 10000);
        await new Promise((done) => setTimeout(done, 200));
        // Every session card: its box inside its day cell, and any text wider than its box clipped with an ellipsis.
        const spills =
          await evaluate(`[...document.querySelectorAll('nerv-timeline bx-step-card[data-cal-session], nerv-timeline bx-step-card[data-cal-item]')].flatMap((card) => {
          // F-170-T30: a session with a time is drawn in the week's hour grid, in its day's column ([data-cal-at]).
          const cell = card.closest('[data-cal-day], [data-cal-at]').getBoundingClientRect();
          const name = card.dataset.calSession ?? card.dataset.calItem;
          const out = [];
          const box = card.getBoundingClientRect();
          if (box.right > cell.right + 0.5 || box.left < cell.left - 0.5) out.push(name + ': card outside its day');
          for (const el of [card, ...card.querySelectorAll('*')]) {
            if (el.scrollWidth <= el.clientWidth + 1 || !el.textContent.trim()) continue;
            const s = getComputedStyle(el);
            const clipped = s.overflowX === 'hidden' || s.overflowX === 'clip';
            if (!clipped) out.push(name + ': text spills from ' + el.tagName.toLowerCase() + '.' + el.className);
            else if (el.children.length === 0 && s.textOverflow !== 'ellipsis') out.push(name + ': cut without an ellipsis');
          }
          // The whole label is in the card's tooltip. F-170-T16: the label is the session's kind and length; its steps are cards of their own.
          if (card.dataset.calSession && !card.querySelector('[title*=" min"]') && !(card.getAttribute('title') ?? '').includes(' min')) out.push(card.dataset.calSession + ': no tooltip with the whole label');
          return out;
        })`);
        assert.deepEqual(spills, [], 'every session card stays inside its day');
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
