// @ts-check
// F-166-T18 (owner 2026-12-05: "1 accept decline per each finding", then "ok" to one PR per panel), in Chrome (run
// `npm run build` first): a project's panel lists each review's findings, each with Accept, Decline (an optional
// reason) and Inspect (reads the evidence only); "Send N decisions" sends the panel's accepted findings as one new
// record request behind one approval card, then saves the declines; a failing send saves nothing and keeps the choices; an accepted finding shows its PR, a declined one its
// reason; the "to check" count counts undecided findings and a review whose findings are all decided reads ✓.
// Italian and English; axe clean; phone width. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { readHealthAnswer } from '../src/workshop-health.ts';
import { findingKey } from '../src/finding-decisions.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun, svgStill } from './fixtures/axe.mjs';

// F-166-T13: the Summary draws the charts; axe cannot decide their SVG text, which test/work-graph.browser.mjs measures
// with textContrast (F-149-T01).
const CHART_SVG = 'measured by textContrast against the chart background';
const AXE = axeRun('nerv-live-index-card', {
  // F-166-T14: a mark glyph beside its screen-reader word; axe cannot decide symbols, textContrast measures them.
  '[data-testid="li-summary-projects"] .bx-data-table-mark-btn':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  // F-166-T24: the project panel's table of procedures takes the same marks.
  '[data-testid="li-summary-procedures"] .bx-data-table-mark':
    'measured by textContrast in test/workshop-summary.browser.mjs',
  'bx-donut-chart svg': CHART_SVG,
  'bx-stacked-bar-chart svg': CHART_SVG,
  'bx-sunburst-chart svg': CHART_SVG,
});
const NO_FINDINGS = { violations: [], undecided: [] };

const AUDIT = [
  { id: 'A1', text: 'Backups are never restore-tested', evidence: 'docs/audits/2026-12-02-full.md' },
  { id: 'A2', text: 'The README links an old path', evidence: null },
  { id: 'A3', text: 'Two CI jobs are unpinned', evidence: 'https://example.com/ci/run/1' },
  { id: 'A4', text: 'The token review is missing', evidence: 'docs/audits/2026-12-02-full.md' },
];
const MAINTENANCE = [{ id: 'M1', text: 'The receipt is late', evidence: null }];

for (const [language, words] of /** @type {const} */ ([
  [
    'en',
    {
      tab: 'Summary',
      accept: 'Accept',
      decline: 'Decline',
      inspect: 'Inspect',
      declined: 'Declined',
      reason: 'Why (optional)',
      send: 'Send 2 decisions',
      saved: 'Declines saved: 1',
      waiting: /Waiting on your approval/,
      count: (/** @type {number} */ n) => `To check: ${n}`,
      left: (/** @type {number} */ n) => `${n} to check`,
      none: 'No evidence named',
      done: '✓ All decided',
    },
  ],
  [
    'it',
    {
      tab: 'Riepilogo',
      accept: 'Accetta',
      decline: 'Rifiuta',
      inspect: 'Esamina',
      declined: 'Rifiutato',
      reason: 'Perché (facoltativo)',
      send: 'Invia 2 decisioni',
      saved: 'Rifiuti salvati: 1',
      waiting: /In attesa della tua approvazione/,
      count: (/** @type {number} */ n) => `Da controllare: ${n}`,
      left: (/** @type {number} */ n) => `${n} da controllare`,
      none: 'Nessuna prova indicata',
      done: '✓ Tutto deciso',
    },
  ],
])) {
  test(`a review's findings are decided one by one and sent as one PR (${language})`, { timeout: 180000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-findings-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-findings-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: 'alpha:F-001-T01',
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Invented step',
          state: 'available',
          ownerKind: null,
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
          source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: '🅰️', label: 'Alpha' }],
    });
    const run = (/** @type {string} */ result, /** @type {unknown[]} */ findings) => ({
      date: '2026-12-02',
      result,
      skills: null,
      openFindings: null,
      findings,
    });
    const health = readHealthAnswer({
      version: 1,
      projects: [
        {
          repo: 'alpha',
          harnessVersion: '11.1.0',
          lastAudit: '2026-12-02',
          reviews: [
            {
              kind: 'audit',
              last: '2026-12-02',
              days: 7,
              due: '2026-12-09',
              overdue: false,
              result: 'docs/audits/2026-12-02-full.md',
              runs: [run('docs/audits/2026-12-02-full.md', AUDIT)],
            },
            {
              kind: 'maintenance',
              last: '2026-12-02',
              days: 7,
              due: '2026-12-09',
              overdue: false,
              result: 'docs/agents/maintenance-review.json',
              runs: [run('docs/agents/maintenance-review.json', MAINTENANCE)],
            },
          ],
        },
      ],
    });
    /** @type {unknown[]} */
    const proposed = [];
    /** @type {{ tool: string; args: any; request: string }[]} */
    const acted = [];
    const store = new Store(':memory:', undefined, { home });
    Object.assign(store, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      liveIndexAreas: () => ({ state: 'ready', problems: [], areas: [] }),
      liveIndexRunway: () => ({ state: 'ready', runway: [], nothingToDo: [], unknown: [] }),
      liveIndexHealth: () => ({ state: 'ready', ...health }),
      workshopDoc: (/** @type {string} */ repo, /** @type {string} */ file) =>
        repo === 'alpha' && file === 'docs/audits/2026-12-02-full.md'
          ? { state: 'ready', html: '<h1>Invented audit</h1><p>Four findings.</p>' }
          : { state: 'missing', reason: 'no such file' },
      proposeNewRecord: (/** @type {unknown} */ input) => {
        proposed.push(input);
        // the first Send fails (origin moved), the second goes through
        return proposed.length === 1
          ? { ok: false, message: 'origin moved' }
          : { ok: true, id: 'F-002', title: 'docs(F-002): new record from a NERV review finding' };
      },
      act: (/** @type {{ tool: string; args: any; request: string }} */ action) => {
        acted.push(action);
        return { outcome: 'approval', approvalId: 'a1', pattern: 'orange' };
      },
    });
    // decided before: A1 accepted with its PR, A2 declined with a reason, the maintenance finding declined
    const key = (/** @type {{ id: string; text: string; evidence: string | null }} */ f, review = 'audit') =>
      findingKey('alpha', review, f);
    store
      .findingDecisions()
      .accepted('alpha', [{ key: key(AUDIT[0]), review: 'audit' }], 'https://github.com/example/alpha/pull/41');
    store.findingDecisions().decline({
      declines: [
        { key: key(AUDIT[1]), reason: 'fine as is' },
        { key: key(MAINTENANCE[0], 'maintenance'), reason: '' },
      ],
    });
    const token = 's'.repeat(32);
    const server = makeServer(store, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const card = `document.querySelector('[data-testid="li-summary-project"][data-repo="alpha"]')`;
    const finding = (/** @type {string} */ id) =>
      `${card}.querySelector('[data-testid="li-summary-finding"][data-finding="${id}"]')`;
    const button = (/** @type {string} */ id, /** @type {string} */ label) =>
      `[...${finding(id)}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
    const count = `document.querySelector('[data-testid="li-summary-to-check"]')?.textContent.trim()`;
    const marks = `[...${card}.querySelectorAll('[data-testid="li-summary-mark"]')].map((m) => m.textContent.trim())`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const login = await (
          await fetch(origin + '/api/session/codes', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
        ).json();
        await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        await until(`!!document.querySelector('[data-testid="li-tab-summary"]')`, 30000);
        await until(
          `document.querySelector('[data-testid="li-tab-summary"]').textContent.trim() === ${JSON.stringify(words.tab)}`,
          10000,
        );
        await evaluate(`document.querySelector('[data-testid="li-tab-summary"]').click()`);
        const choose = `[...document.querySelectorAll('[data-testid="li-summary-projects"] tbody tr')].find((r) => r.textContent.includes('Alpha'))?.querySelector('button')`;
        await until(`!!${choose}`, 10000);
        await evaluate(`${choose}.click()`);
        await until(`!!${finding('A4')}`, 10000);

        // the count and the marks: two audit findings undecided; the maintenance one decided, so its review reads ✓
        assert.equal(await evaluate(count), words.count(2));
        assert.deepEqual(await evaluate(marks), [words.left(2), words.done]);
        // decided before: the accepted finding shows its PR, the declined one its reason, neither has buttons
        assert.equal(
          await evaluate(
            `${finding('A1')}.querySelector('a[href="https://github.com/example/alpha/pull/41"]')?.textContent.trim()`,
          ),
          '#41',
        );
        assert.match(await evaluate(`${finding('A2')}.textContent`), new RegExp(`${words.declined}: fine as is`));
        for (const id of ['A1', 'A2'])
          assert.equal(await evaluate(`${finding(id)}.querySelectorAll('button').length`), 0);

        // Inspect reads the evidence only: a URL as a link that opens outside, a document opens in the dialog
        assert.equal(await evaluate(`${button('A3', words.inspect)}.getAttribute('aria-expanded')`), 'false');
        await evaluate(`${button('A3', words.inspect)}.click()`);
        await until(`${button('A3', words.inspect)}.getAttribute('aria-expanded') === 'true'`, 5000);
        assert.equal(
          await evaluate(
            `${finding('A3')}.querySelector('[data-testid="li-summary-evidence"] a')?.getAttribute('href')`,
          ),
          'https://example.com/ci/run/1',
        );
        await evaluate(`${button('A4', words.inspect)}.click()`);
        const open = `${finding('A4')}.querySelector('[data-testid="li-summary-evidence"] button')`;
        await until(`!!${open}`, 5000);
        await evaluate(`${open}.click()`);
        const doc = `document.querySelector('dialog[open] [data-testid="li-summary-doc"]')`;
        await until(`!!${doc}?.querySelector('h3')`, 10000);
        assert.equal(
          await evaluate(`document.querySelector('dialog[open] [data-testid="li-summary-evaluate"]')`),
          null,
          'Inspect only reads',
        );
        await evaluate(`document.querySelector('dialog[open] [data-testid="li-summary-doc-close"] button').click()`);
        await until(`!document.querySelector('dialog[open]')`, 10000);
        assert.equal(acted.length, 0, 'nothing proposed by reading');

        // Accept one, Decline the other with a reason: pressed, and Send names how many
        await evaluate(`${button('A3', words.accept)}.click()`);
        await until(`${button('A3', words.accept)}.getAttribute('aria-pressed') === 'true'`, 5000);
        await evaluate(`${button('A4', words.decline)}.click()`);
        const reason = `${finding('A4')}.querySelector('[data-testid="li-summary-finding-reason"] input')`;
        await until(`!!${reason}`, 5000);
        assert.equal(await evaluate(`${reason}.getAttribute('aria-label')`), words.reason);
        await evaluate(
          `(() => { const i = ${reason}; i.value = 'not ours'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        const send = `${card}.querySelector('[data-testid="li-summary-send-decisions"]')`;
        await until(`${send}?.textContent.trim() === ${JSON.stringify(words.send)}`, 5000);
        await evaluate(AXE_SOURCE);
        // F-166-T31: the sticky section bar covers what scrolls under it, which axe cannot measure: the tab's top first.
        await evaluate(
          `(() => { for (let e = document.querySelector('[data-testid="li-summary"]'); e; e = e.parentElement) e.scrollTop = 0; })()`,
        );
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe with decisions made');

        // A failing Send saves nothing and keeps every choice. Bricks' bx-button: the native button inside it.
        const before = store.findingDecisions().list().length;
        await evaluate(`(${send}.querySelector('button') ?? ${send}).click()`);
        await until(`/origin moved/.test(${card}.textContent)`, 10000);
        assert.equal(store.findingDecisions().list().length, before, 'no decline saved');
        assert.equal(acted.length, 0, 'no card');
        assert.equal(await evaluate(`${button('A3', words.accept)}.getAttribute('aria-pressed')`), 'true');
        assert.equal(await evaluate(`${reason}.value`), 'not ours');

        // Send again: the accepted finding one record request behind one approval card, then the decline saved
        await evaluate(`(${send}.querySelector('button') ?? ${send}).click()`);
        await until(`${words.waiting}.test(${finding('A3')}.textContent)`, 10000);
        assert.match(await evaluate(`${finding('A4')}.textContent`), new RegExp(`${words.declined}: not ours`));
        assert.equal(
          await evaluate(`${card}.querySelector('[data-testid="li-summary-declines-saved"]')?.textContent.trim()`),
          words.saved,
        );
        const args = {
          repo: 'alpha',
          findings: [{ key: key(AUDIT[2]), review: 'audit', text: AUDIT[2].text, evidence: AUDIT[2].evidence }],
        };
        assert.deepEqual(proposed, [args, args]);
        assert.equal(acted.length, 1, 'one approval card');
        assert.equal(acted[0].tool, 'solution.new_record_pr');
        assert.deepEqual(acted[0].args, args);
        assert.deepEqual(
          store
            .findingDecisions()
            .list()
            .map((d) => [d.key, d.decision, d.reason])
            .sort(),
          [
            [key(AUDIT[0]), 'accepted', ''],
            [key(AUDIT[1]), 'declined', 'fine as is'],
            [key(AUDIT[3]), 'declined', 'not ours'],
            [key(MAINTENANCE[0], 'maintenance'), 'declined', ''],
          ].sort(),
        );
        // the accepted one counts until its PR exists; the declined one is decided
        await until(`${count} === ${JSON.stringify(words.count(1))}`, 5000);
        assert.equal(await evaluate(`${send}`), null, 'nothing left to send');
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe after sending');

        await page('Emulation.setDeviceMetricsOverride', {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await until(`document.documentElement.scrollWidth <= 391`, 10000);
        await svgStill(evaluate, 'nerv-live-index-card');
        assert.deepEqual(await evaluate(AXE), NO_FINDINGS, 'axe on the phone');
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
