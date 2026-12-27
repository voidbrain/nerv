// @ts-check
// F-181-T03: the batch river, a Workshop Steps view (layout A, F-181-T04, 🧱 Bricks bx-river): one column per queue,
// its closed batch running now and the batches its refill makes after it from the Workshop order, each with its
// forecast start; blockers across the river; a batch click
// opens its steps in a side panel, a step there opens the task panel. Italian and English; axe clean; no horizontal
// scroll at 390 px. In Chrome (run `npm run build` first). Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { formatDate } from '../src/dates.ts';
import { pinClock } from './fixtures/clock.mjs';
import { browser } from './fixtures/browser.mjs';
import { stackAll } from './fixtures/river-mock.mjs';
import { AXE_SOURCE, axeRun, textContrast } from './fixtures/axe.mjs';

// B-347: one fixed clock (a Monday morning) for this process, the server in it and the page.
const CLOCK = pinClock();

const WORDS = {
  en: {
    queue: 'Q-02',
    now: /^now \d\d:\d\d$/,
    from: 'from',
    blocked: 'Blocked',
    batch: /^Batch$/m,
    night: /^Night run$/m,
    session: 'Owner session',
    nights: 'Nights',
    me: 'Me',
    slotKept: 'kept',
    slotPlanned: 'planned',
    nightWord: 'Night run',
    back: 'Back',
    plan: 'Plan',
    planner: 'Day cells',
    groupBy: 'Group by',
    groups: ['Day', 'Week', 'Month', 'All'],
    toNow: /Now$/,
    stack: 'Stack',
    lineFrom: 'Line from',
    lineTo: 'to',
    pickDay: /^Pick a day to see its sessions and nights\.$/m,
    widen: 'Widen the plan',
    stackAll: 'Stack all',
    plannedInfo: 'A plan, set here or in the Timeline: the running agents do not read it yet.',
    kept: /1\/10 · 9 h left/,
    // F-181-T45 (compact-1440.png): a waiting band with nothing done says its steps, not 0/10.
    plannedBand: /\b10 steps · /,
    runningBand: 'Running',
    since: 'since',
    claimed: /claimed · \d\d:\d\d/,
    running: 'running now',
    cardNow: ' now ~',
    doneStep: /Invented step 1\b[\s\S]*done/,
    found: /^Alpha:F-001-T21: about 9 h of work before it, 1 batch, about \S+/,
    missing: 'F-001-T99: not in the planned batches',
  },
  it: {
    queue: 'Q-02',
    now: /^adesso \d\d:\d\d$/,
    from: 'dal',
    blocked: 'Bloccato',
    batch: /^Lotto$/m,
    night: /^Notte$/m,
    session: 'Sessione tua',
    nights: 'Notti',
    me: 'Io',
    slotKept: 'confermata',
    slotPlanned: 'pianificata',
    nightWord: 'Notte',
    back: 'Indietro',
    plan: 'Piano',
    lineFrom: 'Linea da',
    lineTo: 'a',
    pickDay: /^Scegli un giorno per vederne sessioni e notti\.$/m,
    widen: 'Allarga il piano',
    planner: 'Celle dei giorni',
    groupBy: 'Raggruppa per',
    groups: ['Giorno', 'Settimana', 'Mese', 'Tutto'],
    toNow: /Adesso$/,
    stack: 'Impila',
    stackAll: 'Impila tutto',
    plannedInfo: 'Un piano, impostato qui o nella Timeline: gli agenti in esecuzione non lo leggono ancora.',
    kept: /1\/10 · 9 h rim\./,
    plannedBand: /\b10 passi · /,
    runningBand: 'In corso',
    since: 'avviato',
    claimed: /preso · \d\d:\d\d/,
    running: 'in corso ora',
    cardNow: ' ora ~',
    doneStep: /Invented step 1\b[\s\S]*fatto/,
    found: /^Alpha:F-001-T21: circa 9 h di lavoro prima, 1 lotto, verso \S+/,
    missing: 'F-001-T99: non è nei lotti previsti',
  },
};

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(
    `the batch river shows each queue's batches and opens their steps (${language})`,
    { timeout: 180000 },
    async () => {
      const words = WORDS[language];
      const root = mkdtempSync(join(tmpdir(), 'nerv-river-web-'));
      const home = mkdtempSync(join(tmpdir(), 'nerv-river-home-'));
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
          // 22 ready steps: two queues of ten running, and two more for queue 1's next batch.
          ...Array.from({ length: 22 }, (_, i) =>
            // F-181-T07: an agent's live claim on step 3 marks it running.
            i === 2
              ? node(3, { claim: { owner: 'agent-x', since: new Date().toISOString(), expires: null } })
              : node(i + 1),
          ),
          // One waits on step 1, so a later batch takes it.
          node(30, { state: 'locked', dependsOn: ['alpha:F-001-T01'] }),
          // F-170-T15: two steps the owner drafted for the night queue: one hour a night, so tonight and tomorrow night.
          node(60),
          node(61),
          // B-334-T01: merged, only its closing left, in queue 2's planned batch by the order: left out of it.
          node(50, { status: 'implemented', remainingHours: 0, placement: 15.5 }),
          { ...node(40), title: 'Invented owner check', ownerKind: 'check', ownerHours: 0.25, agentHours: 0 },
        ],
        edges: [{ from: 'alpha:F-001-T01', to: 'alpha:F-001-T30', kind: 'dependency' }],
        repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
      });
      // F-181-T07, B-317-T01: queue 1's batch is kept in NERV's queue state, frozen and its first step ticked done
      // through the CLI as an agent does, in the data folder the served store then reads; the CLI reads the same clock.
      const cli = (...a) => {
        const r = spawnSync(
          process.execPath,
          ['--import', 'data:text/javascript,' + encodeURIComponent(CLOCK), 'src/cli.ts', 'queue', '1', ...a],
          {
            env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' },
            encoding: 'utf8',
          },
        );
        assert.equal(r.status, 0, r.stderr);
      };
      cli('freeze', ...Array.from({ length: 10 }, (_, i) => `alpha:${id(i + 1)}`));
      cli('done', `alpha:${id(1)}`, '--pr', '9');
      const store = new Store(databasePath(home), undefined, { home });
      store.forecastSettings().save({ queues: 2, hoursPerDay: 4 });
      store.queues().setNight(3, { runner: 'claude', from: '23:00', to: '00:00' });
      store.queues().addDraft(3, `alpha:${id(60)}`);
      store.queues().addDraft(3, `alpha:${id(61)}`);
      Object.assign(store, {
        liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      });
      const token = 'k'.repeat(32);
      const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
      // B-345-T01: the page starts in English and takes NERV's saved language from the live feed's first doctor answer.
      // A late answer (1 run in 6 locally) let the River open before it; the first answer is held back here so the race
      // is lost every run.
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
      const button = (tid) => `document.querySelector('[data-testid="${tid}"] button')`;
      const river = `document.querySelector('[data-testid="wg-river"]')`;
      // bx-river draws the selection's lines on an SVG over the whole river, so axe cannot decide the text under it:
      // textContrast measures that text instead. F-181-T06: 🧱 Bricks 0.21.0 names each band with its visible text
      // (bricks:B-013), so no axe rule is left out.
      const AXE = axeRun('[data-testid="wg-river"]', { 'bx-river': 'textContrast(nerv-river)' });
      try {
        await browser(async ({ page, evaluate, until, errors }) => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          // B-345-T01: bx-river reads its width through a ResizeObserver, at the browser's next frame, which a loaded
          // machine delivers late. holdResize(ms) keeps those notifications back until releaseResize() or the time is up,
          // so a test step can lose that race every run.
          await page('Page.addScriptToEvaluateOnNewDocument', {
            source: `window.ResizeObserver = class extends ResizeObserver {
              constructor(f) { super((...a) => (window.heldResize ? window.heldResize.push(() => f(...a)) : f(...a))); }
            };
            window.releaseResize = () => {
              const held = window.heldResize ?? [];
              window.heldResize = null;
              for (const f of held) f();
              return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            };
            window.holdResize = (ms) => { window.heldResize = []; setTimeout(window.releaseResize, ms); };`,
          });
          await page('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK });
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
          await until(`!!${button('wg-view-river')} && !!document.querySelector('[data-testid="wg-stage"]')`, 30000);
          // B-345-T01: the page follows NERV's saved language once the live feed's doctor answer arrives.
          await until(`document.documentElement.lang === '${language}'`, 10000);
          await evaluate(`${button('wg-view-river')}.click()`);
          await until(`!!${river}?.querySelector('bx-river bx-batch-band')`, 10000);
          // F-181-T06: the bands speak the page's language (bx-river passes the band words, 🧱 Bricks F-033-T04).
          assert.match(
            await evaluate(`${river}.querySelector('bx-batch-band').textContent`),
            language === 'it' ? / h rim\./ : / h left/,
          );

          // One column per queue, the running batches, the queued one and the step a later batch takes.
          // Each head holds the queue's name; since 🧱 Bricks 0.37.0 (F-033-T31) the Stack toggle is on each band,
          // named in the page's words with the band's label (F-181-T51).
          const heads = await evaluate(
            `[...${river}.querySelectorAll('.bx-rv-head')].map((h) => h.querySelector('.bx-rv-head-name').textContent.trim())`,
          );
          assert.equal(heads.length, 2);
          assert.equal(heads[1].replace(/\u00a0/g, ' '), words.queue);
          assert.equal(await evaluate(`${river}.querySelectorAll('.bx-rv-head .bx-rv-stack').length`), 0);
          assert.match(
            await evaluate(
              `${river}.querySelector('[data-batch-id="q2-b1"] .bx-bb-stack-toggle').getAttribute('aria-label')`,
            ),
            new RegExp(`^${words.stack} \\S+$`),
          );
          // F-170-T22: the queue count is a plan, said in words until the running queues drive it; F-181-T33 (the
          // mock, replacing F-181-T17's Planned word and info button): one muted line closes the Run block.
          assert.equal(
            await evaluate(
              `document.querySelector('[data-testid="rv-run"] [data-testid="rv-run-plan"]').textContent.trim()`,
            ),
            words.plannedInfo,
          );
          // Bricks 0.32.0 (F-033-T20): with a time rail the queued bands sit on it, dashed. B-451 (deliberate change,
          // owner 2026-12-18, "now should be now"): under the now line only the running bands, the queued ones under
          // the Next band (🧱 Bricks:F-033-T41).
          const zone = (z) =>
            `[...${river}.querySelectorAll('${z === 'queued' ? '[data-zone="queued"] bx-batch-band[data-queued]' : '[data-zone="running"] bx-batch-band:not([data-queued])'}')].map((b) => b.dataset.batchId)`;
          // B-334-T01: only queue 1 has a batch in NERV's queue store, so only it runs; queue 2's first batch is
          // planned, never Running, and holds only work left (the merged step 50 is not in it, none of it done).
          await until(`${zone('running')}.join() === 'q1-b1'`, 5000);
          assert.deepEqual((await evaluate(zone('queued'))).sort(), ['q1-b2', 'q2-b1']);
          const q2 = await evaluate(`${river}.querySelector('[data-batch-id="q2-b1"]').textContent`);
          assert.match(q2, words.plannedBand);
          assert.doesNotMatch(q2, new RegExp(words.runningBand));
          assert.match(await evaluate(`${river}.querySelector('.bx-rv-now').textContent.trim()`), words.now);
          // F-181-T07: the kept batch counts its done step; its hours left are its open steps' estimates, said so.
          await until(`/1\\/10/.test(${river}.querySelector('[data-batch-id="q1-b1"]').textContent)`, 5000);
          assert.match(await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"]').textContent`), words.kept);
          // B-330-T01: the running batch says since when it runs (its frozen time, today), never a forecast start.
          const today = formatDate(new Date().toISOString(), language).short;
          const kept = await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"]').textContent`);
          // F-181-T33 (the mock, 🧱 Bricks 0.32.0): the time it runs since is on the rail, its day on the rail's
          // day line, not in the band's head (F-238-T04, matrix-1440.png); the panel says since when in words (below).
          assert.match(kept, /^ ?Q-01·1 \w+( \w+)? 1\/10 · 9 h/);
          assert.doesNotMatch(kept, new RegExp(`· ${words.from} `));
          // F-181-T08 (owner 2026-12-09: "I'd show lines too"; 2026-12-11: "overlapping, weird start end point, no
          // arrows"): with no batch selected and the switch on the river draws every dependency line, in bx-work-graph's line style
          // (🧱 Bricks 0.25.0, B-040): an arrowhead, and a name in the page's words.
          // F-238-T08 (owner 2026-12-22): every dependency line only with the switch on; the River opens with none.
          // Changed with F-238-T11: the line from a batch to the next of its queue always shows (🧱 Bricks B-105-T01).
          assert.equal(
            await evaluate(`${river}.querySelectorAll('bx-river .bx-wg-line:not([data-edge-kind="queue"])').length`),
            0,
          );
          await evaluate(`document.querySelector('[data-testid="wg-lines-deps"] button').click()`);
          await until(
            `document.querySelector('[data-testid="wg-lines-deps"] button').getAttribute('aria-checked') === 'true'`,
            5000,
          );
          const lines = await evaluate(
            `[...${river}.querySelectorAll('bx-river .bx-wg-line')].map((g) => [g.dataset.line, g.getAttribute('aria-label'), !!g.querySelector('.bx-wg-edge')?.getAttribute('marker-end')])`,
          );
          // Step 30 waits on step 1, in the batch before its own: that queue's line says it, with no second one (🧱
          // Bricks B-106-T01). Lines between queues: workshop-river-lines, -default-lines and -line-reasons.
          assert.deepEqual(
            lines.map(([l]) => l),
            ['q1-b1->q1-b2'],
          );
          for (const [, name, arrow] of lines) {
            // F-238-T11: its reason follows its name.
            assert.match(name, new RegExp(`^${words.lineFrom} \\S+ ${words.lineTo} [^\\s:]+: \\S.+$`), name);
            assert.equal(arrow, true, `an arrowhead on ${name}`);
          }
          // Each batch says when it starts.
          assert.match(
            await evaluate(`${river}.querySelector('[data-batch-id="q1-b2"]').textContent`),
            /^ ?Q-01·2\b.*\d\d:\d\d/,
          );
          // Bricks 0.23.0 (F-033-T08, F-033-T11): the future zone's days, nights and owner marks left the river (they
          // move to the calendar beside it, F-181-T13).
          // B-352-T02: bx-river's own Zoom and Now row is left out (its `tools` input); the River's toolbar holds them.
          assert.equal(await evaluate(`${river}.querySelectorAll('.bx-rv-day, .bx-rv-night, .bx-rv-mark').length`), 0);
          assert.equal(await evaluate(`${river}.querySelectorAll('.bx-rv-tools, .bx-rv-nowbtn').length`), 0);
          const nowButton = `document.querySelector('[data-testid="rv-now"]')`;
          // F-238-T09 (owner 2026-12-22): the choice sits on the list it regroups, Day first; the top bar has no Zoom.
          const groups = `${river}.querySelector('bx-river .bx-rv-group')`;
          assert.equal(await evaluate(`${groups}.getAttribute('aria-label')`), words.groupBy);
          assert.deepEqual(
            await evaluate(`[...${groups}.querySelectorAll('button')].map((b) => b.textContent.trim())`),
            words.groups,
          );
          assert.equal(
            await evaluate(`${groups}.querySelector('[aria-pressed="true"]').textContent.trim()`),
            words.groups[0],
          );
          assert.equal(await evaluate(`document.querySelectorAll('[data-testid="rv-tools"] select').length`), 0);
          // F-238-T07: the River opens compact, one box per step under the bar; Stack all opens every card.
          assert.equal(await evaluate(`${river}.querySelectorAll('.bx-bb-stack').length`), 0, 'compact at first');
          assert.equal(
            await evaluate(`${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-steps li').length`),
            10,
          );
          assert.ok(await evaluate(`!!${river}.querySelector('[data-batch-id="q1-b1"] bx-meter')`), 'the bar stays');
          await stackAll({ evaluate, until });
          // F-181-T18: after a scroll away from the now line, the Now button brings it back into view.
          const area = `${river}.querySelector('bx-river .bx-rv-scroll')`;
          // B-352-T03: the now line is first scrolled out of view and asserted so, then Now brings it back; with a Now
          // that does nothing the last wait fails.
          const nowInView = `(() => { const a = ${area}.getBoundingClientRect(), n = ${river}.querySelector('.bx-rv-now').getBoundingClientRect(); return n.top >= a.top && n.bottom <= a.bottom; })()`;
          await evaluate(`${area}.scrollTop = ${area}.scrollHeight`);
          await until(`!${nowInView}`, 5000);
          assert.equal(await evaluate(nowInView), false, 'the now line is out of view before Now is pressed');
          assert.match(await evaluate(`${nowButton}.textContent.trim()`), words.toNow);
          await evaluate(`${nowButton}.click()`);
          await until(nowInView, 5000);
          await evaluate(`${area}.scrollTop = 0`);

          // B-338 (owner 2026-12-12, ten › marks and no step on every batch card): each band lists its open steps as
          // step cards (project, ID, title), never a bare row of icons; its done steps are counted on its meter line.
          // The Steps toggle on a queue head folds that queue's batches to their count; kept on this device.
          // 🧱 Bricks 0.34.0 (F-033-T26, NERV:F-181-T33's approved mock): a stacked band folds its done steps;
          // F-181-T63 (owner 2026-12-26, "remove the +n more"): every open step is a card of one list, with no fold after.
          const cards = (b) =>
            `[...${river}.querySelectorAll('[data-batch-id="${b}"] .bx-bb-stack bx-step-card')].map((c) => c.textContent.replace(/\\s+/g, ' ').trim())`;
          // F-181-T41: the done steps fold first, then the open cards.
          const open = (b) =>
            `[...${river}.querySelectorAll('[data-batch-id="${b}"] .bx-bb-stack > bx-step-card')].map((c) => c.textContent.replace(/\\s+/g, ' ').trim())`;
          await until(
            `${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-stack > bx-step-card').length === 9`,
            5000,
          );
          assert.equal(
            await evaluate(`${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-stack > bx-step-card').length`),
            9,
            'every open step as a card',
          );
          assert.equal(
            await evaluate(
              `[...${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-stack > bx-step-card')].at(-1).nextElementSibling === null`,
            ),
            true,
            'no fold after the open cards',
          );
          assert.equal(await evaluate(`${river}.querySelectorAll('.bx-bb-steps').length`), 0, 'no bare icon row');
          const q1 = await evaluate(open('q1-b1'));
          assert.match(q1[0], /Alpha:F-001-T02/);
          assert.match(q1[0], /Invented step 2\b/);
          assert.ok(
            q1.some((c) => /Invented step 3\b/.test(c) && c.includes(words.cardNow)),
            `the claimed step says it runs: ${JSON.stringify(q1)}`,
          );
          assert.equal((await evaluate(cards('q1-b2'))).length, 3, 'the queued batch lists its steps too');
          // F-238-T07 (compact-1440.png, owner "add button each card"): a band's Stack toggle folds that batch alone.
          const toggle = (b) => `${river}.querySelector('[data-batch-id="${b}"] .bx-bb-stack-toggle')`;
          const all = `document.querySelector('[data-testid="rv-stack-all"]')`;
          const keptOpen = () =>
            evaluate(`JSON.parse(localStorage.getItem('nerv.river.openCards')).includes('Q-01·1')`);
          assert.equal(await evaluate(`${toggle('q1-b1')}.getAttribute('aria-pressed')`), 'true');
          assert.equal(await keptOpen(), true, 'kept on this device');
          await evaluate(`${toggle('q1-b1')}.click()`);
          await until(`${cards('q1-b1')}.length === 0`, 5000);
          assert.ok((await evaluate(cards('q1-b2'))).length > 0, 'the next batch of the queue stays open');
          assert.match(await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"]').textContent`), words.kept);
          assert.ok((await evaluate(cards('q2-b1'))).length > 0, 'the other queue keeps its steps');
          assert.equal(await keptOpen(), false, 'kept on this device');
          assert.equal(
            await evaluate(`${all}.getAttribute('aria-pressed')`),
            'false',
            'Stack all: not every card is open',
          );
          assert.equal(await evaluate(`${all}.textContent.trim()`), words.stackAll);
          await evaluate(`${all}.click()`);
          await until(`${toggle('q1-b1')}?.getAttribute('aria-pressed') === 'true'`, 5000);
          assert.equal(await keptOpen(), true);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe, every queue with its steps');
          await evaluate(`${all}.click()`);
          await until(`${cards('q1-b1')}.length === 0 && ${cards('q2-b1')}.length === 0`, 5000);
          assert.equal((await evaluate(cards('q2-b1'))).length, 0, 'every queue folded');
          await evaluate(`${all}.click()`);
          await until(`${toggle('q2-b1')}?.getAttribute('aria-pressed') === 'true'`, 5000);

          // F-181-T24: a stacked band's step card opens that step's task panel (🧱 Bricks:B-041 passes its click on); an
          // open card, since 🧱 Bricks 0.34.0 folds a queued band's cards (F-033-T26).
          const stacked = `[...${river}.querySelectorAll('[data-batch-id="q1-b1"] .bx-bb-stack > bx-step-card')].at(-1)`;
          const stackedId = await evaluate(`${stacked}.querySelector('button').innerText.match(/F-\\d+-T\\d+/)[0]`);
          await evaluate(`${stacked}.querySelector('button').click()`);
          await until(
            `document.querySelector('[data-testid="wg-detail-head"]')?.innerText.includes(${JSON.stringify(stackedId)})`,
            10000,
          );

          // F-181-T07: the running batch's steps: the done one says so, the claimed one is marked running with its claim.
          await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"] button').click()`);
          await until(`!!document.querySelector('[data-testid="rv-panel"]')`, 5000);
          // F-181-T10: the batch opens in the one group panel (🧱 Bricks bx-group-panel), its kind in words.
          assert.match(await evaluate(`document.querySelector('[data-testid="rv-panel"]').innerText`), words.batch);
          assert.match(
            await evaluate(`document.querySelector('[data-testid="rv-panel"]').innerText`),
            new RegExp(`${words.since} ${today}`),
          );
          const rows = `[...document.querySelectorAll('[data-testid="rv-panel"] bx-step-card')].map((c) => c.innerText)`;
          const active = (await evaluate(rows)).filter((r) => r.includes(words.running));
          assert.equal(active.length, 1, JSON.stringify(active));
          assert.match(active[0], /Invented step 3\b/);
          assert.match(active[0], words.claimed);
          assert.ok(active[0].includes(words.running), active[0]);
          assert.match((await evaluate(rows))[0], words.doneStep);

          // A batch click opens its steps; a step opens the task panel.
          await evaluate(`${river}.querySelector('[data-batch-id="q1-b2"] button').click()`);
          await until(`!!document.querySelector('[data-testid="rv-panel"]')`, 5000);
          const panel = await evaluate(`document.querySelector('[data-testid="rv-panel"]').innerText`);
          assert.match(panel, /Invented step 21/);
          assert.match(panel, /Invented step 30/);
          // B-295: a step reads as its project's name and its ID (the shared formatter), never the bare repository id.
          assert.match(panel, /Alpha:F-001-T21/);
          assert.doesNotMatch(panel, /alpha:F-001/);
          // F-181-T11: a long batch's panel stays inside the window and scrolls inside itself, its head still; the
          // river scrolls in its own area below the header; reaching the end of either never scrolls the page.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1280,
            height: 600,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"] button').click()`);
          await until(
            `/Invented step 10\\b/.test(document.querySelector('[data-testid="rv-panel"]')?.innerText ?? '')`,
            5000,
          );
          await until(
            `(() => { const p = document.querySelector('[data-testid="rv-panel"]'); p.scrollIntoView({ block: 'start' }); return p.getBoundingClientRect().bottom <= innerHeight + 1; })()`,
            5000,
          ).catch(() => {});
          const fit = await evaluate(`(() => {
            const p = document.querySelector('[data-testid="rv-panel"]');
            p.scrollIntoView({ block: 'start' });
            const list = p.querySelector('.bx-gp-steps');
            const head = p.querySelector('.bx-gp-head');
            const top = head.getBoundingClientRect().top;
            list.scrollTop = list.scrollHeight;
            return {
              inside: p.getBoundingClientRect().bottom <= innerHeight + 1,
              scrolls: list.scrollHeight > list.clientHeight + 1 && list.scrollTop > 0,
              headStill: Math.abs(head.getBoundingClientRect().top - top) < 1,
              contained: getComputedStyle(list).overscrollBehaviorY === 'contain',
              // F-181-T23: the panel shares the river's row, so it never ends below the river.
              riverFits:
                p.getBoundingClientRect().bottom <=
                ${river}.querySelector('bx-river').getBoundingClientRect().bottom + 1,
            };
          })()`);
          assert.deepEqual(fit, { inside: true, scrolls: true, headStill: true, contained: true, riverFits: true });
          // Back to the top of the view and the browser fixture's window.
          await evaluate(`document.querySelector('[data-testid="rv-panel"]').closest('.wg-view').scrollTop = 0`);
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
          });
          // F-181-T23 (owner 2026-12-11: the river and the page each drew a vertical scrollbar, side by side): at 1440
          // and 1024 px the river scrolls in its own area and nothing around it scrolls as well.
          const scrolling = `(() => {
            const out = [];
            for (let e = ${river}.querySelector('.bx-rv-scroll'); e; e = e.parentElement) {
              const y = getComputedStyle(e).overflowY;
              if ((e === document.scrollingElement || /auto|scroll/.test(y)) && e.scrollHeight > e.clientHeight + 1)
                out.push(e.classList[0] ?? e.tagName);
            }
            return out;
          })()`;
          // F-181-T23 (CI run 48952561118 at 1024 × 768): the max height bounds bx-river's scroll area, under its own
          // tools line, so the room is measured from that area's top. Beside the river, first the long batch's panel
          // (q1-b1, open from above), then the plan column. F-181-T35 (the mock): the River draws no side column.
          assert.equal(await evaluate(`!!document.querySelector('[data-testid="wg-side-toggle"]')`), false);
          const oneScrollArea = async (column) => {
            for (const [width, height] of [
              [1440, 900],
              [1024, 768],
            ]) {
              await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
              await until(`${scrolling}.join() === 'bx-rv-scroll'`, 5000).catch(() => {});
              assert.deepEqual(
                await evaluate(scrolling),
                ['bx-rv-scroll'],
                `${width} × ${height} px, ${column}: one vertical scroll area`,
              );
            }
          };
          // CI run 48958023251: Linux's wider font wrapped the Italian lines more and the view scrolled again. A wider
          // letter spacing stands in for any language or font that wraps more, so the case holds on every platform.
          const wideText = `document.head.insertAdjacentHTML('beforeend', '<style id="rv-wide">*{letter-spacing:0.12em!important}</style>')`;
          await oneScrollArea('batch panel');
          await evaluate(wideText);
          await oneScrollArea('batch panel, wide text');
          await evaluate(`document.getElementById('rv-wide').remove()`);
          await evaluate(
            `document.querySelector('[data-testid="rv-panel"] button').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          );
          await until(`!!document.querySelector('[data-testid="rv-plan"] bx-calendar')`, 5000);
          await oneScrollArea('plan column');
          await evaluate(wideText);
          await oneScrollArea('plan column, wide text');
          await evaluate(`document.getElementById('rv-wide').remove()`);
          await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"] button').click()`);
          await until(`!!document.querySelector('[data-testid="rv-panel"]')`, 5000);
          // B-345-T01: at 1024 px the river beside the panel is narrower than a phone, so bx-river draws one queue in
          // tabs. A late frame redrew it in columns only after the panel below closed, and the band that took the focus
          // back was replaced: the resize is held back here (released when the panel closes) so that happens every run.
          await evaluate('window.holdResize(3000)');
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
          });
          // B-345-T01: wider again, the river is drawn in columns before the next step.
          await until(`!${river}.querySelector('bx-tabs')`, 5000);
          // F-181-T09: a searched step opens the batch that will hold it and says the work before it.
          const search = (q) =>
            evaluate(
              `(() => { const i = document.querySelector('[data-testid="rv-search"]'); i.value = '${q}'; i.dispatchEvent(new Event('input')); i.form.requestSubmit(); })()`,
            );
          await search('F-001-T21');
          await until(`/T21/.test(document.querySelector('[data-testid="rv-found"]')?.textContent ?? '')`, 5000);
          assert.match(
            await evaluate(`document.querySelector('[data-testid="rv-found"]').textContent.trim()`),
            words.found,
          );
          assert.match(await evaluate(`document.querySelector('[data-testid="rv-panel"]').innerText`), /Q-01·2/);
          await search('F-001-T99');
          await until(`/T99/.test(document.querySelector('[data-testid="rv-found"]').textContent)`, 5000);
          assert.equal(
            await evaluate(`document.querySelector('[data-testid="rv-found"]').textContent.trim()`),
            words.missing,
          );
          // F-181-T25 (owner 2026-12-11, "close batch panel once i click out"): Escape and a click outside the batch
          // panel close it and give the focus back to the batch that opened it; another batch's click switches it.
          const panelText = `document.querySelector('[data-testid="rv-panel"]')?.innerText ?? ''`;
          const band = (b) => `${river}.querySelector('[data-batch-id="${b}"] button')`;
          await evaluate(`${band('q1-b2')}.focus()`);
          await evaluate(
            `document.querySelector('[data-testid="rv-panel"] button').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
          );
          await until(`!document.querySelector('[data-testid="rv-panel"]')`, 5000);
          await evaluate('window.releaseResize()');
          assert.equal(await evaluate(`document.activeElement === ${band('q1-b2')}`), true, 'focus back on the batch');
          await evaluate(`${band('q1-b2')}.click()`);
          await until(`/Q-01·2/.test(${panelText})`, 5000);
          await evaluate(`${band('q1-b1')}.click()`);
          await until(`/Q-01·1/.test(${panelText})`, 5000);
          await evaluate(`document.querySelector('[data-testid="rv-tools"]').click()`);
          await until(`!document.querySelector('[data-testid="rv-panel"]')`, 5000);
          await evaluate(`${band('q1-b2')}.click()`);
          await until(`/Q-01·2/.test(${panelText})`, 5000);
          await evaluate(`${river}.querySelector('bx-river').click()`);
          await until(`!document.querySelector('[data-testid="rv-panel"]')`, 5000);
          await evaluate(`${band('q1-b2')}.click()`);
          await until(`/Q-01·2/.test(${panelText})`, 5000);
          // The end of a pan (a press moved more than 5 px) and a click while the task panel holds the page leave the
          // panel open.
          const empty = `${river}.querySelector('bx-river')`;
          const pointer = (type, x) =>
            evaluate(
              `${empty}.dispatchEvent(new PointerEvent('${type}', { bubbles: true, clientX: ${x}, clientY: 10 }))`,
            );
          const clickAt = (x) =>
            evaluate(`${empty}.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: ${x}, clientY: 10 }))`);
          const stillOpen = async () => {
            await new Promise((r) => setTimeout(r, 300));
            return evaluate(`/Q-01·2/.test(${panelText})`);
          };
          await pointer('pointerdown', 10);
          await clickAt(40);
          assert.equal(await stillOpen(), true, 'a pan of the river leaves the panel open');
          await evaluate(`document.documentElement.classList.add('wg-sheet-open')`);
          await evaluate(`${empty}.click()`);
          assert.equal(await stillOpen(), true, 'the task panel holds the page: the panel stays');
          await evaluate(`document.documentElement.classList.remove('wg-sheet-open')`);
          // A press the browser cancels (it took the gesture) is no pan: the next click, here one from the keyboard at
          // 0,0, closes the panel.
          await pointer('pointerdown', 10);
          await pointer('pointercancel', 10);
          await clickAt(0);
          await until(`!document.querySelector('[data-testid="rv-panel"]')`, 5000);
          await evaluate(`${band('q1-b2')}.click()`);
          await until(`/Q-01·2/.test(${panelText})`, 5000);

          // F-181-T09: the what-if queue switch re-plans the river and is the Timeline's setting. F-181-T17: it sits in the
          // Run block on top of the plan column, which the batch panel takes the place of: close the panel first.
          await evaluate(`document.querySelector('[data-testid="rv-tools"]').click()`);
          await until(`!!document.querySelector('[data-testid="rv-run"] [data-testid="rv-queues"]')`, 5000);
          // F-181-T38 (the approved mock): the Run row's ⋯ sets the queues in parallel, in place of a select.
          const queues = async (n) => {
            await evaluate(`document.querySelector('[data-testid="rv-queues"] button').click()`);
            await until(`!!document.querySelector('[data-testid="rv-run"] [role="menuitem"]')`, 5000);
            await evaluate(`document.querySelectorAll('[data-testid="rv-run"] [role="menuitem"]')[${n - 1}].click()`);
          };
          await queues(3);
          await until(`${river}.querySelectorAll('.bx-rv-head').length === 3`, 5000);
          for (let i = 0; i < 50 && store.forecastSettings().get().queues !== 3; i++)
            await new Promise((r) => setTimeout(r, 100));
          assert.equal(store.forecastSettings().get().queues, 3, 'saved as the Timeline setting');
          await queues(2);
          await until(`${river}.querySelectorAll('.bx-rv-head').length === 2`, 5000);
          await evaluate(`${band('q1-b2')}.click()`);
          await until(`/Q-01·2/.test(${panelText})`, 5000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(textContrast('nerv-river')), [], 'every river text reads at WCAG AA');
          // B-338: the bands list their steps, so the panel opened above scrolled the view: axe reads it from its top.
          await evaluate(`${river}.scrollIntoView({ block: 'start' })`);
          assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe');

          // F-181-T13: with no batch open, the right column is the plan: the calendar in its day-cell look with the
          // Nights and Me toggles (both on), the picked day's slots under it and Planned, each slot kept or planned in
          // words; a slot opens the group panel there and Back returns.
          await evaluate(
            `document.querySelector('[data-testid="rv-panel"] .bx-gp-head bx-icon-button button').click()`,
          );
          const plan = `document.querySelector('[data-testid="rv-plan"]')`;
          await until(`!!${plan}?.querySelector('bx-calendar .bx-cal-grid.bx-calendar-planner')`, 5000);
          // F-181-T26: the toggles are Bricks switches (bx-toggle), no native toggle buttons.
          assert.deepEqual(
            await evaluate(
              `[...${plan}.querySelectorAll('[data-testid^="rv-plan-show-"]')].map((b) => [b.textContent.trim(), b.querySelector('[role="switch"]')?.getAttribute('aria-checked')])`,
            ),
            [
              [words.nights, 'true'],
              [words.me, 'true'],
            ],
          );
          await until(
            `${plan}.querySelectorAll('[data-cal-night]').length > 0 && ${plan}.querySelectorAll('[data-cal-session]').length > 0`,
            5000,
          );
          await evaluate(`${plan}.querySelector('[data-testid="rv-plan-show-nights"] [role="switch"]').click()`);
          await until(`${plan}.querySelectorAll('[data-cal-night]').length === 0`, 5000);
          assert.ok(await evaluate(`${plan}.querySelectorAll('[data-cal-session]').length > 0`), 'Me stays on');
          await evaluate(`${plan}.querySelector('[data-testid="rv-plan-show-nights"] [role="switch"]').click()`);
          await until(`${plan}.querySelectorAll('[data-cal-night]').length > 0`, 5000);
          // F-181-T26 and B-326 (owner 2026-12-11: "keep calendar always on, scroll only section", "reserve plus zone
          // for the day selected so the queue dont move"; this replaces one cut line per slot with its title): each
          // slot is a bx-step-card row with its whole text, wrapped, nothing cut; the column has a frame like the batch
          // panel's; the calendar stays put while the sections scroll; the day's zone is there before a day is picked.
          const slots = await evaluate(
            `[...${plan}.querySelectorAll('[data-testid="rv-plan-planned"] bx-step-card[data-testid="rv-slot"]')].map((c) => [c.innerText.replace(/\\s+/g, ' '), [...c.querySelectorAll('*')].some((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible')])`,
          );
          assert.ok(slots.length >= 2, JSON.stringify(slots));
          for (const [text, cut] of slots) {
            assert.ok(text.includes(words.slotKept) || text.includes(words.slotPlanned), text);
            assert.equal(cut, false, `nothing cut: ${text}`);
          }
          const frame = await evaluate(
            `(() => { const f = getComputedStyle(${plan}.querySelector('[data-testid="rv-plan-frame"] .bx-card')); return [f.borderTopStyle, parseFloat(f.borderTopLeftRadius) > 0]; })()`,
          );
          // F-181-T38 (the approved mock): the calendar is a Bricks card, today picked on open.
          assert.deepEqual(frame, ['solid', true], "the calendar card's frame");
          assert.doesNotMatch(
            await evaluate(`${plan}.querySelector('[data-testid="rv-plan-day"]').innerText`),
            words.pickDay,
            'today is picked on open',
          );
          const scroller = `${plan}.querySelector('[data-testid="rv-plan-scroll"]')`;
          assert.equal(await evaluate(`getComputedStyle(${scroller}).overflowY`), 'auto', 'the sections scroll');
          assert.equal(
            await evaluate(`${scroller}.contains(${plan}.querySelector('bx-calendar'))`),
            false,
            'the calendar is not in the scrolling part',
          );
          const calTop = `${plan}.querySelector('bx-calendar').getBoundingClientRect().top`;
          const top0 = await evaluate(calTop);
          await evaluate(`${scroller}.scrollTop = ${scroller}.scrollHeight`);
          assert.equal(await evaluate(calTop), top0, 'the calendar stays put while the sections scroll');
          const queuesAt = `[...${river}.querySelectorAll('.bx-rv-head')].map((h) => Math.round(h.getBoundingClientRect().left))`;
          const before = await evaluate(queuesAt);
          // A night on another day than today, which is picked already.
          const nightDay = await evaluate(
            `(() => { const d = new Date(); const today = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); return [...${plan}.querySelectorAll('[data-cal-night]')].map((n) => n.closest('[data-cal-day]').dataset.calDay).find((x) => x !== today); })()`,
          );
          await evaluate(`${plan}.querySelector('[data-cal-day="${nightDay}"] .bx-cal-daybtn').click()`);
          await until(
            `(${plan}.querySelector('[data-testid="rv-plan-day"]')?.innerText ?? '').includes(${JSON.stringify(words.nightWord)})`,
            5000,
          );
          assert.deepEqual(await evaluate(queuesAt), before, 'picking a day moves no queue');
          // F-181-T26 (owner: "once i click a day i cannot deselect"; 🧱 Bricks 0.25.0, B-042): a second click clears it.
          await evaluate(`${plan}.querySelector('[data-cal-day="${nightDay}"] .bx-cal-daybtn').click()`);
          await until(`${plan}.querySelector('[data-testid="rv-plan-day"]').innerText.match(${words.pickDay})`, 5000);
          await evaluate(`${plan}.querySelector('[data-cal-day="${nightDay}"] .bx-cal-daybtn').click()`);
          await until(
            `(${plan}.querySelector('[data-testid="rv-plan-day"]')?.innerText ?? '').includes(${JSON.stringify(words.nightWord)})`,
            5000,
          );
          // The expand control widens the column and narrows it back, kept on this device.
          const width = `${plan}.getBoundingClientRect().width`;
          const narrowW = await evaluate(width);
          const wide = `${plan}.querySelector('[data-testid="rv-plan-wide"] button')`;
          assert.equal(await evaluate(`${wide}.getAttribute('aria-label')`), words.widen);
          await evaluate(`${wide}.click()`);
          await until(`${width} > ${narrowW} + 50`, 5000);
          assert.equal(await evaluate(`localStorage.getItem('nerv.river.planWide')`), 'true');
          await evaluate(`${wide}.click()`);
          await until(`${width} === ${narrowW}`, 5000);
          // F-181-T17: the Run block above leaves the sections less room: axe reads them from the top of their scroll.
          await evaluate(`${plan}.querySelector('[data-testid="rv-plan-scroll"]').scrollTop = 0`);
          assert.deepEqual(
            await evaluate(axeRun('[data-testid="rv-plan"]')),
            { violations: [], undecided: [] },
            'axe on the plan',
          );
          await evaluate(
            `[...${plan}.querySelectorAll('[data-testid="rv-plan-day"] [data-testid="rv-slot"] button')].find((b) => b.innerText.includes(${JSON.stringify(words.nightWord)})).click()`,
          );
          await until(`!!${plan}.querySelector('[data-testid="group-panel"]')`, 5000);
          assert.match(await evaluate(`${plan}.querySelector('[data-testid="group-panel"]').innerText`), words.night);
          // B-325-T01: Back is a text button with an arrow; the X says Close.
          const back = `[...${plan}.querySelectorAll('[data-testid="group-panel"] .bx-gp-actions button')].find((b) => b.innerText.trim() === '← ' + ${JSON.stringify(words.back)})`;
          assert.equal(await evaluate(`!!(${back})`), true);
          await evaluate(`${back}.click()`);
          await until(
            `!!${plan}.querySelector('bx-calendar') && !${plan}.querySelector('[data-testid="group-panel"]')`,
            5000,
          );
          await evaluate(`${river}.querySelector('[data-batch-id="q1-b1"] button').click()`);
          await until(`!!document.querySelector('[data-testid="rv-panel"]')`, 5000);

          await page('Emulation.setDeviceMetricsOverride', {
            width: 390,
            height: 844,
            deviceScaleFactor: 2,
            mobile: true,
          });
          await until(`!!${river}.querySelector('bx-river [role="tablist"]')`, 10000);
          await until(`document.documentElement.scrollWidth <= 391`, 10000);
          assert.deepEqual(await evaluate(AXE), { violations: [], undecided: [] }, 'axe on the phone');
          // F-181-T13: on a phone the plan hides behind a Plan button in the toolbar, which opens it full screen.
          assert.equal(await evaluate(`!!document.querySelector('[data-testid="rv-plan"]')`), false);
          const openPlan = `document.querySelector('[data-testid="rv-plan-open"]')`;
          assert.equal(await evaluate(`${openPlan}.textContent.trim()`), words.plan);
          await evaluate(`${openPlan}.click()`);
          await until(`!!document.querySelector('[data-testid="rv-plan"] bx-calendar')`, 5000);
          assert.deepEqual(
            await evaluate(
              `(() => { const r = document.querySelector('[data-testid="rv-plan"]').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width)]; })()`,
            ),
            [0, 0, 390],
          );
          await evaluate(`document.querySelector('[data-testid="rv-plan-close"]').click()`);
          await until(
            `!document.querySelector('[data-testid="rv-plan"]') && !!document.querySelector('[data-testid="rv-panel"]')`,
            5000,
          );

          await evaluate(`document.querySelector('[data-testid="rv-panel"] bx-step-card button').click()`);
          await until(`!!document.querySelector('[data-testid="wg-detail"]')`, 10000);

          // F-181-T10: the Timeline's calendar opens the same panel for a night run and for an owner session; a row
          // opens the task panel there too.
          await page('Emulation.setDeviceMetricsOverride', {
            width: 1440,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: false,
          });
          // B-381: the River keeps the view picker, which picks the Timeline.
          await evaluate(`${button('wg-view-timeline')}.click()`);
          await until(`!!document.querySelector('nerv-timeline bx-calendar [data-cal-night] button')`, 10000);
          await evaluate(`document.querySelector('nerv-timeline bx-calendar [data-cal-night] button').click()`);
          await until(`!!document.querySelector('nerv-timeline [data-testid="group-panel"]')`, 5000);
          const night = await evaluate(`document.querySelector('nerv-timeline [data-testid="group-panel"]').innerText`);
          assert.match(night, words.night);
          assert.match(night, /Alpha:F-001-T\d\d/);
          await until(`!!document.querySelector('nerv-timeline bx-calendar [data-cal-session] button')`, 10000);
          await evaluate(`document.querySelector('nerv-timeline bx-calendar [data-cal-session] button').click()`);
          await until(
            `document.querySelector('nerv-timeline [data-testid="group-panel"]').innerText.includes(${JSON.stringify(words.session)})`,
            5000,
          );
          assert.match(
            await evaluate(`document.querySelector('nerv-timeline [data-testid="group-panel"]').innerText`),
            /Invented owner check/,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(
            await evaluate(axeRun('nerv-timeline [data-testid="group-panel"]')),
            { violations: [], undecided: [] },
            'axe on the calendar group panel',
          );
          await evaluate(
            `document.querySelector('nerv-timeline [data-testid="group-panel"] bx-step-card button').click()`,
          );
          await until(`!!document.querySelector('[data-testid="wg-detail"]')`, 10000);
          // F-181-T13: the Timeline's calendar keeps its hour grid, with a switch to the day-cell look.
          assert.equal(
            await evaluate(`!!document.querySelector('nerv-timeline bx-calendar .bx-cal-grid.bx-calendar-planner')`),
            false,
          );
          const planner = `document.querySelector('[data-testid="tl-planner"]')`;
          assert.equal(await evaluate(`${planner}.closest('label').textContent.trim()`), words.planner);
          await evaluate(`${planner}.click()`);
          await until(
            `!!document.querySelector('nerv-timeline bx-calendar .bx-cal-grid.bx-calendar-planner [data-cal-night]')`,
            5000,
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
