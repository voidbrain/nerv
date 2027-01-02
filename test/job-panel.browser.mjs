// @ts-check
// F-216-T03: the job panel on /coding in Chrome (run `npm run build` first), in English and Italian: a running claude
// job whose actions come as they happen, with its header, ticks and tabs; a failed one beside it, its problem rows
// open; 1440 and 390 px, axe clean. Invented jobs only. With JOB_PANEL_SHOTS=<folder> it keeps a picture of each, to
// lay beside docs/design/F-216/job-panel-v2-1440.png and -390.png.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { CodingAgentError } from '../src/coding-agent-error.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const NO_FINDINGS = { violations: [], undecided: [] };
const SHOTS = process.env.JOB_PANEL_SHOTS;
const WORDS = {
  en: {
    tabs: ['Actions', 'Changes', 'PR', 'Raw output'],
    state: ['Running', 'Failed'],
    fold: 'read 12 files',
    failed: 'failed 12 passed, 2 failed',
    opened: 'opened #9001',
    sofar: /^claude · opus · started \d\d:\d\d · \d+ (?:s|min) so far$/,
    subscription: 'Claude subscription · 41k tokens so far',
    spent: '$0.84 · 412k tokens · API credit',
    running: 'running',
    refused: 'This job cannot be read now. NERV keeps trying.',
    gone: 'NERV no longer keeps what this job did step by step.',
    sending: 'Sending…',
    waits: 'Waits for your approval card.',
    notTaken: 'Not sent:',
  },
  it: {
    tabs: ['Azioni', 'Modifiche', 'PR', 'Output grezzo'],
    state: ['In corso', 'Fallito'],
    fold: '12 file letti',
    failed: 'falliti 12 superati, 2 falliti',
    opened: 'aperta #9001',
    sofar: /^claude · opus · iniziato \d\d:\d\d · \d+ (?:s|min) finora$/,
    subscription: 'abbonamento Claude · 41k token finora',
    spent: '$0.84 · 412k token · credito API',
    running: 'in corso',
    refused: 'Questo lavoro non si legge ora. NERV continua a provare.',
    gone: 'NERV non conserva più i singoli passi di questo lavoro.',
    sending: 'Invio…',
    waits: 'Aspetta la tua scheda di approvazione.',
    notTaken: 'Non inviato:',
  },
};

let n = 0;
/** One call and its answer, as claude streams them. */
const call = (name, input, output = '', isError = false) => {
  const id = `call-${++n}`;
  return [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error: isError }] },
    },
  ];
};
const say = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const RUNNING = [
  {
    type: 'assistant',
    message: {
      id: 'first',
      usage: { input_tokens: 41_200, output_tokens: 90 },
      content: [{ type: 'text', text: 'I read the reminders list and its tests first.' }],
    },
  },
  ...Array.from({ length: 12 }, (_, i) => call('Read', { file_path: `src/reminders/part-${i + 1}.ts` }, 'x')).flat(),
  ...call('Grep', { pattern: 'dueDay', path: 'src/' }, 'Found 5 files\nsrc/a.ts'),
  ...['src/reminders/sort.ts', 'src/reminders/list.ts', 'test/reminders-sort.test.ts'].flatMap((file_path) =>
    call('Edit', { file_path, old_string: 'a', new_string: 'b' }, 'ok'),
  ),
  ...call('Bash', { command: 'node --test test/reminders-sort.test.ts' }, 'ℹ pass 14\nℹ fail 0'),
  ...call('Bash', { command: 'git commit -m "Sort the reminders by due day"' }, 'ok'),
  ...call(
    'Bash',
    { command: 'gh pr create --title "Sort the reminders by due day" --fill' },
    'https://github.invalid/o/r/pull/9001',
  ),
  ...call('Edit', { file_path: 'docs/reminders.md', old_string: 'a', new_string: 'b' }, 'ok'),
];
const [typecheck, typechecked] = call('Bash', { command: 'npm run typecheck' }, 'ok');
const FAILED = [
  ...Array.from({ length: 4 }, (_, i) => call('Read', { file_path: `src/calendar-${i}.ts` }, 'x')).flat(),
  ...call('Edit', { file_path: 'src/calendar.ts', old_string: 'a', new_string: 'b' }, 'ok'),
  ...call(
    'Bash',
    { command: 'npm test -- calendar' },
    [
      'ℹ pass 12',
      'ℹ fail 2',
      '✖ failing tests:',
      '✖ week 1 starts on the Monday before 4 January (1ms)',
      '  expected 1, got 53',
      '✖ the week column keeps its width at 390 px (1ms)',
      '  expected 28, got 41',
    ].join('\n'),
    true,
  ),
  ...call('Edit', { file_path: 'dates.ts', old_string: 'a', new_string: 'b' }, 'ok'),
  ...call('Bash', { command: 'npm run build' }, 'dates.ts:48:11 - error TS2322\nFound 1 error.', true),
];

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`the job panel shows a job as its actions, live (${language})`, { timeout: 240000 }, async () => {
    const W = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-job-panel-web-'));
    const web = join(root, 'web');
    cpSync(resolve('dist/web/browser'), web, { recursive: true });
    const repos = ['nerv', 'bricks'].map((id) => {
      const localPath = join(root, id);
      mkdirSync(join(localPath, 'docs/work/tasks'), { recursive: true });
      const [step, title] =
        id === 'nerv' ? ['F-900-T02', 'Sort the reminders by due day'] : ['F-901-T04', 'Week numbers in the calendar'];
      writeFileSync(join(localPath, `docs/work/tasks/${step}.json`), JSON.stringify({ title }));
      execFileSync('git', ['init', '-q', '-b', 'main', localPath]);
      execFileSync('git', ['-C', localPath, 'add', '.']);
      execFileSync('git', [
        '-C',
        localPath,
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'user.name=t',
        'commit',
        '-qm',
        'a',
      ]);
      return { id, localPath, defaultBranch: 'main' };
    });
    const store = new Store(join(root, 'nerv.db'), undefined, { home: root });
    /** @type {(m: unknown) => void} */
    let tell = () => {};
    let finish = () => {};
    const finished = new Promise((done) => (finish = () => done(undefined)));
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => repos,
      runnerFor: (agent) => async (_w, _p, _s, onOutput, onMessage) => {
        onOutput?.('invented words\n');
        if (agent === 'claude-sdk') {
          for (const m of FAILED) onMessage?.(m);
          throw new CodingAgentError('The build fails', { tokens: 412_300, costUsd: 0.84 });
        }
        for (const m of RUNNING) onMessage?.(m);
        onMessage?.(typecheck);
        tell = (m) => onMessage?.(m);
        await finished;
        return { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 };
      },
      notify: () => {},
    });
    store.codingJobs = jobs;
    const graph = {
      repos: [
        { id: 'nerv', emoji: '𖣂', label: 'NERV' },
        { id: 'bricks', emoji: '🧱', label: 'Bricks' },
      ],
    };
    Object.assign(store, { liveIndexGraph: () => ({ state: 'ready', graph }), codingJobView: () => undefined });
    const token = 'p'.repeat(32);
    const server = makeServer(store, token, { webRoot: web, language, timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    let running;
    try {
      const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
      const failed = jobs.start(
        { repoId: 'bricks', agent: 'claude-sdk', model: 'claude-sonnet-5-5', prompt: 'p', stepId: 'F-901-T04' },
        sortie,
      );
      await jobs.settled(failed.jobId)?.catch(() => {});
      running = jobs.start(
        { repoId: 'nerv', agent: 'claude', model: 'opus', prompt: 'p', stepId: 'F-900-T02' },
        sortie,
      ).jobId;
      const li = (id) => `li[data-job="${id}"]`;
      const text = (sel) =>
        `(document.querySelector(${JSON.stringify(sel)})?.innerText ?? '').replace(/\\s+/g, ' ').trim()`;
      const rows = (id) =>
        `[...document.querySelectorAll(${JSON.stringify(li(id) + ' .bx-tl-list > bx-timeline-item')})].map((r) => (r.querySelector('summary') ?? r).innerText.replace(/\\s+/g, ' ').trim())`;
      await browser(async ({ page, evaluate, until, errors }) => {
        for (const width of [1440, 390]) {
          await page('Emulation.setDeviceMetricsOverride', {
            width,
            height: width === 390 ? 844 : 900,
            deviceScaleFactor: 2,
            mobile: width === 390,
          });
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: 'about:blank' });
          // The service has eight places to follow a job; with all of them taken the panel says that it cannot read.
          const taken = new AbortController();
          // Kept: Node closes the connection of an answer nobody holds, and its place would be free.
          const held = [];
          if (width === 1440)
            for (let i = 0; i < 8; i++)
              held.push(
                await fetch(`${origin}/api/coding/jobs/${running}/output`, {
                  headers: { authorization: 'Bearer ' + token },
                  signal: taken.signal,
                }),
              );
          await page('Page.navigate', { url: origin + '/coding#code=' + login.code });
          if (width === 1440) {
            await until(`${text(li(running) + ' [data-testid="cj-refused"]')} === ${JSON.stringify(W.refused)}`, 60000);
            assert.equal(held.filter((r) => r.ok).length, 8);
            taken.abort();
            await until(`!document.querySelector('${li(running)} [data-testid="cj-refused"]')`, 15000);
          }
          await until(`${rows(running)}.length >= 9 && ${rows(failed.jobId)}.length >= 5`, 60000);
          await until(`${text(li(running) + ' [role=tab]')} === ${JSON.stringify(W.tabs[0])}`, 10000);
          await until(`${text(li(running) + ' .title')}.startsWith('𖣂')`, 10000);

          // The header: icon, project and step, state, step title, who runs it, what it bills.
          assert.equal(await evaluate(text(li(running) + ' .title')), '𖣂 NERV F-900-T02');
          assert.equal(await evaluate(text(li(running) + ' .state')), W.state[0]);
          assert.equal(await evaluate(text(li(running) + ' .what')), 'Sort the reminders by due day');
          assert.match(await evaluate(text(li(running) + ' .meta')), W.sofar);
          // The count comes with the list's next read.
          await until(`${text(li(running) + ' .meta + .meta')} === ${JSON.stringify(W.subscription)}`, 15000);
          assert.equal(await evaluate(text(li(failed.jobId) + ' .state')), W.state[1]);
          assert.equal(await evaluate(text(li(failed.jobId) + ' .meta + .meta')), W.spent);
          assert.deepEqual(
            await evaluate(
              `[...document.querySelectorAll('${li(running)} [role=tab]')].map((b) => b.innerText.trim())`,
            ),
            W.tabs,
          );
          assert.equal(
            await evaluate(
              `new Set([...document.querySelectorAll('${li(running)} [role=tab]')].map((b) => b.offsetTop)).size`,
            ),
            1,
            'the tabs stand on one line',
          );

          // The rows: runs of one kind folded, results in words, the last one running; problems open, with why.
          const shown = await evaluate(rows(running));
          assert.ok(
            shown.some((r) => r.includes(W.fold)),
            JSON.stringify(shown),
          );
          assert.ok(shown.some((r) => r.includes(W.opened)));
          assert.ok(
            shown.some((r) => r.includes('dueDay in src/ 5 file')),
            JSON.stringify(shown),
          );
          const problems = await evaluate(rows(failed.jobId));
          assert.ok(
            problems.some((r) => r.includes(W.failed)),
            JSON.stringify(problems),
          );
          assert.match(await evaluate(text(li(failed.jobId) + ' .bx-tl-list')), /expected 1, got 53.*Found 1 error/);
          if (width === 1440) assert.ok(shown.at(-1).includes(W.running), shown.at(-1));

          assert.ok(
            await evaluate(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`),
            `no sideways scroll at ${width} px`,
          );
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun('nerv-coding-jobs-card')), NO_FINDINGS, `axe at ${width} px`);
          if (SHOTS) {
            mkdirSync(SHOTS, { recursive: true });
            const { cssContentSize: size } = await page('Page.getLayoutMetrics');
            const shot = await page('Page.captureScreenshot', {
              format: 'png',
              captureBeyondViewport: true,
              clip: { x: 0, y: 0, width, height: size.height, scale: 1 },
            });
            writeFileSync(join(SHOTS, `built-${width}-${language}.png`), Buffer.from(shot.data, 'base64'));
          }

          // A tick leads to its row, on the Actions tab, from the raw output too.
          await evaluate(`document.querySelectorAll('${li(failed.jobId)} [role=tab]')[3].click()`);
          await until(`${text(li(failed.jobId) + ' [data-testid="cj-output"]')}.includes('invented words')`, 5000);
          await evaluate(`document.querySelector('${li(failed.jobId)} bx-timeline-ticks button').click()`);
          await until(
            `document.activeElement?.closest('bx-timeline-item') === document.querySelector('${li(failed.jobId)} bx-timeline-item')`,
            5000,
          );

          if (width === 390) {
            // F-216-T06: a job from before NERV kept its actions says so, and not that they cannot be read.
            const old = li('job-01d01d00');
            store.db.exec(
              "INSERT INTO coding_runs(run_id, job_id, repo_id, agent, started, ended, state, result, older) VALUES('job-01d01d00', 'job-01d01d00', 'nerv', 'claude', '2026-12-01T10:00:00.000Z', '2026-12-01T10:05:00.000Z', 'completed', 'finished', 1)",
            );
            await until(`!!document.querySelector('${old} .toggle button')`, 15000);
            await evaluate(`document.querySelector('${old} .toggle button').click()`);
            await until(`${text(old + ' [role=tabpanel]')} === ${JSON.stringify(W.gone)}`, 10000);
            assert.equal(await evaluate(text(old + ' [role=tab][aria-selected=true]')), W.tabs[0]);
            // It cannot be asked for changes after a restart (F-216-T11), so nothing offers it.
            await evaluate(`document.querySelectorAll('${old} [role=tab]')[2].click()`);
            await until(
              `document.querySelectorAll('${old} [role=tab]')[2].getAttribute('aria-selected') === 'true'`,
              5000,
            );
            assert.equal(
              await evaluate(`document.querySelector('${old} [data-testid=cj-ask-changes]') === null`),
              true,
            );
          }
          if (width === 1440) {
            // The running action ends in its place; a new one comes after it.
            const before = shown.length;
            tell(typechecked);
            tell(say('One more look.'));
            await until(`${rows(running)}.length === ${before + 1}`, 10000);
            const after = await evaluate(rows(running));
            // It went well, so no word stands beside it (docs/design/F-216/job-panel-v2-1440.png).
            assert.match(after.at(-2), /npm run typecheck \d/);
            assert.match(after.at(-1), /One more look\./);

            // The connection breaks and comes back: an opened row stays open, the words and actions stand once.
            const first = `${li(running)} .bx-tl-list details`;
            await evaluate(`document.querySelector('${first} summary').click()`);
            await until(`document.querySelector('${first}').open`, 5000);
            server.closeAllConnections();
            // Not a message: two in a row would fold into one row.
            for (const m of call('Bash', { command: 'git status' }, 'clean')) tell(m);
            await until(`${rows(running)}.at(-1)?.includes('git status')`, 20000);
            assert.equal(await evaluate(`document.querySelector('${first}').open`), true, 'the opened row stays open');
            assert.equal((await evaluate(rows(running))).length, after.length + 1);
            assert.equal(
              await evaluate(`${text(li(running) + ' [data-testid="cj-output"]')}.split('invented words').length`),
              2,
            );
          }

          // An action's answer that arrives after the panel was hidden: one that was taken says nothing any more (the
          // card is on the dashboard), a refusal is there when the panel is opened again, and goes at the next press.
          const note = `${li(running)} [data-testid="cj-act-note"]`;
          const toggle = async (/** @type {boolean} */ open) => {
            await evaluate(`document.querySelector('${li(running)} .toggle button').click()`);
            await until(`document.querySelector('${li(running)} .toggle button').ariaExpanded === '${open}'`, 5000);
          };
          const pressStop = async (/** @type {object} */ answer) => {
            await evaluate(`{
              const ask = window.fetch;
              window.letAnswer = null;
              window.fetch = async (...a) => {
                if (!String(a[0]?.url ?? a[0]).endsWith('/api/actions')) return ask(...a);
                window.fetch = ask;
                await new Promise((done) => (window.letAnswer = done));
                return new Response(${JSON.stringify(JSON.stringify(answer))}, { status: 200, headers: { 'content-type': 'application/json' } });
              };
            }`);
            await evaluate(`document.querySelector('${li(running)} [data-testid="cj-stop"] button').click()`);
            await until(`!!window.letAnswer`, 10000);
          };
          // The words are set before the request goes and show with the page's next render; the answer is held until then.
          const sends = () => until(`${text(note)} === ${JSON.stringify(W.sending)}`, 5000);
          const answered = async () => {
            await evaluate(`window.letAnswer()`);
            // Stop can be pressed again once the answer is in.
            await until(`!document.querySelector('${li(running)} [data-testid="cj-stop"] button').disabled`, 10000);
            await new Promise((done) => setTimeout(done, 300));
          };
          await pressStop({ outcome: 'approval' });
          await sends();
          await toggle(false);
          await toggle(true);
          await answered();
          assert.equal(await evaluate(`!!document.querySelector('${note}')`), false, 'taken: nothing to say here');
          const why = 'An invented reason.';
          await pressStop({ outcome: 'deny', reason: why });
          await toggle(false);
          await evaluate(`window.letAnswer()`);
          await new Promise((done) => setTimeout(done, 300));
          await toggle(true);
          await until(`${text(note)} === ${JSON.stringify(`${W.notTaken} ${why}`)}`, 5000);
          await evaluate(AXE_SOURCE);
          assert.deepEqual(await evaluate(axeRun(note)), NO_FINDINGS, `axe at ${width} px`);
          await toggle(false);
          await toggle(true);
          assert.equal(await evaluate(text(note)), `${W.notTaken} ${why}`, 'until the next press');
          await pressStop({ outcome: 'approval' });
          await sends();
          await answered();
          await until(`${text(note)} === ${JSON.stringify(W.waits)}`, 5000);
        }
        assert.deepEqual(errors, []);
      });
    } finally {
      finish();
      if (running) await jobs.settled(running)?.catch(() => {});
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
