// @ts-check
// F-170-T02: the Timeline view of the Workshop: every open step as a bar (bx-gantt) grouped by area with its queue and
// landing range; a what-if on the queue count shows the new last landing beside the current one and Save keeps it.
// Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { measuredSteps } from './fixtures/measured-steps.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';
import { pinClock } from './fixtures/clock.mjs';

// B-372: one fixed clock (a Monday morning) for this process, the server in it and the page. On the real clock, on a
// Monday from 00:00 to 05:00 the night queue's work went to the night begun on Sunday, outside the week view.
const CLOCK = pinClock();

const UNSCHEDULED = {
  en: {
    heads: ['Project', 'Step', 'Title', 'Hours', 'Proposed', 'Session'],
    phone: ['Title', 'Step', 'Proposed'],
    keep: 'Keep',
  },
  it: {
    heads: ['Progetto', 'Passo', 'Titolo', 'Ore', 'Proposto', 'Sessione'],
    phone: ['Titolo', 'Passo', 'Proposto'],
    keep: 'Tieni',
  },
};

// F-185-T21 (deliberate change): the queues follow the setting now, so the line counts them and says no plan.
const PLANNED = { en: ['1 queue', '2 queues'], it: ['1 coda', '2 code'] };

const BUDGET = {
  en: 'Q-01 batch: up to 6 agent hours, the default until a batch report records its hours done',
  it: 'Lotto di Q-01: fino a 6 ore agente, il valore predefinito finché un resoconto non registra le ore fatte',
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the Timeline forecasts every open step with a what-if (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-timeline-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-timeline-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const node = (n, area, hours, dependsOn = []) => ({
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
      remainingHours: hours,
      dependsOn,
      source: { file: `docs/work/tasks/F-001-T0${n}.json`, url: null },
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        ...measuredSteps(),
        node(1, 'core', 1),
        node(2, 'core', 2, ['alpha:F-001-T01']),
        node(3, 'docs', 3),
        // F-170-T14: more steps than the Workshop's 10-step window.
        ...[5, 6, 7, 8, 9, 10, 11, 12].map((n) => node(n, 'core', 0.5)),
        {
          ...node(4, 'docs', 0.25),
          title: 'Invented owner check',
          ownerKind: 'check',
          ownerHours: 0.25,
          agentHours: 0,
        },
      ],
      edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T02', kind: 'dependency' }],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
    });
    // F-185-T17: queue 1 holds a batch, so the info states its budget (the default: no report recorded hours yet).
    store.queues().freeze(1, ['beta:F-009-T01'], new Date());
    const token = 'k'.repeat(32);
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
    const button = (id) => `document.querySelector('[data-testid="${id}"] button')`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
        const login = await (
          await fetch(origin + '/api/session/codes', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + token },
          })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!${button('wg-view-graph')} && !!document.querySelector('[data-testid="wg-stage"]')`, 30000);
        // B-336-T01: the page follows NERV's saved language once the live feed's doctor answer arrives.
        await until(`document.documentElement.lang === '${language}'`, 10000);

        // F-170-T09 (owner 3a): the side column folds while the Timeline shows; one click brings it back, and the saved
        // choice is untouched when another view shows.
        const side = `document.querySelector('[data-testid="wg-side-toggle"] button')`;
        assert.equal(await evaluate(`${side}.getAttribute('aria-expanded')`), 'true');
        await evaluate(`${button('wg-view-timeline')}.click()`);
        await until(`document.querySelectorAll('[data-testid="wg-timeline"] bx-gantt').length === 1`, 10000);
        await until(
          `${side}.getAttribute('aria-expanded') === 'false' && !document.querySelector('nerv-areas-panel')`,
          5000,
        );
        await evaluate(`${side}.click()`);
        await until(
          `${side}.getAttribute('aria-expanded') === 'true' && !!document.querySelector('nerv-areas-panel')`,
          5000,
        );
        await evaluate(`${button('wg-view-graph')}.click()`);
        await until(`${side}.getAttribute('aria-expanded') === 'true'`, 5000);
        await evaluate(`${button('wg-view-timeline')}.click()`);
        await until(`${side}.getAttribute('aria-expanded') === 'false'`, 5000);
        assert.equal(
          await evaluate(`localStorage.getItem('nerv.workshop.sideHidden')`),
          null,
          'the saved choice stays',
        );
        const text = `document.querySelector('[data-testid="wg-timeline"]').innerText`;
        // F-170-T11 (deliberate change of this check): areas start folded and a bar shows the step ID on the left and
        // the title on the bar; the queue moved to the bar's details and the Batches rows.
        await until(`!!document.querySelector('nerv-timeline [data-gantt-group="core"]')`, 10000);
        assert.match(await evaluate(text), /core[\s\S]*docs/);
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="tl-rows"] select'); s.value = 'step'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(`${text}.includes('F-001-T03')`, 5000);
        const all = await evaluate(text);
        for (const n of [1, 2, 3]) {
          assert.match(all, new RegExp(`F-001-T0${n}`), `step ${n}`);
          // The title is the bar's own text (a placeholder when it does not fit) and the ID's tooltip.
          assert.equal(
            await evaluate(
              `[...document.querySelectorAll('nerv-timeline .bx-gantt-item-short')].find((e) => e.textContent.trim() === 'F-001-T0${n}')?.title`,
            ),
            `Invented step ${n}`,
          );
        }
        // F-170-T14: every step the filters leave, without Expand all (it pages the list views, not the Timeline).
        assert.match(all, /F-001-T012/, 'the Timeline is not cut to the 10-step window');
        // B-327 (owner 2026-12-11: "3 scrollbars?" and "keep the buttons at the top of the table"; this replaces the
        // forecast's own scroll box): one vertical scroll at 1440 and 390 px, the Gantt scrolling only sideways; the
        // Forecast title once; every control of the forecast in the Gantt's bar above the chart, none below it.
        const layout = `(() => {
          const tl = document.querySelector('nerv-timeline');
          const scrollsDown = (e) => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1;
          const inside = [tl, ...tl.querySelectorAll('*')].filter(scrollsDown).map((e) => e.className || e.tagName);
          const gantt = tl.querySelector('bx-gantt');
          const chart = gantt.querySelector('.bx-gantt-scroll, .bx-gantt-table');
          const top = chart.getBoundingClientRect().top;
          const run = tl.querySelector('[data-testid="ff-run"]');
          const label = ${JSON.stringify(language === 'it' ? 'Previsione: quando arriva ogni passo' : 'Forecast: when each step lands')};
          return {
            inside,
            titles: tl.innerText.split(label).length - 1,
            runInBar: !!run && !!run.closest('.bx-gantt-head') && run.getBoundingClientRect().bottom <= top,
            below: [...tl.querySelectorAll('button, select, input')].filter((b) => gantt.contains(b) === false && b.closest('[data-testid="tl-sec-forecast"]') && b.getBoundingClientRect().top >= top).length,
          };
        })()`;
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
          await evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
          const at = await evaluate(layout);
          assert.deepEqual(
            at.inside,
            [],
            `no vertical scroll inside the Timeline at ${width} px: ${JSON.stringify(at)}`,
          );
          assert.equal(at.titles, 1, `the Forecast title once at ${width} px`);
          // F-170-T18 (owner 2026-12-07, "see all the selection (week, month) in page without scroll"): the chosen
          // window fits the page width; Previous and Next move it.
          if (width === 1440)
            for (const zoom of ['week', 'month', '3m']) {
              await evaluate(`document.querySelector('nerv-timeline [data-gantt-zoom="${zoom}"]').click()`);
              await evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))');
              const fit = await evaluate(
                `(() => { const e = document.querySelector('nerv-timeline .bx-gantt-scroll'); return e.scrollWidth - e.clientWidth; })()`,
              );
              assert.ok(fit <= 1, `the ${zoom} window fits 1440 px with no sideways scroll (${fit} px over)`);
            }
          await evaluate(`document.querySelector('nerv-timeline [data-gantt-zoom="month"]').click()`);
          assert.equal(at.runInBar, true, `Propose the fastest order in the Gantt's bar at ${width} px`);
          assert.equal(at.below, 0, `no forecast control below the chart at ${width} px`);
        }
        await page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1000,
          deviceScaleFactor: 1,
          mobile: false,
        });
        // Each section collapses.
        for (const id of ['tl-sec-forecast', 'tl-sec-calendar', 'tl-sec-unscheduled'])
          assert.equal(await evaluate(`document.querySelector('[data-testid="${id}"] details')?.open`), true, id);
        await evaluate(`document.querySelector('[data-testid="tl-sec-calendar"] summary').click()`);
        await until(`!document.querySelector('nerv-timeline bx-calendar').checkVisibility()`, 5000);
        await evaluate(`document.querySelector('[data-testid="tl-sec-calendar"] summary').click()`);
        const summary = `document.querySelector('[data-testid="tl-summary"]').innerText`;
        // F-170-T22, F-185-T21: the queue count in words; this service has no queue health to count the running ones.
        const planned = `document.querySelector('[data-testid="tl-planned"]').textContent.trim()`;
        assert.equal(await evaluate(planned), PLANNED[language][0]);
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="tl-whatif"]')`), false);
        // What if two queues: the new last landing shows beside the current one until Save.
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="tl-queues"] select'); s.value = '2'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(`!!document.querySelector('[data-testid="tl-whatif"]')`, 5000);
        await evaluate(
          `(() => { const s = document.querySelector('[data-testid="tl-rows"] select'); s.value = 'queue'; s.dispatchEvent(new Event('change')); })()`,
        );
        await until(`${text}.includes(${JSON.stringify(language === 'it' ? 'Q-02' : 'Q-02')})`, 5000);
        await evaluate(`document.querySelector('[data-testid="tl-save"] button').click()`);
        await until(`!document.querySelector('[data-testid="tl-whatif"]')`, 5000);
        // F-170-T10: saved in NERV's SQLite, not on this device.
        for (let i = 0; i < 50 && store.forecastSettings().get().queues !== 2; i++)
          await new Promise((d) => setTimeout(d, 100));
        assert.equal(store.forecastSettings().get().queues, 2);
        assert.ok((await evaluate(summary)).length > 0);
        // F-170-T18 (owner 2026-12-11, "a lot of text not needed"): the bar shows the result, the hours a day, the last
        // landing and what one more queue does to it; the basis is behind the info, one fact a line.
        assert.equal(
          await evaluate(`document.querySelector('[data-testid="tl-per-day"]').textContent.trim()`),
          language === 'it' ? '8 h al giorno' : '8 h a day',
        );
        assert.match(
          await evaluate(`document.querySelector('[data-testid="tl-reason"]').textContent.trim()`),
          language === 'it' ? /^3 code: / : /^3 queues: /,
        );
        assert.equal(await evaluate(`document.querySelector('[data-testid="tl-info"] details').open`), false);
        await evaluate(`document.querySelector('[data-testid="tl-info"] summary').click()`);
        await until(`document.querySelector('[data-testid="tl-info"] details').open`, 5000);
        assert.ok(
          (await evaluate(`document.querySelectorAll('[data-testid="tl-speed"] li').length`)) >= 3,
          'a line a fact',
        );
        // B-283: the info and the Calendar state the queues and the hours a day the forecast uses.
        for (const id of ['tl-speed', 'tl-cal-basis'])
          await until(`document.querySelector('[data-testid="${id}"]').innerText.includes(': 2 × 4 h = 8 h')`, 5000);
        assert.equal(await evaluate(planned), PLANNED[language][1]);
        await until(
          `document.querySelector('[data-testid="tl-speed"]').innerText.includes(${JSON.stringify(BUDGET[language])})`,
          5000,
        );

        // F-170-T03: the owner's step waits under Not scheduled with its proposed session until kept.
        // F-170-T21: as a table: Project, Step (it opens the task panel), Title, Hours, Proposed and Keep; on a phone
        // Title, Step and Proposed, the rest in the row's panel.
        const table = `document.querySelector('[data-testid="tl-unscheduled"]')`;
        const list = `${table}.innerText`;
        await until(`${list}.includes('Invented owner check')`, 5000);
        assert.equal(await evaluate(`document.querySelectorAll('nerv-timeline bx-calendar').length`), 1);
        const heads = `[...${table}.querySelectorAll('thead th')].map((h) => h.textContent.trim())`;
        // The window was a phone's a moment ago: the table gets its other columns back with the next drawing.
        await until(`${heads}.length === ${UNSCHEDULED[language].heads.length}`, 5000);
        assert.deepEqual(await evaluate(heads), UNSCHEDULED[language].heads);
        const cells = await evaluate(
          `[...${table}.querySelector('tbody tr').cells].map((c) => c.textContent.replace(/\\s+/g, ' ').trim())`,
        );
        assert.deepEqual(cells.slice(0, 4), ['Alpha', 'F-001-T04', 'Invented owner check', '0.25 h']);
        assert.ok(cells[4] && !/\d{4}-\d{2}-\d{2}/.test(cells[4]), `a proposed day in words: ${cells[4]}`);
        assert.equal(cells[5], UNSCHEDULED[language].keep);
        // F-170-T26: Proposed sorts, by the ISO day (bx-data-table's sort value), not by its words.
        const proposedHead = `[...${table}.querySelectorAll('thead th')][4]`;
        assert.equal(await evaluate(`${proposedHead}.getAttribute('aria-sort')`), 'none');
        await evaluate(`${proposedHead}.querySelector('button.bx-data-table-sort').click()`);
        await until(`${proposedHead}.getAttribute('aria-sort') === 'ascending'`, 5000);
        const press = (scope, text) =>
          `[...${scope}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)}).click()`;
        await evaluate(press(table, 'F-001-T04'));
        await until(
          `document.querySelector('[data-testid="wg-detail"]')?.innerText.includes('Invented owner check')`,
          5000,
        );
        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(
          `${JSON.stringify(JSON.stringify(UNSCHEDULED[language].phone))} === JSON.stringify(${heads})`,
          5000,
        );
        await evaluate(press(table, 'Invented owner check'));
        const panel = `${table}.querySelector('[data-testid="bx-dt-panel"]')`;
        await until(`!!${panel}`, 5000);
        assert.match(await evaluate(`${panel}.innerText`), /Alpha[\s\S]*0\.25 h/);
        await evaluate(press(panel, UNSCHEDULED[language].keep));
        await until(`!${list}.includes('Invented owner check')`, 5000);
        await page('Emulation.clearDeviceMetricsOverride', {});
        for (let i = 0; i < 50 && !store.forecastSettings().get().confirmed; i++)
          await new Promise((d) => setTimeout(d, 100));
        assert.equal(Object.keys(store.forecastSettings().get().confirmed ?? {}).length, 1);
        // F-170-T15: a queue marked night with a runner, a model from its list and From/To: the calendar shows its
        // night with that model, the queue state keeps it, and Back to day removes it.
        const pick = (testid, value) =>
          evaluate(
            `(() => { const e = document.querySelector('[data-testid="${testid}"] :is(select, input)'); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`,
          );
        await pick('tl-night-runner', 'codex');
        await until(
          `[...document.querySelectorAll('[data-testid="tl-night-model"] option')].some((o) => o.value === 'gpt-6-luna')`,
          5000,
        );
        await pick('tl-night-model', 'gpt-6-luna');
        await pick('tl-night-from', '22:00');
        await evaluate(`document.querySelector('[data-testid="tl-night-save"] button').click()`);
        await until(`!!document.querySelector('[data-testid="tl-night-queue"]')`, 5000);
        assert.deepEqual(store.queues().night(8), {
          queue: 8,
          runner: 'codex',
          model: 'gpt-6-luna',
          from: '22:00',
          to: '05:00',
        });
        await until(`document.querySelector('nerv-timeline bx-calendar').innerText.includes('gpt-6-luna')`, 5000);
        assert.match(
          await evaluate(`document.querySelector('[data-testid="tl-night-queue"]').innerText`),
          language === 'it' ? /Q-08 · codex · gpt-6-luna · 22:00–05:00/ : /Q-08 · codex · gpt-6-luna · 22:00–05:00/,
        );

        await evaluate(AXE_SOURCE);
        // axe cannot decide the gantt's ticks (covered by the bars) nor the group arrow glyph; textContrast measures them.
        const low = await evaluate(textContrast('nerv-timeline'));
        assert.deepEqual(low, [], 'every timeline text reads at WCAG AA');
        const MEASURED = 'textContrast(nerv-timeline)';
        const ax = await evaluate(
          axeRun('nerv-timeline', { '.bx-gantt-tick': MEASURED, 'button[data-gantt-group]': MEASURED }),
        );
        assert.deepEqual(ax, { violations: [], undecided: [] }, 'axe');
        await evaluate(`document.querySelector('[data-testid="tl-night-remove"] button').click()`);
        await until(`!document.querySelector('[data-testid="tl-night-queue"]')`, 5000);
        assert.equal(store.queues().night(8), null);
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
