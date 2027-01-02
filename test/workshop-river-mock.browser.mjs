// @ts-check
// F-181-T33, F-181-T35: the River against the mock the owner approved (docs/design/river-v2/mock2-1440.png, "Second
// pass" in docs/design/river-v2.md), zone by zone on a live-shaped fixture (test/fixtures/river-mock.mjs): real store
// batches with running steps, a landing train with its PRs, a queue set for later. Zones: 1 the panel head's one row
// (the view tabs, then Find a step, Stack all, Now, + Queue; no side column; B-381, owner 2026-12-14: the view
// tabs replace the mock's "· Steps ▸ River" and the Workshop toolbar keeps only its view picker); 2 the past, one
// line per landed train; 3 the train over its lander; 4 the queue heads under the now line, the runner muted; 5 the
// running batch's one-line head, its note and its step ticks; 6 the time rail; 7 the pool's flow; 8 the Run block;
// 9 the calendar's head row and legend; 10 a stacked card's kind, state, hours and expected finish (F-181-T40);
// 11 the running card's finish at now plus its hours, before the next card's (F-181-T43); 12 (F-181-T41) a stacked
// band's done fold first, then every open card, a waiting band folded to its count, inside the first screen of a
// 1440 × 1036 window. Italian and English; axe clean. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';
import { riverMock, stackAll } from './fixtures/river-mock.mjs';

const CLOCK = pinClock();

const WORDS = {
  en: {
    find: 'Find a step…',
    stackAll: 'Stack all',
    steps: 'Steps',
    queueA: 'Q-01',
    queueB: 'Q-02',
    train: /^Train #78$/,
    landed: /^🅰 Alpha ✓ Train #71 · landed \d\d:\d\d · 2 PRs$/,
    pastBy: '1 landed',
    newTab: 'opens in a new tab',
    note: /^F-001-T04 now · next F-001-T05 ~\d\d:\d\d$/,
    cardDocs: /^docs · to do ~(\w{3} \d\d? \w{3} )?\d\d:\d\d$/,
    cardNow: /^code · now ~(\w{3} \d\d? \w{3} )?\d\d:\d\d$/,
    doneFold: '✓ 3 done',
    waitingFold: '10 steps · 10 h',
    flow: 'Flow',
    run: 'Run 2 agents',
    agent: /^Q-01 · claude · Q-01·1, 🅰 Alpha:F-001-T04 now$/,
    ask: 'Ask Misato',
    addRun: '+ Add a run',
    plan: '2 queues',
    legend: 'Moon: a night; face: your session. Each says kept or planned in words.',
  },
  it: {
    find: 'Trova un passo…',
    stackAll: 'Impila tutto',
    steps: 'Passi',
    queueA: 'Q-01',
    queueB: 'Q-02',
    train: /^Treno #78$/,
    landed: /^🅰 Alpha ✓ Treno #71 · atterrato alle \d\d:\d\d · 2 PR$/,
    pastBy: '1 atterrato',
    newTab: 'si apre in una nuova scheda',
    note: /^F-001-T04 ora · poi F-001-T05 ~\d\d:\d\d$/,
    cardDocs: /^documentazione · da fare ~(\w{3} \d\d? \w{3} )?\d\d:\d\d$/,
    cardNow: /^codice · ora ~(\w{3} \d\d? \w{3} )?\d\d:\d\d$/,
    doneFold: '✓ 3 fatto',
    waitingFold: '10 passi · 10 h',
    flow: 'Flusso',
    run: 'Esegui 2 agenti',
    agent: /^Q-01 · claude · Q-01·1, 🅰 Alpha:F-001-T04 ora$/,
    ask: 'Chiedi a Misato',
    addRun: "+ Aggiungi un'esecuzione",
    plan: '2 code',
    legend: 'Luna: una notte; volto: una tua sessione. Ognuna dice a parole se è confermata o pianificata.',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the River matches the approved mock zone by zone (${language})`,
    {
      timeout: 180000,
    },
    async () => {
      const w = WORDS[language];
      const fixture = await riverMock({ language, clock: CLOCK });
      const river = `document.querySelector('[data-testid="wg-river"]')`;
      try {
        await browser(async (b) => {
          const { evaluate, until, page } = b;
          // The mock's window (mock2-1440.png): 1440 × 1036.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1036,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await fixture.open(b);
          // F-181-T56: as it opens, compact, the first screen shows each queue's next waiting band with its time and the
          // rail's day line.
          await until(`!!${river}.querySelector('[data-batch-id="q2-b2"] .bx-bb-head')`, 10000);
          const first = await evaluate(`(() => {
            const bottom = Math.min(innerHeight, ${river}.querySelector('.bx-rv-scroll').getBoundingClientRect().bottom);
            const row = (id) => ${river}.querySelector('[data-batch-id="' + id + '"]').closest('[data-row], .bx-rv-cols');
            return { bands: ['q1-b2', 'q2-b2'].map((id) => ${river}.querySelector('[data-batch-id="' + id + '"]').getBoundingClientRect().bottom <= bottom
                && /\\d\\d:\\d\\d/.test(row(id).textContent)),
              day: ${river}.querySelector('.bx-rv-axisday')?.getBoundingClientRect().bottom <= bottom };
          })()`);
          assert.deepEqual(first, { bands: [true, true], day: true }, 'the first screen');
          await stackAll({ evaluate, until });
          await until(`${river}.querySelectorAll('.bx-lb-train li').length === 3`, 10000);

          // Zone 1: the panel head's one row: the title, the view tabs (B-381), then Find a step (its words in the
          // field), Stack all, Now, + Queue; no side column on the River (F-181-T35); the Workshop toolbar only its
          // view picker. F-181-T56: in Italian too the title keeps the row (mock2-1440.png's one-row head).
          const head = `document.querySelector('.view-tabs-wrap.river-head')`;
          assert.equal(
            await evaluate(`${head}.querySelector('[role="tab"][aria-selected="true"]').textContent.trim()`),
            w.steps,
          );
          assert.equal(await evaluate(`!!document.querySelector('[data-testid="wg-side-toggle"]')`), false);
          assert.equal(
            await evaluate(`document.querySelectorAll('[data-testid="wg-bar"] bx-toolbar-group').length`),
            1,
          );
          assert.equal(await evaluate(`document.querySelector('[data-testid="rv-search"]').placeholder`), w.find);
          assert.equal(
            await evaluate(`document.querySelector('[data-testid="rv-search"]').getAttribute('aria-label')`),
            w.find.replace('…', ''),
          );
          const allButton = `document.querySelector('[data-testid="rv-stack-all"]')`;
          assert.equal(await evaluate(`${allButton}.tagName`), 'BUTTON');
          assert.equal(await evaluate(`${allButton}.textContent.trim()`), w.stackAll);
          assert.equal(await evaluate(`${allButton}.getAttribute('aria-pressed')`), 'true');
          const mid = (sel) =>
            `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2); })()`;
          const row = await evaluate(mid('[data-testid="rv-search"]'));
          for (const sel of [
            '.bx-card-head:has(.view-tabs-wrap.river-head) > h2',
            '.view-tabs-wrap.river-head [role="tablist"]',
            '[data-testid="rv-stack-all"]',
            '[data-testid="rv-now"]',
            '.rv-tools [data-testid="qf-open"]',
          ])
            assert.ok(Math.abs((await evaluate(mid(sel))) - row) < 8, `${sel} on the Find row`);
          // The Run block's own button adds a run (the mock's "+ Add a run").
          assert.equal(
            await evaluate(
              `document.querySelector('[data-testid="rv-run"] [data-testid="qf-open"]').textContent.trim()`,
            ),
            w.addRun,
          );

          // Zone 2: the past, one line per landed train (the head counts today's); its PRs open on a click.
          assert.match(await evaluate(`${river}.querySelector('.bx-rv-past-head').textContent`), new RegExp(w.pastBy));
          const past = `${river}.querySelector('[data-train-id="alpha#71"] .bx-rv-past-row')`;
          assert.match(await evaluate(`${past}.textContent.replace(/\\s+/g, ' ').trim()`), w.landed);
          assert.equal(await evaluate(`${past}.getAttribute('aria-expanded')`), 'false');

          // Zone 3 (F-238-T04, matrix-1440.png in place of this mock's Landing zone): the train over its lander, each PR
          // with its state; workshop-river-landing-board.browser.mjs tests the whole area.
          const card = `${river}.querySelector('[data-train-id="alpha#78"]')`;
          assert.match(
            await evaluate(
              `[...${card}.querySelector('.bx-lb-name').childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('')`,
            ),
            w.train,
          );
          assert.deepEqual(
            await evaluate(
              `[...${card}.querySelectorAll('li')].map((l) => [l.dataset.state, l.querySelector('a').firstChild.textContent.trim()])`,
            ),
            [
              ['passed', '#73'],
              ['running', '#76'],
              ['waiting', '#77'],
            ],
          );
          // B-055-T01: the PR link says it opens a new tab to screen readers, in the page's language.
          assert.equal(await evaluate(`${card}.querySelector('li a .bx-sr-only').textContent.trim()`), w.newTab);

          // Zone 4: the queue heads under the now line, named by letter with the runner muted beside; no words over the running band:
          // the arrows to its lander say where its work goes (F-238-T04).
          const heads = await evaluate(
            `[...${river}.querySelectorAll('.bx-rv-head')].map((h) => [h.querySelector('.bx-rv-head-name').textContent.replace(/\\u00a0/g, ' ').trim(), h.querySelector('.bx-rv-head-meta')?.textContent.trim() ?? ''])`,
          );
          assert.deepEqual(heads.slice(0, 2), [
            [w.queueA, 'claude'],
            [w.queueB, 'antigravity'],
          ]);
          assert.ok(
            await evaluate(
              `${river}.querySelector('.bx-rv-head').getBoundingClientRect().top > ${river}.querySelector('.bx-rv-now').getBoundingClientRect().top`,
            ),
            'the queue heads under the now line',
          );
          assert.equal(await evaluate(`!!${river}.querySelector('[data-lands-for]')`), false);

          // Zone 6: the time rail: the now time beside the running bands, each later row at its start.
          const rail = await evaluate(`[...${river}.querySelectorAll('.bx-rv-rail')].map((r) => r.textContent.trim())`);
          assert.ok(rail.length >= 2 && rail.every((r) => /^\d\d:\d\d$/.test(r)), JSON.stringify(rail));

          // Zone 12 (F-181-T41, 🧱 Bricks:F-033-T26): a stacked running band folds its done steps first ("✓ 3 done",
          // shown with Show done off too, owner 2026-12-19), then every open card in the same list (owner 2026-12-26, "remove the +n more"); the
          // queue's next waiting band folds to its count and hours. The done fold and the first four cards sit inside the first
          // screen; since F-238-T04 (matrix-1440.png, owner 2026-12-22) the trains and landers above take the room that
          // band's head had, until they stack (F-238-T07).
          const stack = `${river}.querySelector('[data-batch-id="q1-b1"] .bx-bb-stack')`;
          const stackRows = await evaluate(
            `[...${stack}.children].map((c) => c.tagName === 'BX-DISCLOSURE' ? c.querySelector('summary').textContent.replace(/\\s+/g, ' ').trim() : c.tagName)`,
          );
          assert.deepEqual(stackRows, [w.doneFold, ...Array(7).fill('BX-STEP-CARD')], JSON.stringify(stackRows));
          assert.equal(
            await evaluate(
              `${river}.querySelector('[data-batch-id="q1-b2"] .bx-bb-stack bx-disclosure summary')?.textContent.replace(/\\s+/g, ' ').trim()`,
            ),
            w.waitingFold,
          );
          const screen = await evaluate(`(() => {
            const box = (e) => e.getBoundingClientRect();
            const scroll = ${river}.querySelector('.bx-rv-scroll'), bottom = Math.min(innerHeight, box(scroll).bottom);
            const fold = ${stack}.querySelector('bx-disclosure'), cards = [...${stack}.querySelectorAll(':scope > bx-step-card')].slice(0, 4);
            const next = ${river}.querySelector('[data-batch-id="q1-b2"] .bx-bb-head');
            return { fold: box(fold).bottom <= bottom, cards: cards.every((c) => box(c).bottom <= bottom), time: /\\d\\d:\\d\\d/.test(next.textContent) };
          })()`);
          assert.deepEqual(screen, { fold: true, cards: true, time: true }, 'inside the first screen');
          // F-181-T45 (the mock): the owner's step has the owner's face before its project's icon, the others none.
          assert.deepEqual(
            await evaluate(
              `[...${stack}.querySelectorAll('bx-step-card')].filter((c) => c.querySelector('.bx-sc-owner')).map((c) => c.querySelector('.bx-sc-id').textContent.trim())`,
            ),
            ['F-001-T06'],
          );

          // Zone 5: the running batch's head on one line (label, status, count, hours left; F-238-T04), the step now
          // and the next under its ticks; a folded queue shows one tick per step: done, running now, to do, the owner's.
          const band = `${river}.querySelector('[data-batch-id="q1-b1"]')`;
          assert.match(
            await evaluate(`${band}.querySelector('.bx-bb-head').textContent.replace(/\\s+/g, ' ')`),
            /^ ?Q-01·1 \w+( \w+)? 3\/10 · 7 h (left|rim\.) ?$/,
          );
          await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"] .bx-bb-stack-toggle').click()`);
          await until(`${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-steps li').length === 10`, 5000);
          // A stacked band draws no note since 🧱 Bricks 0.37.0 (F-033-T30): folded, it says the step now and next.
          assert.match(await evaluate(`${band}.querySelector('.bx-bb-note').textContent.trim()`), w.note);
          const icons = await evaluate(
            `[...${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-steps li')].map((l) => l.dataset.state + (l.hasAttribute('data-owner') ? '+owner' : ''))`,
          );
          assert.deepEqual(icons.slice(0, 6), ['done', 'done', 'done', 'running', 'todo', 'todo+owner']);
          const tops = await evaluate(
            `[...${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-steps li')].map((l) => Math.round(l.getBoundingClientRect().top))`,
          );
          assert.equal(new Set(tops).size, 1, `the ticks on one row: ${JSON.stringify(tops)}`);
          // The mock's ticks (🧱 Bricks 0.33.0): every step an equal box; done, the step now, the owner's and to do
          // each in its own frame.
          const boxes = await evaluate(
            `[...${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-steps li')].map((l) => { const t = l.querySelector('.bx-bb-box'); if (!t) return null; const r = t.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); })`,
          );
          assert.ok(!boxes.includes(null) && new Set(boxes).size === 1, `equal tick boxes: ${JSON.stringify(boxes)}`);
          const frames = await evaluate(
            `(() => { const c = (s) => getComputedStyle(${river}.querySelector('[data-batch-id="q1-b1"] ' + s + ' .bx-bb-box')).borderTopColor; return [c('li[data-state="done"]'), c('li[data-state="running"]'), c('li[data-owner]'), c('li[data-state="todo"]:not([data-owner])')]; })()`,
          );
          assert.equal(
            new Set(frames).size,
            4,
            `done, now, the owner's and to do framed apart: ${JSON.stringify(frames)}`,
          );
          assert.equal(
            await evaluate(`${river}.querySelectorAll('[data-batch-id="q2-b1"] .bx-bb-steps li').length`),
            0,
            'a stacked queue shows its cards',
          );
          // Zone 10 (F-181-T40): a stacked card says its kind and state, its expected finish, edged in
          // its area's colour.
          const cards = await evaluate(
            `Object.fromEntries([...${river}.querySelectorAll('[data-batch-id="q2-b1"] bx-step-card')].map((c) => [c.querySelector('.bx-sc-id').textContent.trim(), [c.querySelector('.bx-sc-row-state').textContent.trim() + ' ' + c.querySelector('.bx-sc-meta-text')?.textContent.trim(), c.style.getPropertyValue('--bx-sc-edge')]]))`,
          );
          assert.match(cards['F-001-T12']?.[0] ?? '', w.cardDocs, JSON.stringify(cards));
          assert.match(cards['F-001-T14']?.[0] ?? '', w.cardNow, JSON.stringify(cards));
          assert.ok(cards['F-001-T12']?.[1], `the card's edge takes its area's colour: ${JSON.stringify(cards)}`);
          // Zone 11 (F-181-T43): the times follow NERV's batch: the running step ends at now plus its hours, today,
          // and the batch's next step (its first other open step) ends after it.
          const minutes = (/** @type {string} */ meta) => {
            const m = / ~(\d\d):(\d\d)$/.exec(meta);
            return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
          };
          const nowMin = await evaluate(
            `(() => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); })()`,
          );
          const running = minutes(cards['F-001-T14']?.[0] ?? '');
          const next = minutes(cards['F-001-T11']?.[0] ?? '');
          assert.ok(
            running > nowMin && running < next,
            `now ${nowMin}, running ends ${running}, next ${next}: ${JSON.stringify(cards)}`,
          );

          // Zone 7: the pool as a flow of rows (Flow pressed, List a click away), Blocked and Parked closing it.
          assert.equal(
            await evaluate(
              `[...${river}.querySelectorAll('.bx-rv-views button')].find((x) => x.getAttribute('aria-pressed') === 'true')?.textContent.trim()`,
            ),
            w.flow,
          );
          assert.ok(await evaluate(`${river}.querySelectorAll('.bx-rv-flow-row').length > 0`), 'flow rows');

          // Zone 8: the Run block: each queue with its runner and step now, Ask Misato, + Add a run, the plan line.
          const run = `document.querySelector('[data-testid="rv-run"]')`;
          assert.equal(
            await evaluate(`${run}.querySelector('[data-testid="rv-run-row"] summary').textContent.trim()`),
            w.run,
          );
          assert.match(
            await evaluate(`${run}.querySelector('[data-testid="rv-run-agent"]').textContent.trim()`),
            w.agent,
          );
          assert.equal(await evaluate(`${run}.querySelector('[data-testid="rv-ask"]').textContent.trim()`), w.ask);
          assert.equal(
            await evaluate(`${run}.querySelector('[data-testid="rv-run-plan"]').textContent.trim()`),
            w.plan,
          );
          await evaluate(`${run}.querySelector('[data-testid="rv-ask"] button').click()`);
          await until(`!!document.querySelector('nerv-workshop-chat .bx-chat-panel')`, 5000);
          await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

          // Zone 9: the calendar's head is one row (Week | Month, then Nights and Me at its far end), no title and no
          // Day off or Holiday, a legend line under the days (🧱 Bricks 0.33.0).
          const cal = `document.querySelector('[data-testid="rv-plan-frame"] bx-calendar')`;
          const calHead =
            await evaluate(`(() => { const m = (e) => { const r = e.getBoundingClientRect(); return Math.round(r.top + r.height / 2); };
            const c = ${cal}; return { title: !!c.querySelector('.bx-cal-title'), marks: c.querySelectorAll('[data-cal-mark-mode]').length,
              middles: [...c.querySelectorAll('[data-cal-view]'), ...c.querySelectorAll('[data-testid^="rv-plan-show-"]')].map(m),
              legend: c.querySelector('.bx-cal-legend')?.textContent.trim() }; })()`);
          assert.deepEqual(
            [calHead.title, calHead.marks, calHead.middles.length, calHead.legend],
            [false, 0, 4, w.legend],
          );
          assert.ok(
            Math.max(...calHead.middles) - Math.min(...calHead.middles) <= 8,
            `one head row ${JSON.stringify(calHead)}`,
          );

          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' })),
            {
              violations: [],
              undecided: [],
            },
          );

          // F-181-T56: with a wider system font (here the head's text at least 25% wider) the head wraps as it used
          // to; no control runs past the panel's edge. Last, as it changes the page's text.
          const headTabs = `document.querySelector('.view-tabs-wrap.river-head [role="tablist"]')`;
          const narrow = await evaluate(`${headTabs}.getBoundingClientRect().width`);
          await evaluate(`(async () => {
            const style = document.createElement('style');
            style.textContent = '.bx-card-head, .bx-card-head * { letter-spacing: 0.25em !important; }';
            document.head.append(style);
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          })()`);
          const wide = await evaluate(`(() => {
            const head = document.querySelector('.bx-card-head:has(.view-tabs-wrap.river-head)'), edge = head.getBoundingClientRect().right;
            const controls = ['[role="tablist"]', '[data-testid="li-project-chip"]', '[data-testid="rv-search"]', 
              '[data-testid="rv-stack-all"]', '[data-testid="rv-now"]', '[data-testid="qf-open"]'];
            return { tabs: ${headTabs}.getBoundingClientRect().width,
              past: controls.filter((s) => head.querySelector(s).getBoundingClientRect().right > edge + 0.5) };
          })()`);
          assert.ok(wide.tabs >= narrow * 1.25, `the text at least 25% wider: ${narrow} → ${wide.tabs}`);
          assert.deepEqual(wide.past, [], 'no control past the panel edge');
        });
      } finally {
        fixture.close();
      }
    },
  );
}

for (const language of /** @type {const} */ (['en', 'it']))
  test(`a waiting band says its steps in the four columns of a 1440 px window (${language})`, async () => {
    const steps = (/** @type {number} */ from) => Array.from({ length: 10 }, (_, i) => `alpha:F-001-T${from + i}`);
    const fixture = await riverMock({
      language,
      clock: CLOCK,
      night: false,
      later: false,
      batches: [steps(21), steps(31)],
    });
    const bands = `[...document.querySelectorAll('[data-testid="wg-river"] bx-batch-band[data-batch-id$="-b2"]')]`;
    try {
      await browser(async (b) => {
        await b.page('Emulation.setDeviceMetricsOverride', {
          width: 1440,
          height: 1036,
          deviceScaleFactor: 1,
          mobile: false,
        });
        await fixture.open(b);
        await b.until(`${bands}.length === 4`, 10000);
        // What is drawn: a narrow band hides the words at font size 0 and draws its short form instead.
        const drawn = await b.evaluate(`${bands}.map((band) => {
          const out = [band.getBoundingClientRect().width];
          const walk = (e) => { for (const n of e.childNodes) {
            if (n.nodeType === 3) { if (parseFloat(getComputedStyle(e).fontSize) > 1 && n.data.trim()) out.push(n.data.trim()); continue; }
            if (n.nodeType !== 1) continue;
            for (const at of ['::before', '::after']) { const c = getComputedStyle(n, at).content; if (/^"/.test(c)) out.push(c.slice(1, -1)); }
            walk(n); } };
          walk(band.querySelector('.bx-bb-head')); return [out[0], out.slice(1).join(' ').replace(/\\s+/g, ' ')]; })`);
        for (const [width, text] of drawn) {
          assert.ok(width < 240, `the drawing's narrow band: ${width}`);
          assert.ok(text.includes(WORDS[language].waitingFold.split(' · ')[0]) && !text.includes('0/10'), text);
        }
        // The hours stand beside the steps, or are left out whole where the system font is wider: never cut in part.
        const hours = await b.evaluate(`${bands}.map((band) => {
          const [steps, hours] = [...band.querySelectorAll('.bx-bb-head [data-short]')].map((e) => e.getBoundingClientRect());
          const line = band.querySelector('.bx-bb-meta').getBoundingClientRect();
          if (Math.abs(steps.top - hours.top) < 1) return hours.right <= line.right + 1 ? 'beside' : 'cut at the side';
          return hours.top >= line.bottom - 1 ? 'left out' : 'cut below'; })`);
        for (const said of hours) assert.ok(said === 'beside' || said === 'left out', JSON.stringify(hours));
      });
    } finally {
      fixture.close();
    }
  });
