// @ts-check
// F-250-T01 (owner 2026-12-19: "will she follow me, moving from one to other? keeping context?"): one conversation
// with Misato on the Workshop, the Dashboard and the Coding page. The floating chat stays open with its messages from
// page to page, each page and what is selected there go as the About line, the Dashboard's Comms panel is the same
// conversation, and Misato's next turn (the real Runtime, its model scripted) carries the earlier messages. A reload
// shows what she still remembers; New conversation starts fresh. Italian and English, axe, 1440 and 390 px. In Chrome
// (run `npm run build` first). Neutral invented data. NERV_SHOTS=<dir> also writes screenshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { browser } from './fixtures/browser.mjs';
import { AXE_SOURCE, axeRun } from './fixtures/axe.mjs';

const SHOTS = process.env.NERV_SHOTS ?? '';
const STEP = 'alpha:F-001-T01';
const WORDS = {
  en: {
    you: 'You',
    fresh: 'New conversation',
    asks: ['what is this step?', 'and what waits on me?', 'which job is that?'],
  },
  it: { you: 'Tu', fresh: 'Nuova conversazione', asks: ['che passo è questo?', 'e cosa aspetta me?', 'che lavoro è?'] },
};

/** A local model that answers Misato's turns "Answer 1", "Answer 2"… and keeps the prompts it was sent. */
async function model() {
  /** @type {{ request: string, earlier?: { request: string, reply: string }[] }[]} */
  const turns = [];
  /** @type {{ hold?: Promise<void> }} */
  const gate = {};
  const server = createServer((req, res) => {
    let body = '';
    req
      .on('data', (c) => (body += c))
      .on('end', async () => {
        // NERV also asks the model server what it has: only a planning turn carries a request.
        const { messages } = JSON.parse(body || '{}');
        const turn = JSON.parse(/^\{/.test(messages?.at(-1).content ?? '') ? messages.at(-1).content : '{}');
        if (!turn.request) return void res.writeHead(404).end('{}');
        turns.push(turn);
        const content = JSON.stringify({ reply: `Answer ${turns.length}.` });
        await gate.hold;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { turns, gate, url: `http://127.0.0.1:${port}/v1`, close: () => server.close() };
}

for (const language of /** @type {const} */ (['en', 'it'])) {
  test(`one conversation with Misato follows from page to page (${language})`, { timeout: 180000 }, async () => {
    const w = WORDS[language];
    const root = mkdtempSync(join(tmpdir(), 'nerv-follow-web-'));
    const home = mkdtempSync(join(tmpdir(), 'nerv-follow-home-'));
    cpSync(resolve('dist/web/browser'), root, { recursive: true });
    const m = await model();
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        language,
        models: {
          local: { baseUrl: m.url, model: 'gemma4:12b' },
          roles: { misato: { route: 'local', model: 'gemma4:12b' } },
        },
      }),
    );
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home, {
      bambuLaunchLog: join(home, 'bambu-launches.log'),
    });
    const { snapshot, unknown, ...graph } = readWorkGraphAnswer({
      version: 1,
      nodes: [
        {
          id: STEP,
          repo: 'alpha',
          stepId: 'F-001-T01',
          parent: 'F-001',
          kind: 'step',
          title: 'Invented step',
          status: 'planned',
          state: 'available',
          areas: ['core'],
          area: 'core',
          remainingHours: 1,
          dependsOn: [],
          source: { file: 'docs/work/tasks/F-001-T01.json', url: null },
        },
      ],
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const job = {
      jobId: 'job-0002',
      worktreeJob: 'b-001-t02',
      repoId: 'alpha',
      agent: 'claude',
      model: null,
      stepId: 'B-001-T02',
      started: '2026-12-06T10:00:00.000Z',
      state: 'completed',
    };
    const jobs = [job];
    Object.assign(runtime, {
      liveIndexGraph: () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot, unknown, graph }),
      codingJobList: async () => [...jobs],
      codingRuns: async () => ({ runs: [{ ...job, ended: null, result: 'finished' }] }),
    });
    const token = 'f'.repeat(32);
    const server = makeServer(runtime, token, { webRoot: root, language, timeZone: 'Europe/Rome' });
    await runtime.ready();
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
    const chat = `document.querySelector('[data-testid="wc-chat"]')`;
    const said = `[...(${chat}?.querySelectorAll('bx-message') ?? [])].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())`;
    const comms = `[...document.querySelectorAll('nerv-comms-panel bx-message')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())`;
    const about = `(${chat}?.querySelector('.bx-chat-context')?.innerText.replace(/\\s+/g, ' ').trim() ?? '')`;
    const onTop = `(() => { const b = ${chat}.querySelector('bx-composer :is(input, textarea)').getBoundingClientRect(); return !!document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('nerv-workshop-chat'); })()`;
    const apart = `(document.querySelector('.wg-sheet dialog').getBoundingClientRect().left - document.querySelector('.bx-chat-panel').getBoundingClientRect().right)`;
    try {
      await browser(async ({ page, evaluate, until, errors }) => {
        const size = (/** @type {number} */ width) =>
          page('Emulation.setDeviceMetricsOverride', {
            width,
            height: width < 600 ? 844 : 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
        const shots = async (/** @type {string} */ name) => {
          for (const width of SHOTS ? [390, 1440] : []) {
            await size(width);
            await new Promise((done) => setTimeout(done, 600));
            writeFileSync(
              join(SHOTS, `misato-${name}-${language}-${width}.png`),
              Buffer.from((await page('Page.captureScreenshot', { format: 'png' })).data, 'base64'),
            );
          }
        };
        /** Sends as the owner does and waits for the numbered answer. */
        const ask = async (/** @type {string} */ text, /** @type {number} */ n) => {
          await submit(text);
          await until(`${said}.some((l) => l.includes('Answer ${n}.'))`, 30000);
          assert.equal(await evaluate(`${chat}.querySelector('bx-composer :is(input, textarea)').value`), '');
        };
        const submit = async (/** @type {string} */ text) => {
          await until(`!${chat}.querySelector('bx-composer :is(input, textarea)').disabled`, 10000);
          await evaluate(
            `(() => { const b = ${chat}.querySelector('bx-composer :is(input, textarea)'); b.value = ${JSON.stringify(text)}; b.dispatchEvent(new Event('input', { bubbles: true })); })()`,
          );
          await new Promise((done) => setTimeout(done, 100));
          await evaluate(`${chat}.querySelector('bx-composer form').requestSubmit()`);
        };
        /** A finger on the middle of a control: it reaches what is on top there. */
        const tap = async (/** @type {string} */ selector) => {
          await new Promise((done) => setTimeout(done, 300));
          const at = await evaluate(
            `(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`,
          );
          await page('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
          await page('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        const axe = async (/** @type {string} */ where) =>
          assert.deepEqual(await evaluate(axeRun('nerv-workshop-chat')), { violations: [], undecided: [] }, where);

        // The Workshop: a step selected, the chat opened.
        await size(1440);
        const enter = async () => {
          const login = await (
            await fetch(origin + '/api/session/codes', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + token },
            })
          ).json();
          await page('Page.navigate', { url: origin + '/workshop#code=' + login.code });
        };
        await enter();
        await until(`!!document.querySelector('[data-testid="li-tab-graph"]')`, 30000);
        await evaluate(`document.querySelector('[data-testid="li-tab-graph"]').click()`);
        await until(`!!document.querySelector('.wg-node[data-node-id="${STEP}"]')`, 10000);
        await evaluate(`document.querySelector('.wg-node[data-node-id="${STEP}"]').click()`);
        await evaluate(`document.querySelector('nerv-workshop-chat .bx-chat-fab').click()`);
        await until(`${about}.includes(${JSON.stringify(`Workshop · ${STEP}`)})`, 10000);
        await ask(w.asks[0], 1);
        // B-321: the step's panel is open on the same side, and the chat opens beside it: neither covers the other.
        for (const width of [1440, 1024]) {
          await size(width);
          await until(`${apart} >= 0`, 5000);
          assert.ok(await evaluate(onTop), `nothing covers the chat at ${width}`);
        }
        await size(1440);
        assert.equal(m.turns[0].request, `About: Workshop · ${STEP}\n${w.asks[0]}`);
        await evaluate(AXE_SOURCE);
        await shots('workshop');
        await axe('on the Workshop');
        // On a phone the step's panel fills the screen: the chat is still there to ask about it.
        await size(390);
        assert.ok(await evaluate(onTop), 'nothing covers the chat on a phone');
        // A tap closes it there and a tap opens it again, with the step's panel open under it.
        await tap('[data-testid="wc-close"] button');
        await until(`!${chat}`, 5000);
        assert.ok(
          await evaluate(`document.activeElement?.matches('.bx-chat-fab')`),
          'the focus is on the round button',
        );
        await tap('nerv-workshop-chat .bx-chat-fab');
        await until(`!!${chat}`, 5000);
        await size(1440);
        assert.ok(!(await evaluate(`document.querySelector('[data-testid="wc-close"]').checkVisibility()`)));

        // The Dashboard: the same chat, still open, and Comms shows the same messages.
        await evaluate(`document.querySelector('[data-testid="ws-back"]').click()`);
        await until(`!!document.querySelector('nerv-comms-panel') && ${about}.endsWith('Dashboard')`, 20000);
        assert.ok(
          (await evaluate(said)).some((/** @type {string} */ l) => l.includes(w.asks[0])),
          'the messages came along',
        );
        assert.ok(
          (await evaluate(comms)).some((/** @type {string} */ l) => l.includes('Answer 1.')),
          'Comms is the same conversation',
        );
        assert.equal(await evaluate(`document.querySelectorAll('nerv-workshop-chat').length`), 1);
        const titles = `[...document.querySelectorAll('nerv-sorties-panel .so-title')].map((x) => x.textContent.trim())`;
        await until(`${titles}.includes(${JSON.stringify(w.asks[0])})`, 10000);
        await ask(w.asks[1], 2);
        assert.equal(m.turns[1].request, `About: Dashboard\n${w.asks[1]}`);
        assert.deepEqual(
          m.turns[1].earlier?.map((e) => e.reply),
          ['Answer 1.'],
          'her second turn has the first',
        );
        await shots('dashboard');
        await axe('on the Dashboard');
        await size(1440);

        // A page change never moves the focus into the chat. On a phone it starts closed there (no keyboard over the
        // page), one tap opens it, and the conversation is all there.
        const focused = `!!document.activeElement?.closest('nerv-workshop-chat')`;
        for (const [width, link, there] of /** @type {const} */ ([
          [1440, 'nav-coding', 'nerv-coding-jobs-card'],
          [390, 'ws-back', 'nerv-comms-panel'],
        ])) {
          await size(width);
          await tap(`[data-testid="${link}"]`);
          await until(`!!document.querySelector('${there}') && !!document.querySelector('.bx-chat-fab')`, 20000);
          await new Promise((done) => setTimeout(done, 500));
          assert.equal(await evaluate(focused), false, `no focus in the chat after a page change at ${width}`);
          assert.equal(await evaluate(`!!${chat}`), width === 1440, `the chat after a page change at ${width}`);
        }
        await tap('nerv-workshop-chat .bx-chat-fab');
        await until(`${said}.some((l) => l.includes('Answer 2.'))`, 5000);
        assert.equal(await evaluate(focused), true, 'opened by hand, it takes the focus');
        await size(1440);

        // The Coding page: the open job goes as the About line. A lone job opens by itself (F-216-T03).
        await evaluate(`document.querySelector('[data-testid="nav-coding"]').click()`);
        await until(`!!document.querySelector('nerv-coding-jobs-card button[aria-expanded]')`, 20000);
        await until(
          `document.querySelector('nerv-coding-jobs-card button[aria-expanded]').ariaExpanded === 'true'`,
          10000,
        );
        await until(`${about}.endsWith('Coding · alpha:B-001-T02')`, 10000);
        // Another job starts and opens by itself: the chat stays about the first. Once: it waits for the list's next read.
        if (language === 'en') {
          const second = 'nerv-coding-jobs-card li[data-job="job-0003"] button[aria-expanded]';
          jobs.push({ ...job, jobId: 'job-0003', worktreeJob: 'b-001-t03', stepId: 'B-001-T03', state: 'running' });
          await until(`document.querySelector('${second}')?.ariaExpanded === 'true'`, 20000);
          await new Promise((done) => setTimeout(done, 300));
          assert.ok(await evaluate(`${about}.endsWith('Coding · alpha:B-001-T02')`), 'about the first job still');
          // The owner opens it: now it is about that one, until they close it.
          await evaluate(`document.querySelector('${second}').click()`);
          await until(`document.querySelector('${second}').ariaExpanded === 'false'`, 5000);
          await evaluate(`document.querySelector('${second}').click()`);
          await until(`${about}.endsWith('Coding · alpha:B-001-T03')`, 10000);
          await evaluate(`document.querySelector('${second}').click()`);
          await until(`${about}.endsWith('Coding · alpha:B-001-T02')`, 10000);
        }
        await ask(w.asks[2], 3);
        assert.deepEqual(
          m.turns[2].earlier?.map((e) => e.reply),
          ['Answer 1.', 'Answer 2.'],
          'and the third has both',
        );
        await shots('coding');
        await axe('on the Coding page');
        // So does the job on its own page (F-216-T10).
        await evaluate(`document.querySelector('nerv-coding-jobs-card .title a').click()`);
        await until(`!!document.querySelector('nerv-job-page nerv-job-panel')`, 20000);
        await until(`${about}.endsWith('Coding · alpha:B-001-T02')`, 10000);
        await evaluate('history.back()');
        await until(`!!document.querySelector('nerv-coding-jobs-card button[aria-expanded]')`, 20000);
        for (const width of [390, 1440]) {
          await size(width);
          // The hint in the message box is read whole; its label says the full sentence.
          assert.ok(
            await evaluate(
              `(() => { const b = ${chat}.querySelector('bx-composer :is(input, textarea)'); const c = getComputedStyle(b); const g = document.createElement('canvas').getContext('2d'); g.font = c.font; return g.measureText(b.placeholder).width <= b.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight); })()`,
            ),
            `the message box's hint fits at ${width}`,
          );
          assert.ok(
            await evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'),
            `no sideways scroll at ${width}`,
          );
        }

        // A reload: what Misato still remembers is shown, in the words it was asked. A failed read says so, with a retry.
        const read = runtime.chatHistory.bind(runtime);
        runtime.chatHistory = async () => {
          throw new Error('Not now.');
        };
        await page('Page.reload', {});
        await until(`!!document.querySelector('nerv-workshop-chat .bx-chat-fab')`, 30000);
        await evaluate(`document.querySelector('nerv-workshop-chat .bx-chat-fab').click()`);
        await until(`!!document.querySelector('[data-testid="wc-unread"] button')`, 10000);
        runtime.chatHistory = read;
        await evaluate(`document.querySelector('[data-testid="wc-unread"] button').click()`);
        await until(`${said}.length === 6`, 10000);
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="wc-unread"]')`), false);
        const kept = await evaluate(said);
        assert.ok(kept[0].endsWith(w.asks[0]) && kept[5].endsWith('Answer 3.'), kept.join('\n'));
        assert.ok(!kept.some((/** @type {string} */ l) => l.includes('About:')), kept.join('\n'));
        assert.equal(
          await evaluate(`Object.values({ ...localStorage, ...sessionStorage }).some((v) => v.includes('Answer'))`),
          false,
          'no message text is kept in the browser',
        );

        // Comms on the Dashboard shows them once: its trace has them already.
        await evaluate(`document.querySelector('[data-testid="ws-back"]').click()`);
        await until(`${comms}.some((l) => l.includes('Answer 3.'))`, 20000);
        assert.equal((await evaluate(comms)).filter((/** @type {string} */ l) => l.includes('Answer 3.')).length, 1);

        // A read that fails after New conversation was pressed says nothing in the new conversation.
        let fail = () => {};
        runtime.chatHistory = () => new Promise((_, no) => (fail = () => no(new Error('Not now.'))));
        await page('Page.reload', {});
        await until(`!!document.querySelector('nerv-workshop-chat .bx-chat-fab')`, 30000);
        await evaluate(`document.querySelector('nerv-workshop-chat .bx-chat-fab').click()`);
        await until(`!!document.querySelector('[data-testid="wc-new"] button')`, 5000);
        await evaluate(`document.querySelector('[data-testid="wc-new"] button').click()`);
        await until(`${said}.length === 1`, 5000);
        fail();
        await new Promise((done) => setTimeout(done, 1000));
        assert.equal(await evaluate(`!!document.querySelector('[data-testid="wc-unread"]')`), false);
        runtime.chatHistory = read;

        // New conversation: the chat empties to Maya's line, and Misato's next turn has nothing earlier.
        await evaluate(`document.querySelector('[data-testid="wc-new"] button').click()`);
        await until(`${said}.length === 1`, 5000);
        assert.equal(await evaluate(`document.querySelector('[data-testid="wc-new"]').innerText.trim()`), w.fresh);
        await ask(w.asks[0], 4);
        assert.equal(m.turns[3].earlier, undefined, 'a clean start');

        // Signed out (401) while she answers, then in again: the chat reads back what she said, once.
        let answer = () => {};
        m.gate.hold = new Promise((done) => (answer = () => done()));
        await evaluate(
          `(() => { const b = ${chat}.querySelector('bx-composer :is(input, textarea)'); b.value = 'late?'; b.dispatchEvent(new Event('input', { bubbles: true })); })()`,
        );
        await new Promise((done) => setTimeout(done, 100));
        await evaluate(`${chat}.querySelector('bx-composer form').requestSubmit()`);
        while (m.turns.length < 5) await new Promise((done) => setTimeout(done, 50));
        await evaluate(
          `(() => { const real = window.fetch; window.back = () => (window.fetch = real); window.fetch = async (...a) => new Response('{}', { status: 401 }); document.dispatchEvent(new Event('visibilitychange')); })()`,
        );
        await until(`!!document.querySelector('nerv-sign-in input')`, 60000);
        assert.equal(await evaluate(`!!document.querySelector('nerv-workshop-chat')`), false);
        answer();
        await new Promise((done) => setTimeout(done, 1500));
        await evaluate(
          `(() => { window.back(); const i = document.querySelector('nerv-sign-in input'); i.value = ${JSON.stringify(token)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit(); })()`,
        );
        await until(`${said}.some((l) => l.includes('Answer 5.'))`, 20000);
        await new Promise((done) => setTimeout(done, 500));
        assert.deepEqual(
          (await evaluate(said)).map((/** @type {string} */ l) => l.split(' ').slice(-2).join(' ')),
          [w.asks[0].split(' ').slice(-2).join(' '), 'Answer 4.', `${w.you} late?`, 'Answer 5.'],
        );
        // B-563: what is sent while the read of the earlier messages waits is shown once, in its order: answered before
        // the read (6, and 7 with the same words said again), or after it (8).
        const lastWords = async () =>
          (await evaluate(said)).map((/** @type {string} */ l) => l.split(' ').slice(-2).join(' '));
        const held = async () => {
          let release = () => {};
          const wait = new Promise((done) => (release = () => done(undefined)));
          runtime.chatHistory = async (/** @type {string} */ conversation) => {
            await wait;
            return read(conversation);
          };
          await page('Page.reload', {});
          await until(`!!document.querySelector('nerv-workshop-chat .bx-chat-fab')`, 30000);
          await evaluate(`document.querySelector('nerv-workshop-chat .bx-chat-fab').click()`);
          await until(`!!${chat}`, 5000);
          return release;
        };
        // The typed key is gone with a reload: in again with a code, which stays.
        await enter();
        await until(`location.pathname === '/workshop' && !!document.querySelector('nerv-workshop-chat')`, 30000);
        const once = ['one more', 'Answer 6.'];
        for (const n of [6, 7]) {
          const release = await held();
          await ask('one more', n);
          release();
          await until(`${said}.some((l) => l.includes('Answer 5.'))`, 10000);
          if (n === 7) once.push('one more', 'Answer 7.');
          assert.deepEqual((await lastWords()).slice(-once.length), once, `once, in order (${n})`);
          assert.equal((await lastWords()).filter((/** @type {string} */ l) => l === 'one more').length, n - 5);
        }
        const release = await held();
        m.gate.hold = new Promise((done) => (answer = () => done()));
        await submit('one more');
        while (m.turns.length < 8) await new Promise((done) => setTimeout(done, 50));
        release();
        await until(`${said}.some((l) => l.includes('Answer 7.'))`, 10000);
        // She sees the last three exchanges: the sixth, the seventh and this one.
        assert.deepEqual((await lastWords()).slice(0, 5), [...once, 'one more'], 'while it waits');
        assert.equal((await lastWords()).filter((/** @type {string} */ l) => l === 'one more').length, 3);
        answer();
        await until(`${said}.some((l) => l.includes('Answer 8.'))`, 30000);
        assert.deepEqual(await lastWords(), [...once, 'one more', 'Answer 8.'], 'and once answered');
        runtime.chatHistory = read;
        assert.deepEqual(errors, [], 'no page errors');
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      await runtime.close();
      m.close();
      for (const d of [root, home]) rmSync(d, { recursive: true, force: true });
    }
  });
}
