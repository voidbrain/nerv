// @ts-check
// F-166-T28: the Summary's areas table, in Chrome (run `npm run build` first): the solution areas in the Workshop
// order with steps done of all, hours left and the forecast end from the Timeline's forecast; an area whose end waits
// on the owner's session says so; the queues and hours a day it assumes are stated and changeable in place (saved as
// the Timeline's); a row opens its area in the Workshop. Italian and English; axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      tab: 'Summary',
      owner: 'waits on your session',
      verify: '1 to verify',
      start: 'Forecast start',
      end: 'Forecast end',
      day: /^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}$/,
      ui: 'UI & Bricks',
      ops: 'Ops, Security & Maintenance',
      open: 'Open',
      perDay: 'a day',
    },
  ],
  [
    'it',
    {
      tab: 'Riepilogo',
      owner: 'attende una tua sessione',
      verify: '1 da verificare',
      start: 'Inizio previsto',
      end: 'Fine prevista',
      day: /^[a-z]{3} \d{1,2} [a-z]{3}$/,
      ui: 'UI & Bricks',
      ops: 'Ops, Sicurezza & Manutenzione',
      open: 'Apri',
      perDay: 'al giorno',
    },
  ],
])) {
  test(
    `the Summary lists the areas with their progress and forecast end (${language})`,
    { timeout: 180000 },
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nerv-sm-areas-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-sm-areas-home-'));
      cpSync(resolve('dist/web/browser'), root, { recursive: true });
      const node = (n, area, placement, extra = {}) => ({
        id: `alpha:F-001-T0${n}`,
        repo: 'alpha',
        stepId: `F-001-T0${n}`,
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${n}`,
        status: 'planned',
        state: 'available',
        areas: [area],
        area,
        placement,
        remainingHours: 2,
        dependsOn: [],
        // F-198-T04: each area's macro-area, from the index (coordinator:F-038-T01).
        macroArea: area === 'core' ? 'ui-bricks' : 'ops-security',
        source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
        ...extra,
      });
      const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
        version: 1,
        nodes: [
          ...measuredSteps(),
          node(1, 'core', 1),
          node(2, 'docs', 2),
          node(3, 'docs', 3, {
            ownerKind: 'check',
            ownerHours: 0.25,
            agentHours: 0,
            remainingHours: 0.25,
            dependsOn: ['alpha:F-001-T02'],
          }),
          // F-166-T33: a finished area, shown only with Show done.
          node(4, 'web', 4, { status: 'done', state: 'done', remainingHours: 0, macroArea: 'ui-bricks' }),
        ],
        edges: [{ from: 'alpha:F-001-T02', to: 'alpha:F-001-T03', kind: 'dependency' }],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      const area = (rank, id, done, open, hoursLeft, implemented = 0) => ({
        rank,
        ref: `alpha:${id}`,
        repo: 'alpha',
        id,
        title: `Invented ${id}`,
        known: true,
        done,
        implemented,
        open,
        hoursLeft,
      });
      const store = new Store(':memory:', undefined, { home });
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
        liveIndexAreas: () => ({
          state: 'ready',
          problems: [],
          areas: [area(1, 'core', 1, 1, 2), area(2, 'docs', 2, 2, 2.25, 1), area(3, 'web', 2, 0, 0)],
        }),
      });
      const token = 'a'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
      const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
      const rows = `[...document.querySelectorAll('[data-testid="li-summary-areas"] tbody tr')]`;
      // F-166-T31 (owner 2026-12-11, "a lot of text not needed"): the bar says the result; the basis sentence is the
      // name and tooltip of an info button beside it.
      const basis = `document.querySelector('[data-testid="sm-basis"] button').getAttribute('aria-label')`;
      const total = `document.querySelector('[data-testid="sm-total"]').innerText.trim()`;
      const bar = `document.querySelector('.sm-area-bar').innerText`;
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!document.querySelector('[data-testid="li-tab-summary"]')`, 30000);
          await until(
            `document.querySelector('[data-testid="li-tab-summary"]').textContent.includes('${words.tab}')`,
            10000,
          );
          await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
          // F-198-T04 (owner 2026-12-09, deliberate): each macro-area's subtotal row, then its areas.
          await until(`${rows}.length === 4`, 15000);

          // In the Workshop order, done of all, % and hours left; docs ends on the owner's session.
          const texts = await evaluate(`${rows}.map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
          assert.ok(texts[0].startsWith(words.ui), texts[0]);
          assert.match(texts[0], /1 \/ 2.*50%.*2 h/);
          // B-340-T01 (deliberate): each area row starts with its place in the order.
          assert.match(texts[1], new RegExp(`^1 ${words.ui}.*Alpha.*Invented core.*1 \\/ 2.*50%.*2 h`));
          assert.ok(!texts[1].includes(words.owner), texts[1]);
          // F-166-T34: an implemented step counts in the total and as finished, and is said to wait for verification.
          assert.ok(texts[2].startsWith(words.ops), texts[2]);
          assert.match(texts[3], /Alpha.*Invented docs.*3 \/ 5.*60%.*2\.3 h/);
          assert.ok(texts[3].includes(words.verify), texts[3]);
          assert.ok(!texts[1].includes(words.verify), texts[1]);
          assert.ok(texts[3].includes(words.owner), texts[3]);

          // F-166-T39 (owner 2026-12-10, "forecast start?", "the more you go, the less precise"): a Forecast start
          // column before the end; a start this week reads as its day ("Sun 13 Dec"), coarser further away.
          const heads = await evaluate(
            `[...document.querySelectorAll('[data-testid="li-summary-areas"] thead th')].map((h) => h.textContent.trim())`,
          );
          const startAt = heads.findIndex((h) => h.startsWith(words.start));
          assert.ok(startAt > 0 && heads[startAt + 1].startsWith(words.end), heads.join(' | '));
          // What the cell itself says, without its line for screen readers and its marks.
          const own = `(e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join('').trim()`;
          const startCell = await evaluate(
            `(${own})([...${rows}.find((r) => r.innerText.includes('Invented core')).querySelectorAll('td, th')][${startAt}].querySelector('.bx-data-table-text-cell'))`,
          );
          assert.match(startCell, words.day);

          // F-166-T41 (owner 2026-12-10, on "waits on your session" in the date columns): the dates alone are the
          // cell's text; the whole date is its title and its line for screen readers, and that the end waits on the
          // owner is a mark of its own, with its name.
          const ends = (name) =>
            evaluate(`(() => {
              const cell = [...${rows}.find((r) => r.innerText.includes('${name}')).querySelectorAll('td, th')][${startAt + 1}];
              const text = cell.querySelector('.bx-data-table-text-cell');
              return {
                title: text?.title,
                read: cell.textContent.replace(/\\s+/g, ' ').trim(),
                marks: [...cell.querySelectorAll('.bx-data-table-text-mark')].map((m) => m.title),
                date: text && (${own})(text),
              };
            })()`);
          const docs = await ends('Invented docs');
          assert.deepEqual(docs.marks, [words.owner]);
          assert.ok(docs.date && !docs.date.includes(words.owner), docs.date);
          assert.match(docs.title, /20\d\d/, 'the whole date, with its year');
          assert.ok(docs.read.includes(docs.title) && docs.read.includes(words.owner), docs.read);
          assert.deepEqual((await ends('Invented core')).marks, []);

          // The queues and hours a day it assumes, changed in place and saved as the Timeline's.
          assert.ok((await evaluate(basis)).includes(': 1 × 4 h = 4 h'), await evaluate(basis));
          assert.equal(await evaluate(total), `4 h ${words.perDay}`);
          assert.equal(await evaluate(`document.querySelector('[data-testid="sm-basis"]').tagName`), 'BX-ICON-BUTTON');
          assert.ok(!(await evaluate(bar)).includes('×'), `no basis sentence on the bar: ${await evaluate(bar)}`);
          await evaluate(
            `(() => { const s = document.querySelector('[data-testid="sm-queues"]'); s.value = '2'; s.dispatchEvent(new Event('change')); })()`,
          );
          await until(`${basis}.includes(': 2 × 4 h = 8 h')`, 5000);
          assert.equal(await evaluate(total), `8 h ${words.perDay}`);
          for (let i = 0; i < 50 && store.forecastSettings().get().queues !== 2; i++)
            await new Promise((d) => setTimeout(d, 100));
          assert.equal(store.forecastSettings().get().queues, 2);

          // F-166-T30 (owner 2026-12-10: "dont link the title, use button / link at end", "add a square with color /
          // area theme"): the area's name is plain text after a square in the area's own colour (B-213's token), and
          // an Open button ends the row.
          const area = (name) => `${rows}.find((r) => r.innerText.includes('${name}'))`;
          for (const name of ['Invented core', 'Invented docs']) {
            const cell = `[...${area(name)}.querySelectorAll('td, th')].find((c) => c.innerText.includes('${name}'))`;
            assert.equal(await evaluate(`!!${cell}.querySelector('button')`), false, `${name} is plain text`);
            assert.match(
              await evaluate(`${cell}.querySelector('.bx-data-table-area-square').style.background`),
              /var\(--/,
            );
            const last = `[...${area(name)}.querySelectorAll('td, th')].at(-1)`;
            assert.equal(await evaluate(`${last}.querySelector('button')?.textContent.trim()`), words.open);
            // F-166-T40: the accessible name says which area the button opens.
            assert.equal(
              await evaluate(`${last}.querySelector('button')?.getAttribute('aria-label')`),
              `${words.open} ${name}`,
            );
          }
          const colour = (name) =>
            `getComputedStyle(${area(name)}.querySelector('.bx-data-table-area-square')).backgroundColor`;
          assert.notEqual(await evaluate(colour('Invented core')), await evaluate(colour('Invented docs')));

          await evaluate(AXE_SOURCE);
          for (const theme of ['simple', 'eva'])
            for (const mode of ['dark', 'light']) {
              await evaluate(
                `(() => { const s = document.querySelectorAll('nerv-dashboard select'); s[1].value = '${theme}'; s[1].dispatchEvent(new Event('change')); s[2].value = '${mode}'; s[2].dispatchEvent(new Event('change')); })()`,
              );
              await new Promise((done) => setTimeout(done, 150));
              assert.deepEqual(
                await evaluate(axeRun('[data-testid="li-summary-areas"]')),
                { violations: [], undecided: [] },
                `axe ${theme} · ${mode}`,
              );
            }

          // F-166-T33: Show done is the Workshop's one saved setting (off by default): it shows the finished area here.
          const shown = `fetch('/api/live-index/views', { headers: { authorization: 'Bearer ${token}' } }).then((r) => r.json()).then((v) => v.showDone)`;
          const showDone = `document.querySelector('[data-testid="sm-show-done"] [role="switch"]')`;
          assert.equal(await evaluate(`${showDone}.getAttribute('aria-checked')`), 'false');
          await evaluate(`${showDone}.click()`);
          await until(`${rows}.length === 5`, 5000);
          assert.match(
            await evaluate(`${rows}.map((r) => r.innerText.replace(/\\s+/g, ' ')).join('|')`),
            /Invented web.*2 \/ 2.*100%/,
          );
          await until(shown, 5000);
          // F-198-T05: % sorts by its number (100% before 50% going down, as text it came last).
          const percent = `[...document.querySelectorAll('[data-testid="li-summary-areas"] thead th')].find((h) => h.textContent.trim() === '%').querySelector('button.bx-data-table-sort')`;
          await evaluate(`${percent}.click()`);
          await evaluate(`${percent}.click()`);
          await until(
            `${rows}.map((r) => r.innerText).join('|').indexOf('Invented web') < ${rows}.map((r) => r.innerText).join('|').indexOf('Invented core')`,
            5000,
          );
          // F-198-T09 (owner 2026-12-28, deliberate): one list over the macro-areas, without their subtotal rows.
          const sorted = await evaluate(`${rows}.map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
          assert.equal(sorted.length, 3, sorted.join(' | '));
          assert.match(sorted[0], new RegExp(`${words.ui}.*Invented web.*100%`));
          assert.match(sorted[1], new RegExp(`${words.ops}.*Invented docs.*60%`));
          assert.match(sorted[2], new RegExp(`${words.ui}.*Invented core.*50%`));
          await evaluate(`${showDone}.click()`);
          await until(`${rows}.length === 2`, 5000);
          await until(`${shown}.then((v) => v === false)`, 5000);

          // A row's Open button opens its area in the Workshop.
          await evaluate(
            `[...${rows}.find((r) => r.innerText.includes('Invented docs')).querySelectorAll('td, th')].at(-1).querySelector('button').click()`,
          );
          await until(
            `document.querySelector('[data-area="alpha:docs"] button')?.getAttribute('aria-pressed') === 'true'`,
            10000,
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

// F-198-T09 (owner 2026-12-28, on a picture of the table sorted by Forecast end that read February, mid Jan, late Jan,
// February): the areas stand in one list, truly in that order, the ones without an end last both ways.
for (const [language, head, macro] of /** @type {const} */ ([
  ['en', 'Forecast end', 'Macro-area'],
  ['it', 'Fine prevista', 'Macro-area'],
])) {
  test(`the areas sorted by ${head} are one list over the macro-areas`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-sm-order-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-sm-order-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    // The macro-areas take turns; one area after the other, from this week to far away.
    const plan = [
      ['one', 'ui-bricks', 4],
      ['two', 'ops-security', 60],
      ['three', 'ui-bricks', 90],
      ['four', 'ops-security', 200],
      ['five', 'ui-bricks', 400],
    ];
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        ...measuredSteps(),
        ...plan.map(([area, macroArea, remainingHours], i) => ({
          id: `alpha:F-001-T0${i + 1}`,
          repo: 'alpha',
          stepId: `F-001-T0${i + 1}`,
          parent: 'F-001',
          kind: 'step',
          title: `Invented step ${i + 1}`,
          status: 'planned',
          state: i ? 'blocked' : 'available',
          areas: [area],
          area,
          placement: i + 1,
          remainingHours,
          dependsOn: i ? [`alpha:F-001-T0${i}`] : [],
          macroArea,
          source: { file: `docs/work/tasks/F-001-T0${i + 1}.json`, url: null },
        })),
      ],
      edges: plan
        .slice(1)
        .map((_, i) => ({ from: `alpha:F-001-T0${i + 1}`, to: `alpha:F-001-T0${i + 2}`, kind: 'dependency' })),
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        // `lost` has open work that no step of the graph holds: nobody can tell its end.
        areas: ['three', 'lost', 'four', 'one', 'five', 'two'].map((id, i) => ({
          rank: i + 1,
          ref: `alpha:${id}`,
          repo: 'alpha',
          id,
          title: `Invented ${id}`,
          known: true,
          done: 0,
          implemented: 0,
          open: 1,
          hoursLeft: plan.find(([a]) => a === id)?.[2] ?? 1,
        })),
      }),
    });
    const token = 'a'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const table = `document.querySelector('[data-testid="li-summary-areas"]')`;
    const names = `[...${table}.querySelectorAll('tbody tr')].map((r) => /Invented (\\w+)/.exec(r.innerText)?.[1] ?? '·').join(' ')`;
    const sort = (/** @type {string} */ name) =>
      `[...${table}.querySelectorAll('thead th')].find((h) => h.textContent.trim().startsWith('${name}')).querySelector('button.bx-data-table-sort').click()`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-summary"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        await until(`${table}?.querySelectorAll('tbody tr').length > 5`, 15000);
        const grouped = await evaluate(names);
        assert.equal(grouped.split('·').length - 1, 3, `a subtotal for each macro-area: ${grouped}`);
        await evaluate(sort(head));
        await until(`${names} === 'one two three four five lost'`, 5000);
        const picture = async (/** @type {string} */ name) => {
          if (!process.env.NERV_PICTURES) return;
          const { data } = await page('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(process.env.NERV_PICTURES, `areas-${name}-${language}.png`), Buffer.from(data, 'base64'));
        };
        await evaluate(`${table}.scrollIntoView({ block: 'center' })`);
        await picture('end');
        await evaluate(sort(head));
        await until(`${names} === 'five four three two one lost'`, 5000);
        await evaluate(sort(macro));
        await until(`${names}.split('·').length === 4`, 5000);
        await picture('macro');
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
