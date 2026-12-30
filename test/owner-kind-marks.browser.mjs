// @ts-check
// F-178-T10 (owner 2026-12-11, "different icons for do and decide, wasnt this way with backlog md?"): an owner step
// shows 🧑‍🔧 to do or 🤔 to decide, as BACKLOG.md does (docs/backlog/steps.md), in Chrome (run `npm run build` first):
// the Summary areas table marks an end that waits on the owner with 🧑‍🔧 and 🤔, each with its name ("waits on you: 1 to
// do"; F-166-T41, deliberate: beside the date, no longer in its text), the Your turn rows and the agenda's to-dos draw the
// step's face beside its words; the face is hidden from screen readers, the words say it. Italian and English;
// axe clean. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { buildAgenda } from '../src/agenda.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      tab: 'Summary',
      turn: 'Your turn',
      waits: '🧑‍🔧 2 waits on you: 2 to do 🤔 2 waits on you: 2 to decide',
      legend: '🧑‍🔧 waits on you: to do · 🤔 waits on you: to decide',
      todo: 'to do',
      decide: 'to decide',
    },
  ],
  [
    'it',
    {
      tab: 'Riepilogo',
      turn: 'Tocca a te',
      waits: '🧑‍🔧 2 attende te: 2 da fare 🤔 2 attende te: 2 da decidere',
      legend: '🧑‍🔧 attende te: da fare · 🤔 attende te: da decidere',
      todo: 'da fare',
      decide: 'da decidere',
    },
  ],
])) {
  test(`owner steps show 🧑‍🔧 to do and 🤔 to decide (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-owner-kind-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-owner-kind-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (n, placement, extra = {}) => ({
      id: `alpha:F-001-T0${n}`,
      repo: 'alpha',
      stepId: `F-001-T0${n}`,
      parent: 'F-001',
      kind: 'step',
      title: `Invented step ${n}`,
      status: 'planned',
      state: 'available',
      areas: ['docs'],
      area: 'docs',
      placement,
      remainingHours: 2,
      dependsOn: [],
      macroArea: 'ops-security',
      source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
      ...extra,
    });
    const owner = (kind) => ({ ownerKind: kind, ownerHours: 0.25, agentHours: 0, remainingHours: 0.25 });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        ...measuredSteps(),
        node(1, 1),
        node(2, 2, { ...owner('procedure'), dependsOn: ['alpha:F-001-T01'] }),
        node(3, 3, { ...owner('decision'), dependsOn: ['alpha:F-001-T01'] }),
        node(4, 4, owner('procedure')),
        node(5, 5, owner('decision')),
      ],
      edges: [
        { from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', kind: 'dependency' },
        { from: 'alpha:F-001-T01', to: 'alpha:F-001-T03', kind: 'dependency' },
      ],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const agenda = buildAgenda({ day: '2026-12-06', nodes: graph.nodes, merged: [], jobs: [] });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      agenda: () => ({ state: 'ready', agenda, repos: graph.repos, snapshot, commands: [] }),
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({
        state: 'ready',
        problems: [],
        areas: [
          {
            rank: 1,
            ref: 'alpha:docs',
            repo: 'alpha',
            id: 'docs',
            title: 'Invented docs',
            known: true,
            done: 0,
            implemented: 0,
            open: 5,
            hoursLeft: 3,
          },
        ],
      }),
    });
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const code = async () =>
      (
        await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json()
      ).code;
    const faces = (sel) =>
      `[...document.querySelectorAll('${sel}')].map((f) => [f.textContent.trim(), f.getAttribute('aria-hidden'), f.parentElement.innerText.replace(/\\s+/g, ' ')])`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        // The Summary's areas table: the area's end waits on two owner steps, one of each kind.
        await page('Page.navigate', { url: origin + '/workshop#code=' + (await code()) });
        await until(
          `document.querySelector('[data-testid="li-tab-summary"]')?.textContent.includes('${words.tab}')`,
          30000,
        );
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        const rows = `[...document.querySelectorAll('[data-testid="li-summary-areas"] tbody tr')]`;
        await until(`${rows}.some((r) => r.innerText.includes('Invented docs'))`, 15000);
        const row = `${rows}.find((r) => r.innerText.includes('Invented docs')).innerText.replace(/\\s+/g, ' ')`;
        // The row is drawn before the step graph answers; what is wrong with it is told by the assertion.
        await until(`${row}.includes(${JSON.stringify(words.waits)})`, 15000).catch(() => undefined);
        const docs = await evaluate(row);
        assert.ok(docs.includes(words.waits), docs);
        // On a phone nothing hovers: each mark's number is drawn, and a line under the table says what the marks are.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 1,
          mobile: true,
        });
        await new Promise((done) => setTimeout(done, 300));
        const legend = `document.querySelector('[data-testid="li-summary-areas-legend"]')`;
        assert.equal(await evaluate(`${legend}?.innerText.trim()`), words.legend);
        assert.ok(
          await evaluate(`${legend}.getBoundingClientRect().right <= innerWidth && ${legend}.offsetHeight > 0`),
        );
        assert.ok(await evaluate(`${rows}[0].getBoundingClientRect().height > 20`), 'the table shows on a phone');
        assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
        if (process.env.NERV_PICTURES)
          for (const [name, left] of [
            ['start', 0],
            ['end', 5000],
          ]) {
            await evaluate(`${legend}.scrollIntoView({ block: 'end' });
              for (let e = ${rows}[0]; e; e = e.parentElement) if (e.scrollWidth > e.clientWidth + 1) e.scrollLeft = ${left};`);
            const { data } = await page('Page.captureScreenshot', { format: 'png' });
            writeFileSync(
              join(process.env.NERV_PICTURES, `areas-390-${name}-${language}.png`),
              Buffer.from(data, 'base64'),
            );
          }
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('[data-testid="li-summary-areas"]')), NO_FINDINGS, 'axe on the areas');

        // Back to the window every browser test starts with; clearing the phone's size would leave 800x600.
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });

        // Your turn: each row draws its step's face, hidden from screen readers, beside its kind in words.
        await evaluate(`document.querySelector('[data-testid="li-tab-todo"]').click()`);
        await until(`document.querySelectorAll('[data-testid="wg-list-row"]').length >= 2`, 15000);
        // Now (steps 4 and 5), then Waiting (steps 2 and 3, on step 1).
        const turn = await evaluate(faces('[data-testid="wg-list-row"] [data-testid="owner-face"]'));
        assert.deepEqual(
          turn.map(([face, hidden]) => [face, hidden]),
          [
            ['🧑‍🔧', 'true'],
            ['🤔', 'true'],
            ['🧑‍🔧', 'true'],
            ['🤔', 'true'],
          ],
        );
        assert.deepEqual(await evaluate(axeRun('nerv-live-index-card')), NO_FINDINGS, 'axe on Your turn');

        // The agenda's to-dos: the face and its words.
        await page('Page.navigate', { url: origin + '/full#code=' + (await code()) });
        await until(`!!document.querySelector('[data-testid="ag-todo"] [data-testid="owner-face"]')`, 30000);
        const todo = await evaluate(faces('[data-testid="ag-todo"] [data-testid="owner-face"]'));
        // Each to-do (as the index's waiting_on_me lists them) draws its face, hidden, beside its kind in words.
        assert.deepEqual([...new Set(todo.map(([face]) => face))].sort(), ['🤔', '🧑‍🔧'].sort());
        for (const [face, hidden, line] of todo) {
          assert.equal(hidden, 'true');
          assert.ok(line.includes(face === '🤔' ? words.decide : words.todo), line);
        }
        await evaluate(AXE_SOURCE);
        assert.deepEqual(await evaluate(axeRun('nerv-agenda-card')), NO_FINDINGS, 'axe on the agenda');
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
