// @ts-check
// F-216-T09: every coding job in a list at /coding/jobs in Chrome (run `npm run build` first), in English and Italian: a
// table with search, filters that stand in the address, older jobs, and the way to a job's page; one card a job at 390 px;
// axe clean. Invented jobs only. With JOBS_LIST_SHOTS=<folder> it keeps a picture of each, to lay beside
// docs/design/F-216/jobs-list-1440.png and jobs-list-390.png.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const SHOTS = process.env.JOBS_LIST_SHOTS;
const NO_FINDINGS = { violations: [], undecided: [] };
const WHY = 'The build stops on a type error, and two tests fail.';
const WORDS = {
  en: {
    counts: '57 jobs · 1 running · 50 shown',
    all: '57 jobs · 1 running · 57 shown',
    claude: '54 jobs · 1 running · 50 shown',
    refused: 'The jobs cannot be read now. NERV keeps trying.',
    one: '1 job · 0 running · 1 shown',
    results: ['Running', 'Failed', 'Finished', 'Finished', 'Stopped', 'No changes'],
    failed: ['Week numbers in the calendar', 'claude-sdk · sonnet', '14 min', 'none', '2 failed', '412k', '$0.84'],
    old: ['not kept', 'not kept', 'not kept', 'not kept'],
    prs: ['#702 merged', '#8990 merged'],
    costs: ['subscription', '$0.84', 'subscription', 'subscription', 'local model', 'subscription'],
    none: 'No coding job matches these filters.',
    card: `🧱 Bricks F-901-T04 Failed Week numbers in the calendar`,
    cardEnd: `14 min 412k tokens · $0.84 ${WHY}`,
    filters: ['Search', 'Project', 'Agent', 'State', 'Started by', 'Period'],
  },
  it: {
    counts: '57 lavori · 1 in corso · 50 mostrati',
    all: '57 lavori · 1 in corso · 57 mostrati',
    claude: '54 lavori · 1 in corso · 50 mostrati',
    refused: 'I lavori non si leggono ora. NERV continua a provare.',
    one: '1 lavoro · 0 in corso · 1 mostrato',
    results: ['In corso', 'Fallito', 'Finito', 'Finito', 'Fermato', 'Nessuna modifica'],
    failed: ['Week numbers in the calendar', 'claude-sdk · sonnet', '14 min', 'nessuna', '2 falliti', '412k', '$0.84'],
    old: ['non salvato', 'non salvato', 'non salvato', 'non salvato'],
    prs: ['#702 unita', '#8990 unita'],
    costs: ['abbonamento', '$0.84', 'abbonamento', 'abbonamento', 'modello locale', 'abbonamento'],
    none: 'Nessun lavoro di codice corrisponde a questi filtri.',
    card: `🧱 Bricks F-901-T04 Fallito Week numbers in the calendar`,
    cardEnd: `14 min 412k token · $0.84 ${WHY}`,
    filters: ['Cerca', 'Progetto', 'Agente', 'Stato', 'Avviato da', 'Periodo'],
  },
};

const OLD_TITLE = 'Choose a sound for each reminder';
const MIN = 60_000;
/** The jobs of the drawing, newest first; `ago` in minutes. */
const JOBS = [
  [
    'bricks',
    'F-901-T04',
    'Week numbers in the calendar',
    'claude-sdk',
    'sonnet',
    50,
    14,
    'failed',
    null,
    [12, 2],
    412_300,
    0.84,
  ],
  [
    'coordinator',
    'F-902-T01',
    'The index names each project once',
    'codex',
    'gpt-5',
    140,
    31,
    'finished',
    702,
    [88, 0],
    188_000,
    0,
  ],
  [
    'nerv',
    'B-903-T02',
    'A paused queue says why in the header',
    'claude',
    'sonnet',
    640,
    18,
    'finished',
    8990,
    [212, 0],
    120_000,
    0,
  ],
  [
    'gauntlet',
    'F-904-T03',
    'Italian cases for the calendar pack',
    'opencode',
    'qwen3',
    780,
    6,
    'stopped',
    null,
    null,
    35_000,
    0,
  ],
  [
    'fpvbuddy',
    'F-905-T01',
    'Battery packs sorted by last flight',
    'claude',
    'opus',
    910,
    27,
    'no-changes',
    null,
    [40, 0],
    64_000,
    0,
  ],
];

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`every coding job is in a list with search and filters (${language})`, { timeout: 240000 }, async () => {
    const W = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-jobs-list-'));
    const web = join(root, 'web');
    cpSync(resolve('dist/web/browser'), web, { recursive: true });
    const repo = join(root, 'nerv');
    mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
    writeFileSync(
      join(repo, 'docs/work/tasks/F-900-T02.json'),
      JSON.stringify({ title: 'Sort the reminders by due day' }),
    );
    const git = (...args) =>
      execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args]);
    writeFileSync(join(repo, 'docs/work/tasks/F-890-T01.json'), JSON.stringify({ title: OLD_TITLE }));
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-qm', 'a');
    const store = new Store(join(root, 'nerv.db'), undefined, { home: root });
    const put = store.db.prepare(
      'INSERT INTO coding_runs(run_id, job_id, repo_id, agent, model, billing, step_id, title, queue, started, ended, state, result, ' +
        'older, detail, tokens, cost_usd, tests_passed, tests_failed, pr) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const at = (ago) => new Date(Date.now() - ago * MIN).toISOString();
    JOBS.forEach(([project, step, title, agent, model, ago, took, result, pr, tests, tokens, cost]) => {
      const id = `${String(step).toLowerCase()}-ab12cd34`;
      const state = result === 'failed' ? 'failed' : result === 'stopped' ? 'cancelled' : 'completed';
      const billing = agent === 'claude-sdk' ? 'api-credit' : null;
      const why = result === 'failed' ? WHY : null;
      const [passed, failed] = /** @type {any} */ (tests ?? [null, null]);
      const queue = result === 'failed' ? 2 : null;
      put.run(
        .../** @type {any[]} */ ([
          id,
          id,
          project,
          agent,
          model,
          billing,
          step,
          title,
          queue,
          at(ago),
          at(Number(ago) - Number(took)),
        ]),
        .../** @type {any[]} */ ([state, result, 0, why, tokens, cost || null, passed, failed, pr]),
      );
    });
    // NERV opened both PRs and its poller has since seen them merged.
    for (const [step, name] of [
      ['f-902-t01', 'coordinator/pull/702'],
      ['b-903-t02', 'nerv/pull/8990'],
    ]) {
      const url = `https://github.com/example/${name}`;
      store.db.prepare('UPDATE coding_runs SET pr_url = ? WHERE run_id = ?').run(url, `${step}-ab12cd34`);
      store.watchPr(url);
      store.prThreads.record(`example/${name.replace('/pull/', '#')}`, {
        state: 'MERGED',
        mergeable: 'UNKNOWN',
        reviewDecision: '',
        statusCheckRollup: [],
      });
    }
    // Jobs from before NERV kept a history, over a week old: more than one page of them.
    for (let i = 0; i < 51; i++) {
      const id = `f-890-t01-${String(i).padStart(8, '0')}`;
      const ago = 9 * 24 * 60 + i * 60;
      put.run(
        id,
        id,
        'nerv',
        'claude',
        'sonnet',
        null,
        'F-890-T01',
        null,
        null,
        at(ago),
        at(ago - 12),
        'completed',
        'finished',
        1,
        null,
        null,
        null,
        null,
        null,
        null,
      );
    }
    let finish = () => {};
    const finished = new Promise((done) => (finish = () => done(undefined)));
    store.codingJobs = new CodingJobs({
      db: store.db,
      allowlist: () => [{ id: 'nerv', localPath: repo, defaultBranch: 'main' }],
      runnerFor: () => async (_w, _p, _s, _out, onMessage) => {
        onMessage?.({
          type: 'assistant',
          message: { id: 'm1', content: [], usage: { input_tokens: 40_000, output_tokens: 1_000 } },
        });
        await finished;
        return { testPassed: true, testSummary: 'All good.', tokens: 1000, costUsd: 0 };
      },
      notify: () => {},
    });
    const icons = { nerv: '𖣂', bricks: '🧱', coordinator: '🚦', gauntlet: '🤖', fpvbuddy: '🚁' };
    const graph = { repos: Object.entries(icons).map(([id, emoji]) => ({ id, emoji, label: id })) };
    Object.assign(store, { liveIndexGraph: () => ({ state: 'ready', graph }), codingJobView: () => undefined });
    // The service as the test needs it for a moment: one that cannot read its jobs.
    let refuse = false;
    const runs = store.codingRuns;
    store.codingRuns = async (query) => {
      if (refuse) throw new Error('invented');
      return runs.call(store, query);
    };
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: web, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    try {
      const running = store.codingJobs.start(
        /** @type {any} */ ({ repoId: 'nerv', agent: 'claude', model: 'opus', prompt: 'p', stepId: 'F-900-T02' }),
        store.ledger.openSortie('owner', 'x', 'trusted'),
      ).jobId;
      const text = (sel) =>
        `(document.querySelector(${JSON.stringify(sel)})?.innerText ?? '').replace(/\\s+/g, ' ').trim()`;
      const cells = `[...document.querySelectorAll('nerv-jobs-list tbody tr')].map((r) => [...r.cells].map((c) => (c.querySelector('.bx-data-table-text-cell')?.childNodes ? [...c.querySelector('.bx-data-table-text-cell').childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join('') : c.innerText).replace(/\\s+/g, ' ').trim()))`;
      const counts = text('[data-testid="jl-counts"]');
      /** Chooses in a filter of the bar, by its place. */
      const choose = (i, value) =>
        `(() => { const f = document.querySelectorAll('nerv-jobs-list bx-form-field')[${i}].querySelector('input, select'); f.value = ${JSON.stringify(value)}; for (const e of ['input', 'change']) f.dispatchEvent(new Event(e, { bubbles: true })); })()`;
      await browser(async ({ page, evaluate, until, errors }) => {
        for (const width of [1440, 390]) {
          const wide = width === 1440;
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: wide ? 900 : 844,
            deviceScaleFactor: 2,
            mobile: !wide,
          });
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          let code = `#code=${login.code}`;
          const open = async (query = '') => {
            await page('Page.navigate', { url: 'about:blank' });
            await page('Page.navigate', { url: `${origin}/coding/jobs${query}${code}` });
            code = '';
          };
          const check = async (name) => {
            assert.ok(
              await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
              `no sideways scroll at ${width} px: ${name}`,
            );
            await evaluate(AXE_SOURCE);
            assert.deepEqual(await evaluate(axeRun('nerv-jobs-list')), NO_FINDINGS, `axe at ${width} px: ${name}`);
            if (!SHOTS) return;
            mkdirSync(SHOTS, { recursive: true });
            const { cssContentSize: size } = await page('Page.getLayoutMetrics');
            const shot = await page('Page.captureScreenshot', {
              format: 'png',
              captureBeyondViewport: true,
              clip: { x: 0, y: 0, width, height: Math.min(size.height, 1400), scale: 1 },
            });
            writeFileSync(join(SHOTS, `built-${name}-${width}-${language}.png`), Buffer.from(shot.data, 'base64'));
          };

          await open();
          await until(`${counts} === ${JSON.stringify(W.counts)}`, 60000);
          const card = (step) => `li[data-job="${step}-ab12cd34"]`;
          if (wide) {
            await until(`${cells}.some((c) => c[0] === '🚁 FPVBuddy F-905-T01')`, 20000);
            const seen = await evaluate(cells);
            assert.deepEqual(
              seen.slice(0, 6).map((c) => c[5]),
              W.results,
            );
            assert.equal(seen[0][0], '𖣂 NERV F-900-T02');
            assert.equal(seen[0][1], 'Sort the reminders by due day');
            assert.equal(seen[1][0], '🧱 Bricks F-901-T04');
            assert.deepEqual([...seen[1].slice(1, 3), seen[1][4], ...seen[1].slice(6)], W.failed);
            assert.deepEqual(seen[6].slice(6), W.old);
            assert.equal(seen[6][1], OLD_TITLE);
            assert.deepEqual([seen[2][6], seen[3][6]], W.prs);
            assert.deepEqual(
              seen.slice(0, 6).map((c) => c[9]),
              W.costs,
            );
            // The list reads again by itself: the running job's tokens come.
            await until(`${cells}[0][8] === '41k'`, 20000);
            assert.deepEqual(
              await evaluate(
                `[...document.querySelectorAll('nerv-jobs-list bx-form-field label')].map((l) => l.innerText.trim().split('\\n')[0])`,
              ),
              W.filters,
            );
            // Every cell but the title stays on one line, and nothing scrolls sideways in the table.
            assert.ok(
              await evaluate(
                `(() => { const s = document.querySelector('.bx-data-table-scroll'); return s.scrollWidth <= s.clientWidth; })()`,
              ),
              'the table fits',
            );
            // The reason shows on keyboard focus.
            await evaluate(`document.querySelector('nerv-jobs-list .bx-data-table-text-cell[tabindex]').focus()`);
            await until(`${text('nerv-jobs-list .bx-data-table-tip')} === ${JSON.stringify(WHY)}`, 5000);
            await evaluate(`document.activeElement.blur()`);
          } else {
            await until(`${text(card('f-901-t04'))}.startsWith(${JSON.stringify(W.card)})`, 20000);
            const said = await evaluate(text(card('f-901-t04')));
            assert.ok(said.endsWith(W.cardEnd), said);
            assert.equal(await evaluate(`document.querySelectorAll('nerv-jobs-list bx-form-field').length`), 1);
            assert.ok(
              await evaluate(`(() => {
                const [field, button] = ['input', '[data-testid="jl-filters"]'].map((s) => document.querySelector('nerv-jobs-list ' + s).getBoundingClientRect());
                return button.left >= field.right && button.bottom <= field.bottom + 1;
              })()`),
              'Filters stands beside the search',
            );
          }
          await check('jobs-list');

          await evaluate(`document.querySelector('[data-testid="jl-older"] button').click()`);
          await until(`${counts} === ${JSON.stringify(W.all)}`, 20000);
          await until(`!document.querySelector('[data-testid="jl-older"]')`, 5000);

          if (wide) {
            // The first read of another list fails: the next one that works replaces the old list, and adds nothing to it.
            refuse = true;
            await evaluate(choose(2, 'claude'));
            await until(`${text('nerv-jobs-list')}.includes(${JSON.stringify(W.refused)})`, 10000);
            refuse = false;
            await until(`${counts} === ${JSON.stringify(W.claude)}`, 20000);
            assert.deepEqual([...new Set((await evaluate(cells)).map((c) => c[2].split(' ')[0]))], ['claude']);
            await evaluate(choose(2, ''));
            await until(`location.search === '' && ${counts} === ${JSON.stringify(W.counts)}`, 20000);
          }

          // The filters stand in the address: a link keeps them, and the browser's Back does not walk through them.
          await evaluate(choose(0, 'week'));
          await until(`location.search === '?q=week' && ${counts} === ${JSON.stringify(W.one)}`, 20000);
          if (!wide) await evaluate(`document.querySelector('[data-testid="jl-filters"] button').click()`);
          await until(`document.querySelectorAll('nerv-jobs-list bx-form-field').length === 6`, 5000);
          await evaluate(choose(4, 'queue'));
          await evaluate(choose(3, 'failed'));
          await until(`location.search === '?q=week&result=failed&by=queue'`, 5000);
          if (!wide) await check('jobs-list-filters');
          await evaluate(choose(3, 'stopped'));
          await until(`${text('[data-testid="jl-none"]')} === ${JSON.stringify(W.none)}`, 20000);
          await open('?project=gauntlet&period=7');
          await until(`${counts} === ${JSON.stringify(W.one)}`, 30000);
          assert.ok((await evaluate(text('nerv-jobs-list'))).includes('Gauntlet F-904-T03'));

          await open('?q=week');
          await until(`${counts} === ${JSON.stringify(W.one)}`, 30000);
          await evaluate(
            wide
              ? `document.querySelector('nerv-jobs-list tbody button').click()`
              : `document.querySelector('${card('f-901-t04')} a').click()`,
          );
          await until(`location.pathname === '/coding/jobs/f-901-t04-ab12cd34'`, 20000);
          await until(`!!document.querySelector('nerv-job-page nerv-job-panel')`, 20000);
          await evaluate('history.back()');
          await until(`location.search === '?q=week' && ${counts} === ${JSON.stringify(W.one)}`, 20000);
        }
        // /coding keeps the running job and the last few, and leads here.
        await evaluate(`document.querySelector('nerv-jobs-list .head a').click()`);
        await until(`document.querySelectorAll('nerv-coding-jobs-card li[data-job]').length === 5`, 20000);
        assert.ok(await evaluate(`!!document.querySelector('nerv-coding-jobs-card li[data-job="${running}"]')`));
        await evaluate(`document.querySelector('[data-testid="cj-all"]').click()`);
        await until(`!!document.querySelector('nerv-jobs-list')`, 20000);
        assert.deepEqual(errors, []);
      });
    } finally {
      finish();
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
