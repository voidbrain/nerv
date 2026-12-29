// @ts-check
// B-325-T01 (owner screenshots 2026-12-11, an owner session opened from the river's plan column: "back? anyway not
// clickable." and "items can say more, be bigger"): at 1440 px and 390 px, the group panel in the plan column has one
// visible, named Back button that returns to the plan, the close X is named Close (no tooltip reads Back under it),
// the column never scrolls sideways, and each row shows its whole title and its hours. Italian and English; axe. In
// Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const WORDS = {
  en: { back: 'Back', close: 'Close', session: 'Owner session' },
  it: { back: 'Indietro', close: 'Chiudi', session: 'Sessione tua' },
};
// A long invented title, as real step titles are.
const LONG = 'Owner confirms the invented check on the phone and writes down what they saw';

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the plan column's group panel: a Back button, no sideways scroll, whole rows (${language})`,
    { timeout: 180000 },
    async () => {
      const w = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-pcol-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-pcol-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const id = (n) => `F-001-T${String(n).padStart(2, '0')}`;
      const node = (n, over = {}) => ({
        id: `alpha:${id(n)}`,
        repo: 'alpha',
        stepId: id(n),
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        areas: ['core'],
        area: 'core',
        remainingHours: 1,
        dependsOn: [],
        placement: n,
        source: { file: `docs/work/tasks/${id(n)}.json`, url: null },
        ...over,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          ...Array.from({ length: 6 }, (_, i) => node(i + 1)),
          { ...node(40), title: LONG, ownerKind: 'check', ownerHours: 0.25, agentHours: 0 },
          { ...node(41), title: 'Invented owner look', ownerKind: 'check', ownerHours: 0.5, agentHours: 0 },
        ],
        edges: [],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const store = new Store(databasePath(home), undefined, { home });
      store.forecastSettings().save({ queues: 2, hoursPerDay: 4 });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'p'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      // B-336-T01: no state is shared between these files: the page starts in English and takes NERV's saved language
      // from the live feed's first doctor answer, which a combined run (river, timeline, plan column) delivers late.
      // The first answer is held back here so the race is lost every run (as B-345 did for the river).
      const [serve] = server.listeners('request');
      let lateDoctor = true;
      server.removeAllListeners('request');
      server.on('request', (req, res) => {
        if (!lateDoctor || !req.url?.startsWith('/api/doctor')) return serve.call(server, req, res);
        lateDoctor = false;
        setTimeout(() => serve.call(server, req, res), 1500);
      });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const plan = `document.querySelector('[data-testid="rv-plan"]')`;
      const panel = `${plan}.querySelector('[data-testid="group-panel"]')`;
      const SIZES = [
        { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false },
        { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
      ];
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="wg-view-river"] button')`, 30000);
          // B-336-T01: the page follows NERV's saved language once the live feed's doctor answer arrives.
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`document.querySelector('[data-testid="wg-view-river"] button').click()`);
          await evaluate(AXE_SOURCE);
          for (const size of SIZES) {
            const at = `${size.width} px`;
            await page('Emulation.setDeviceMetricsOverride', size);
            if (size.width < 900) {
              await until(`!!document.querySelector('[data-testid="rv-plan-open"]')`, 10000);
              await evaluate(`document.querySelector('[data-testid="rv-plan-open"]').click()`);
            }
            await until(`!!${plan}?.querySelector('[data-testid="rv-plan-planned"] [data-testid="rv-slot"]')`, 10000);
            await evaluate(
              `[...${plan}.querySelectorAll('[data-testid="rv-plan-planned"] [data-testid="rv-slot"] button')].find((b) => b.innerText.includes(${JSON.stringify(w.session)})).click()`,
            );
            await until(`!!${panel}?.querySelector('bx-step-card')`, 5000);
            // Back: one visible text button with an arrow, in the page's words; the X says Close, never Back.
            const backs = await evaluate(
              `[...${panel}.querySelectorAll('button')].filter((b) => b.getClientRects().length && b.innerText.includes(${JSON.stringify(w.back)})).map((b) => b.innerText.trim())`,
            );
            // F-261-T02 (deliberate change): in the dock the plan stays under the slot's panel, so Back is the phone's.
            const phone = size.width < 900;
            assert.deepEqual(backs, phone ? ['← ' + w.back] : [], `${at}: Back on the phone only`);
            const x = `${panel}.querySelector('.bx-gp-head bx-icon-button button')`;
            assert.equal(await evaluate(`${x}.getAttribute('aria-label')`), w.close, `${at}: the X is Close`);
            // Hovered or focused, no tooltip in the panel reads Back.
            // B-519: show the tooltip as a person does. Since Bricks 0.39.0 (F-033-T39) focus by script shows nothing,
            // so hover the X with the mouse, then focus it and send a Shift key-up as keyboard focus does.
            const tipIsBack = `[...${panel}.querySelectorAll('[role="tooltip"]')].some((t) => !t.hidden && t.textContent.includes(${JSON.stringify(w.back)}))`;
            const tipShown = `[...${panel}.querySelectorAll('.bx-gp-head [role="tooltip"]')].some((t) => !t.hidden)`;
            const at2 = await evaluate(
              `(() => { const b = ${x}.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`,
            );
            await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at2.x, y: at2.y });
            await until(tipShown, 5000);
            assert.equal(await evaluate(tipIsBack), false, `${at}: no tooltip reads Back on hover`);
            await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
            await until(`!(${tipShown})`, 5000);
            await evaluate(`${x}.focus()`);
            await page('Input.dispatchKeyEvent', {
              type: 'rawKeyDown',
              key: 'Shift',
              code: 'ShiftLeft',
              windowsVirtualKeyCode: 16,
            });
            await page('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: 'Shift',
              code: 'ShiftLeft',
              windowsVirtualKeyCode: 16,
            });
            await until(tipShown, 5000);
            assert.equal(await evaluate(tipIsBack), false, `${at}: no tooltip reads Back on keyboard focus`);
            await evaluate(`${x}.blur()`);
            // No sideways scroll in the column or the page.
            assert.deepEqual(
              await evaluate(
                `[${plan}.scrollWidth <= ${plan}.clientWidth + 1, document.documentElement.scrollWidth <= innerWidth + 1]`,
              ),
              [true, true],
              `${at}: no sideways scroll`,
            );
            // Each row shows its whole title and its hours: nothing in it is cut.
            const cut = await evaluate(
              `[...${panel}.querySelectorAll('bx-step-card .bx-sc-title, bx-step-card .bx-sc-meta-text')].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > ${plan}.getBoundingClientRect().right + 1).map((e) => e.textContent)`,
            );
            assert.deepEqual(cut, [], `${at}: no row text is cut`);
            const rows = await evaluate(`[...${panel}.querySelectorAll('bx-step-card')].map((c) => c.innerText)`);
            assert.ok(
              rows.some((r) => r.includes(LONG) && /\b15 min\b|0\.25 h/.test(r)),
              `${at}: ${JSON.stringify(rows)}`,
            );
            // Nothing lies over a line of the plan that is in view; what does is named with its place.
            const covered = await evaluate(`(() => {
              const say = (e) => { const b = e.getBoundingClientRect(); return e.tagName.toLowerCase() + '.' + [...e.classList].join('.') + ' ' + JSON.stringify([b.x, b.y, b.width, b.height].map(Math.round)); };
              const out = new Set();
              for (const line of ${plan}.querySelectorAll('*')) {
                if (![...line.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) || !line.checkVisibility({ visibilityProperty: true })) continue;
                const b = line.getBoundingClientRect(), box = ${plan}.getBoundingClientRect();
                if (b.width < 2 || b.y < box.y || b.bottom > Math.min(box.bottom, innerHeight)) continue;
                for (let i = 1; i < 20; i++) {
                  const top = document.elementFromPoint(b.x + (b.width * i) / 20, b.y + b.height / 2);
                  if (top && !${plan}.contains(top)) out.add(say(line) + ' under ' + say(top) + ', scrolled ' + [scrollY, ${plan}.scrollTop]);
                }
              }
              return [...out];
            })()`);
            assert.deepEqual(covered, [], `${at}: a line is covered`);
            // On a phone the plan is fixed over the page, so no box around it cuts it and nothing behind it shows. axe
            // still cuts its text at each such box with a hidden overflow, and counts what lies behind: it skipped the
            // lines outside and called one on the edge overlapped. So it measures the plan alone, as it is drawn.
            if (size.width < 900)
              await evaluate(`(() => {
                const alone = document.createElement('style');
                alone.id = 'plan-alone';
                alone.textContent = ':has([data-testid="rv-plan"]) { overflow: visible !important } body :not(:has([data-testid="rv-plan"]), [data-testid="rv-plan"], [data-testid="rv-plan"] *) { visibility: hidden !important }';
                document.head.append(alone);
              })()`);
            const axe = await evaluate(axeRun('[data-testid="rv-plan"]'));
            await evaluate(`document.getElementById('plan-alone')?.remove()`);
            assert.deepEqual(axe, { violations: [], undecided: [] }, `${at}: axe ${JSON.stringify(axe)}`);
            // Back, or in the dock the panel's Close, returns to the plan.
            await evaluate(
              phone
                ? `[...${panel}.querySelectorAll('button')].find((b) => b.innerText.includes(${JSON.stringify(w.back)})).click()`
                : `${x}.click()`,
            );
            await until(`!!${plan}.querySelector('bx-calendar') && !${panel}`, 5000);
            if (size.width < 900) await evaluate(`document.querySelector('[data-testid="rv-plan-close"]').click()`);
          }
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
