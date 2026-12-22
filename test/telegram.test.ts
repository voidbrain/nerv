import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POSIX, assertPrivateFile } from './fixtures/posix.ts';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { TelegramApi, TelegramChannel, startChats, telegramBase, BUNDLE_WAIT_MS } from '../src/telegram.ts';
import { Store } from '../src/store.ts';
import type { StoreApi } from '../src/runtime.ts';
import { formatBatteryStateLines } from '../src/batteries.ts';
import { watchQuiet } from '../src/watch.ts';
import { codingNoticeText } from '../src/coding-job-notice.ts';
const OWNER = 1111,
  STRANGER = 2222;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(check: () => boolean, ms = process.platform === 'win32' ? 15000 : 8000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(25);
  }
}
/** A loopback Bot API: queued updates, recorded calls. */
async function fakeTelegram(token: string) {
  let failing = false,
    rejectHtml = false,
    rejectHtmlStatus = 400,
    failedSends = 0;
  const updates: object[] = [];
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  let next = 1;
  const server = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', async () => {
        const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? '');
        res.setHeader('content-type', 'application/json');
        if (!m || m[1] !== token) {
          res.statusCode = 401;
          res.end(JSON.stringify({ ok: false, description: 'Unauthorized' }));
          return;
        }
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        // B-450 review: Telegram refuses HTML it cannot parse with a 400.
        if (m[2] === 'sendMessage' && rejectHtml && body.parse_mode === 'HTML') {
          failedSends++;
          res.statusCode = rejectHtmlStatus;
          res.end(
            JSON.stringify({
              ok: false,
              description: rejectHtmlStatus === 400 ? "Bad Request: can't parse entities" : 'Service Unavailable',
            }),
          );
          return;
        }
        if (m[2] === 'sendMessage' && failing) {
          failedSends++;
          res.statusCode = 503;
          res.end(JSON.stringify({ ok: false, description: 'temporary failure' }));
          return;
        }
        calls.push({ method: m[2]!, body });
        if (m[2] === 'getUpdates') {
          const from = (body.offset as number | undefined) ?? 0;
          for (
            let i = 0;
            i < 10 && !updates.some((u) => (u as { update_id: number }).update_id >= from) && body.timeout;
            i++
          )
            await wait(30);
          res.end(
            JSON.stringify({ ok: true, result: updates.filter((u) => (u as { update_id: number }).update_id >= from) }),
          );
          return;
        }
        res.end(JSON.stringify({ ok: true, result: { message_id: calls.length } }));
      });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const now = () => Math.floor(Date.now() / 1000);
  return {
    calls,
    updates,
    failSends: (on: boolean) => {
      failing = on;
    },
    rejectHtml: (on: boolean, status = 400) => {
      rejectHtml = on;
      rejectHtmlStatus = status;
    },
    failedSends: () => failedSends,
    base: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    text: (chat: number, text: string, date = now()) =>
      updates.push({
        update_id: next++,
        message: {
          date,
          text,
          chat: { id: chat, type: 'private', username: chat === OWNER ? 'owner' : 'stranger' },
          from: { id: chat },
        },
      }),
    tap: (chat: number, data: string) =>
      updates.push({
        update_id: next++,
        callback_query: { id: 'q' + next, data, from: { id: chat }, message: { message_id: 7, chat: { id: chat } } },
      }),
    sent: (chat = OWNER) =>
      calls
        .filter((c) => c.method === 'sendMessage' && c.body.chat_id === chat)
        .map((c) => c.body as { text: string; reply_markup?: { inline_keyboard: { callback_data: string }[][] } }),
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}
async function fakeModel(misato: string[]) {
  const asked: string[] = [];
  const systems: string[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        const r = JSON.parse(raw) as { messages: { content: string }[] };
        systems.push(r.messages[0]!.content);
        const casper = r.messages[0]!.content.startsWith('You are Casper');
        asked.push(casper ? 'casper' : 'misato');
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: casper
                    ? '{"vote":"approve","reason":"Matches.","confidence":0.9}'
                    : (misato.shift() ?? '{"reply":"done"}'),
                },
                finish_reason: 'stop',
              },
            ],
          }),
        );
      });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    asked,
    systems,
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}
test('the Bot API base is Telegram or loopback only, and link finds the private chats that sent /start', async () => {
  const before = process.env.NERV_TELEGRAM_API;
  try {
    delete process.env.NERV_TELEGRAM_API;
    assert.equal(telegramBase(), 'https://api.telegram.org');
    process.env.NERV_TELEGRAM_API = 'https://evil.example/';
    assert.throws(() => telegramBase(), /loopback/);
    process.env.NERV_TELEGRAM_API = 'http://127.0.0.1:9/';
    assert.equal(telegramBase(), 'http://127.0.0.1:9');
  } finally {
    if (before === undefined) delete process.env.NERV_TELEGRAM_API;
    else process.env.NERV_TELEGRAM_API = before;
  }
  const tg = await fakeTelegram('123456:' + 'x'.repeat(35));
  try {
    tg.text(OWNER, '/start');
    tg.text(OWNER, 'hello');
    assert.deepEqual(await startChats(new TelegramApi('123456:' + 'x'.repeat(35), tg.base)), [
      { chatId: OWNER, name: 'owner' },
    ]);
    await assert.rejects(
      new TelegramApi('999999:' + 'y'.repeat(35), tg.base).updates(undefined, 0),
      (e: Error) => /Unauthorized/.test(e.message) && !e.message.includes('999999'),
      'errors never echo the token',
    );
  } finally {
    await tg.close();
  }
});
test('through every process: Aoba answers only the owner, sends cards with buttons, applies a tap once and delivers reminders', async () => {
  const token = '123456:' + 't'.repeat(35);
  const tg = await fakeTelegram(token);
  const model = await fakeModel([
    '{"action":{"tool":"reminders.add","args":{"title":"Chiamare Ada","due":"2030-01-15T09:00:00+01:00"}}}',
    '{"reply":"Fatto: Chiamare Ada è nei promemoria."}',
  ]);
  const home = mkdtempSync(join(tmpdir(), 'nerv-aoba-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { local: { baseUrl: model.url, model: 'm' } } }));
  writeFileSync(join(home, 'scrolls.json'), JSON.stringify({ blue: ['reminders.add'] }), { mode: 0o600 });
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  const statePath = join(home, 'telegram-state.json');
  const logs: string[] = [];
  const channel = () =>
    new TelegramChannel({
      api: new TelegramApi(token, tg.base),
      store: runtime,
      chatId: OWNER,
      statePath,
      log: (l) => logs.push(l),
    });
  let aoba = channel();
  try {
    assert.equal(aoba.channelState().api, undefined, 'configured alone is not a live API check');
    await runtime.ready();
    runtime.startResumer(100);
    await aoba.start(100);
    tg.text(STRANGER, 'Ricordami di chiamare Ada');
    await until(() => logs.some((l) => /another chat/.test(l)));
    assert.equal(
      aoba.channelState().api?.state,
      'responding',
      'a successful poll checks the API even with no owner message',
    );
    assert.equal(aoba.channelState().lastReceived, undefined, 'strangers never produce owner-message activity');
    assert.deepEqual(tg.sent(STRANGER), []);
    assert.equal(model.asked.length, 0, 'a stranger never reaches Misato');
    tg.text(OWNER, '/status');
    await until(() => tg.sent().some((m) => /Source: local records/.test(m.text)));
    assert.equal(model.asked.length, 0, 'status never asks a model');
    assert.deepEqual(await runtime.sorties(), [], 'read commands open no sortie');
    tg.text(OWNER, 'Ricordami di chiamare Ada il 15 gennaio 2030 alle 9');
    // The card (delivery tick) and the waiting reply (the service's own, in the request's language) can arrive in either order: wait for both.
    await until(() => tg.sent().some((m) => m.reply_markup) && tg.sent().some((m) => /approvazione/.test(m.text)));
    assert.ok(aoba.channelState().lastReceived, 'real owner traffic is observed without storing message contents');
    const [reply, cardMessage] = [
      tg.sent().find((m) => /approvazione/.test(m.text))!,
      tg.sent().find((m) => m.reply_markup)!,
    ];
    assert.ok(reply);
    assert.match(cardMessage.text, /Pattern BLUE/);
    assert.match(cardMessage.text, /reminders\.add/);
    const approve = cardMessage.reply_markup!.inline_keyboard[0]![0]!.callback_data;
    assert.match(approve, /^a:[a-f0-9-]{36}$/);
    assert.ok(
      tg.calls.some((c) => c.method === 'sendChatAction'),
      'typing while Misato works',
    );
    tg.tap(STRANGER, approve);
    await until(() => logs.some((l) => /button press from another account/.test(l)));
    assert.equal((await runtime.list()).length, 0);
    tg.tap(OWNER, approve);
    await until(() => tg.sent().some((m) => /^Approved and done/.test(m.text)));
    assert.equal((await runtime.list()).length, 1);
    // F-033: after the tap, Misato resumes with the outcome and its follow-up reaches the chat, after the decision message.
    await until(() => tg.sent().some((m) => /^Fatto: Chiamare Ada/.test(m.text)));
    const texts = tg.sent().map((m) => m.text);
    assert.ok(texts.findIndex((x) => /^Approved and done/.test(x)) < texts.findIndex((x) => /^Fatto/.test(x)));
    tg.tap(OWNER, approve);
    await until(() => tg.calls.filter((c) => c.method === 'answerCallbackQuery').length >= 2);
    await wait(200);
    assert.equal((await runtime.list()).length, 1, 'a second tap never runs the tool again');
    // F-124-T02: a late answer (here a second tap; the same path as a tap after the app answered) is refused as
    // already answered, never reported as a new decision.
    assert.equal(tg.calls.filter((c) => c.method === 'answerCallbackQuery').at(-1)!.body.text, 'Already answered.');
    await until(() => tg.sent().some((m) => /^Already answered: approved; nothing ran again\./.test(m.text)));
    assert.ok(
      tg.calls.some((c) => c.method === 'editMessageReplyMarkup'),
      'buttons are removed after a decision',
    );
    // Pen Pen: a due reminder reaches the phone too.
    await runtime.add('Bere acqua', new Date(Date.now() + 400).toISOString());
    await until(() => tg.sent().some((m) => m.text.startsWith('⏰') && /Bere acqua/.test(m.text)));
    // Restart: nothing is sent twice and old updates are not handled again.
    const before = tg.sent().length;
    await aoba.stop();
    aoba = channel();
    await aoba.start(100);
    await wait(500);
    assert.equal(tg.sent().length, before, 'no card or reminder is resent after a restart');
    assert.equal(
      tg.sent().filter((m) => /Approval needs review/.test(m.text)).length,
      0,
      'native inbox notices never duplicate Telegram cards',
    );
    assertPrivateFile(statePath);
    tg.text(OWNER, 'old news', Math.floor(Date.now() / 1000) - 3600);
    await until(() => tg.sent().some((m) => /offline when you sent/.test(m.text)));
    assert.equal(
      model.asked.filter((a) => a === 'misato').length,
      2,
      'a stale message never reaches Misato (two calls: the plan and the follow-up; the card ends the first turn)',
    );
  } finally {
    await aoba.stop();
    await runtime.close();
    await model.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});
test('telegram link (CLI) saves the owner chat into config.json, keeping the other settings, and refuses a readable token file', async () => {
  const { spawn } = await import('node:child_process');
  const { readFileSync, chmodSync } = await import('node:fs');
  const token = '123456:' + 'k'.repeat(35);
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-link-'));
  const run = (...args: string[]) =>
    new Promise<{ status: number | null; out: string; err: string }>((done) => {
      const c = spawn(process.execPath, ['src/cli.ts', ...args], {
        env: { ...process.env, NERV_HOME: home, NERV_TELEGRAM_API: tg.base },
      });
      let out = '',
        err = '';
      c.stdout.on('data', (d) => (out += d));
      c.stderr.on('data', (d) => (err += d));
      c.on('exit', (status) => done({ status, out, err }));
    });
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ language: 'it' }));
    writeFileSync(join(home, 'telegram-token'), token + '\n', { mode: 0o600 });
    assert.match(
      (await run('telegram', 'link')).err,
      /No \/start found\. Nothing is waiting for this bot\. Either \/start went to a different bot.*or another program reads this bot/,
    );
    tg.updates.push({
      update_id: 900,
      message: {
        date: Math.floor(Date.now() / 1000),
        text: '/start',
        chat: { id: -5, type: 'group' },
        from: { id: 5 },
      },
    });
    assert.match(
      (await run('telegram', 'link')).err,
      /1 update\(s\) waiting, but no \/start in a private chat \(a message in a group chat\)/,
    );
    tg.text(OWNER, '/start');
    const linked = await run('telegram', 'link');
    assert.equal(linked.status, 0, linked.err);
    assert.match(linked.out, /linked to owner \(chat 1111\)/);
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')), {
      language: 'it',
      telegram: { chatId: OWNER },
    });
    assert.match((await run('telegram', 'link')).out, /Already linked to chat 1111: nothing to do/);
    assert.ok(!linked.out.includes(token) && !linked.err.includes(token));
    chmodSync(join(home, 'telegram-token'), 0o644);
    if (POSIX)
      assert.match(
        (await run('telegram', 'link')).err,
        /must be private/,
        'Unix modes only; on Windows the profile ACL protects it',
      );
  } finally {
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});
test("Hyuga's brief goes into the inbox once a day, Telegram delivers it from there once, also across a restart (F-028)", async () => {
  const token = '123456:' + 'b'.repeat(35);
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-brief-'));
  const statePath = join(home, 'telegram-state.json');
  const schedule = () => ({ at: '00:00', timeZone: 'Europe/Rome', language: 'it' as const });
  let runtime = new Runtime(join(home, 'nerv.sqlite'));
  const channel = () =>
    new TelegramChannel({
      api: new TelegramApi(token, tg.base),
      store: runtime,
      chatId: OWNER,
      statePath,
      log: () => {},
    });
  let aoba = channel();
  try {
    await runtime.ready();
    await runtime.add('Rinnovare assicurazione', new Date(Date.now() + 3_600_000).toISOString());
    await aoba.start(100);
    runtime.startBrief(schedule, undefined, 100);
    await until(() => tg.sent().some((m) => /Il brief di Hyuga/.test(m.text)));
    const brief = tg.sent().find((m) => /Il brief di Hyuga/.test(m.text))!.text;
    assert.match(
      brief,
      /^☀️ (?:Buongiorno\. |Buon pomeriggio\. |Buonasera\. )?Il brief di Hyuga/,
      'sent as the brief, not as a reminder',
    );
    assert.match(brief, /In scadenza nelle prossime 24 h: 1\n• .*Rinnovare assicurazione/);
    const page = await runtime.inboxPage(0, 20);
    assert.deepEqual(page.items.filter((i) => i.kind === 'brief').length, 1, 'kept in the inbox');
    await wait(400);
    await aoba.stop();
    await runtime.close();
    runtime = new Runtime(join(home, 'nerv.sqlite'));
    await runtime.ready();
    aoba = channel();
    await aoba.start(100);
    runtime.startBrief(schedule, undefined, 100);
    await wait(600);
    assert.equal(
      tg.sent().filter((m) => /Il brief di Hyuga/.test(m.text)).length,
      1,
      'one brief per day, even after a restart of both',
    );
  } finally {
    await aoba.stop();
    await runtime.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});
test('on the upgrade day a brief Telegram already sent the old way is not sent again', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-brief-up-'));
  const runtime = new Runtime(join(home, 'nerv.sqlite'));
  try {
    await runtime.ready();
    runtime.startBrief(() => ({ at: '00:00', timeZone: 'Europe/Rome', language: 'en' }), new Date().toISOString(), 100);
    await wait(400);
    assert.equal((await runtime.inboxPage(0, 20)).items.filter((i) => i.kind === 'brief').length, 0);
  } finally {
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});
test('nerv telegram token saves a BotFather token privately (refusing anything else), and link names the real path when it is missing', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-tgtoken-'));
  const run = (args: string[], input?: string) =>
    spawnSync(process.execPath, ['src/cli.ts', 'telegram', ...args], {
      env: { ...process.env, NERV_HOME: home },
      encoding: 'utf8',
      ...(input !== undefined ? { input } : {}),
    });
  try {
    const missing = run(['link']);
    assert.match(
      missing.stderr,
      new RegExp(
        `No Telegram bot token at ${join(home, 'telegram-token').replace(/[\\/.]/g, '\\$&')}\\. Run: nerv telegram token`,
      ),
    );
    assert.match(
      run(['token', '--stdin'], 'not a token\n').stderr,
      /does not look like a BotFather token.*Nothing was saved/,
    );
    const token = '123456:' + 's'.repeat(35);
    const saved = run(['token', '--stdin'], token + '\n');
    assert.equal(saved.status, 0, saved.stderr);
    assert.match(saved.stdout, /Now send \/start to your bot/);
    assert.equal(readFileSync(join(home, 'telegram-token'), 'utf8').trim(), token);
    assertPrivateFile(join(home, 'telegram-token'));
    assert.ok(!saved.stdout.includes(token) && !saved.stderr.includes(token), 'the token is never printed');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
test(
  'facts proposed together reach Telegram as one message with a ✅/❌ row each; a tap decides that fact and removes only its row',
  { timeout: 20000 },
  async () => {
    const token = '123456:' + 'b'.repeat(35);
    const tg = await fakeTelegram(token);
    const home = mkdtempSync(join(tmpdir(), 'nerv-bundle-'));
    const store = new Store(join(home, 'nerv.sqlite'));
    const sortie = store.ledger.openSortie('instrumentality', 'Instrumentality', 'trusted');
    for (const text of ['Coffee at 8', 'Ada is a sister', 'Runs on Sundays'])
      assert.equal(
        store.runAction(sortie, { tool: 'memory.remember', args: { text }, stage: 'production' }).outcome,
        'approval',
      );
    const aoba = new TelegramChannel({
      api: new TelegramApi(token, tg.base),
      store: store as unknown as StoreApi,
      chatId: OWNER,
      statePath: join(home, 'telegram-state.json'),
      log: () => {},
    });
    try {
      await aoba.start(100);
      await wait(BUNDLE_WAIT_MS / 2);
      assert.equal(tg.sent().filter((m) => m.reply_markup).length, 0, "held while the night's cards may still arrive");
      await until(() => tg.sent().some((m) => m.reply_markup));
      const sent = tg.sent().filter((m) => m.reply_markup);
      assert.equal(sent.length, 1, 'one message for the three facts');
      assert.match(
        sent[0]!.text,
        /3 facts to remember[\s\S]*1\. Coffee at 8\n2\. Ada is a sister\n3\. Runs on Sundays/,
      );
      const rows = sent[0]!.reply_markup!.inline_keyboard;
      assert.equal(rows.length, 3);
      // Tap ✅ 2, with the message's buttons as Telegram sends them back.
      tg.updates.push({
        update_id: 900,
        callback_query: {
          id: 'q900',
          data: rows[1]![0]!.callback_data,
          from: { id: OWNER },
          message: { message_id: 7, chat: { id: OWNER }, reply_markup: { inline_keyboard: rows } },
        },
      });
      await until(() => tg.calls.some((c) => c.method === 'editMessageReplyMarkup'));
      const left = (
        tg.calls.find((c) => c.method === 'editMessageReplyMarkup')!.body.reply_markup as {
          inline_keyboard: { callback_data: string }[][];
        }
      ).inline_keyboard;
      assert.deepEqual(
        left.map((r) => r.map((b) => b.callback_data)),
        [rows[0]!.map((b) => b.callback_data), rows[2]!.map((b) => b.callback_data)],
        'the other facts keep their buttons',
      );
      assert.deepEqual(
        store.memory.list().map((f) => f.text),
        ['Ada is a sister'],
        'only that fact is stored',
      );
      assert.equal(store.approvals(20).length, 2);
    } finally {
      await aoba.stop();
      store.close();
      await tg.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test(
  'B-021: Telegram question and owner answer continue one durable sortie; another chat cannot answer it',
  { timeout: 20000 },
  async () => {
    const token = '345678:' + 'q'.repeat(35);
    const tg = await fakeTelegram(token);
    const model = await fakeModel(['{"ask":"Which file?"}', '{"reply":"File checked"}']);
    const home = mkdtempSync(join(tmpdir(), 'nerv-aoba-question-'));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { local: { baseUrl: model.url, model: 'm' } } }));
    const runtime = new Runtime(join(home, 'db'), undefined, home);
    const aoba = new TelegramChannel({
      api: new TelegramApi(token, tg.base),
      store: runtime,
      chatId: OWNER,
      statePath: join(home, 'telegram-state.json'),
      log: () => {},
    });
    try {
      await runtime.ready();
      await aoba.start(50);
      tg.text(OWNER, 'Read a file');
      await until(() => tg.sent().some((m) => m.text === 'Which file?'));
      const first = (await runtime.sorties())[0]!;
      assert.equal(first.status, 'open');
      assert.ok(first.question);
      tg.text(STRANGER, 'another.txt');
      tg.text(OWNER, 'shopping.txt');
      await until(() => tg.sent().some((m) => m.text === 'File checked'));
      const sorties = await runtime.sorties();
      assert.equal(sorties.length, 1);
      assert.equal(sorties[0]!.id, first.id);
      assert.equal(sorties[0]!.status, 'done');
      const answers = (await runtime.events(first.id)).filter((e) => e.kind === 'misato.answered');
      assert.equal(answers.length, 1);
      assert.equal(answers[0]!.payload.text, 'shopping.txt');
    } finally {
      await aoba.stop();
      await runtime.close();
      await model.close();
      await tg.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
test(
  'F-003: failed Bot delivery keeps its checkpoint across restart, retries once accepted, and is not replayed',
  // Three Runtime restarts and two `until` waits (15 s each on Windows) do not fit 15 s on a slow Windows runner (B-075-T02).
  { timeout: process.platform === 'win32' ? 60000 : 15000 },
  async () => {
    const token = '123456:' + 'r'.repeat(35),
      tg = await fakeTelegram(token);
    const home = mkdtempSync(join(tmpdir(), 'nerv-channel-retry-'));
    const path = join(home, 'telegram-state.json');
    let runtime = new Runtime(join(home, 'nerv.sqlite'));
    const channel = () =>
      new TelegramChannel({
        api: new TelegramApi(token, tg.base),
        store: runtime,
        chatId: OWNER,
        statePath: path,
        log: () => {},
      });
    let aoba = channel();
    try {
      await runtime.ready();
      await aoba.start(50);
      tg.failSends(true);
      await runtime.nervous.call('inbox.brief', { message: 'Neutral brief after a channel outage' });
      await until(() => tg.failedSends() > 0);
      assert.equal((JSON.parse(readFileSync(path, 'utf8')) as { inbox: { sequence: number } }).inbox.sequence, 0);
      await aoba.stop();
      await runtime.close();
      tg.failSends(false);
      runtime = new Runtime(join(home, 'nerv.sqlite'));
      await runtime.ready();
      aoba = channel();
      await aoba.start(50);
      await until(() => tg.sent().some((m) => m.text === 'Neutral brief after a channel outage'));
      await aoba.stop();
      await runtime.close();
      runtime = new Runtime(join(home, 'nerv.sqlite'));
      await runtime.ready();
      aoba = channel();
      await aoba.start(50);
      await wait(150);
      assert.equal(
        tg.sent().filter((m) => m.text === 'Neutral brief after a channel outage').length,
        1,
        'accepted delivery is checkpointed across the next restart',
      );
    } finally {
      await aoba.stop();
      await runtime.close();
      await tg.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
// Windows CI needs extra headroom to spawn Runtime child processes and complete two model turns.
test(
  'F-003: owner Italian then English messages keep their language through the real Telegram and model-process join',
  { timeout: process.platform === 'win32' ? 45000 : 15000 },
  async () => {
    const token = '123456:' + 'b'.repeat(35),
      tg = await fakeTelegram(token),
      model = await fakeModel(['{"reply":"Ciao, sono qui."}', '{"reply":"Hello, I am here."}']);
    const home = mkdtempSync(join(tmpdir(), 'nerv-channel-language-'));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { local: { baseUrl: model.url, model: 'm' } } }));
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const channel = new TelegramChannel({
      api: new TelegramApi(token, tg.base),
      store: runtime,
      chatId: OWNER,
      statePath: join(home, 'telegram-state.json'),
      log: () => {},
    });
    try {
      await runtime.ready();
      await channel.start(50);
      tg.text(OWNER, 'Ciao, come stai?');
      await until(() => tg.sent().some((m) => m.text === 'Ciao, sono qui.'));
      tg.text(OWNER, 'How are you today?');
      await until(() => tg.sent().some((m) => m.text === 'Hello, I am here.'));
      assert.match(model.systems[0]!, /Write the reply in Italian/);
      assert.match(model.systems[1]!, /Write the reply in English/);
      assert.equal((await runtime.sorties()).filter((s) => s.status === 'done').length, 2);
    } finally {
      await channel.stop();
      await runtime.close();
      await model.close();
      await tg.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test(
  'F-026: Telegram defers proactive cards and resumed replies during quiet hours while owner/due delivery stays normal',
  // B-075: 0.84 s here; on Windows each of its waits may take 15 s (until) and CI ran 6-9x slower on 2026-11-18, so
  // 20 s ended it twice (2026-11-16, PR #511). Windows gets 60 s.
  { timeout: process.platform === 'win32' ? 60000 : 20000 },
  async () => {
    const token = '123456:' + 'w'.repeat(35),
      tg = await fakeTelegram(token),
      model = await fakeModel([
        '{"action":{"tool":"reminders.list","args":{}}}',
        '{"reply":"Fixture background check finished."}',
      ]);
    const home = mkdtempSync(join(tmpdir(), 'nerv-watch-telegram-'));
    const m = new Date().getUTCHours() * 60 + new Date().getUTCMinutes(),
      clock = (n: number) =>
        String(Math.floor(((n + 1440) % 1440) / 60)).padStart(2, '0') + ':' + String((n + 1440) % 60).padStart(2, '0');
    const quiet = { from: clock(m - 30), until: clock(m + 30) };
    const config = {
      timeZone: 'UTC',
      models: { local: { baseUrl: model.url, model: 'm' } },
      // F-249-T02: a watch's result is info; this test is about quiet hours, so it sends every level.
      notices: { telegramLevel: 'all' },
      watch: {
        triggers: [
          {
            id: 'fixture-check',
            request: 'Read fixture status',
            schedule: { everyMinutes: 1440 },
            maxActions: 1,
            maxSteps: 2,
          },
        ],
        quietHours: quiet as typeof quiet | undefined,
      },
    };
    const save = () => writeFileSync(join(home, 'config.json'), JSON.stringify(config));
    save();
    const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const channel = new TelegramChannel({
      api: new TelegramApi(token, tg.base),
      store: runtime,
      chatId: OWNER,
      statePath: join(home, 'telegram-state.json'),
      log: () => {},
    });
    try {
      await runtime.ready();
      runtime.startResumer(50);
      await channel.start(50);
      const watch = await runtime.checkWatch();
      assert.equal(watch?.waiting.length, 1);
      await runtime.add('Due watch fixture reminder', new Date(Date.now() + 200).toISOString());
      await until(() => tg.sent().some((m) => m.text.includes('Due watch fixture reminder')));
      assert.ok(
        tg.sent().every((m) => !m.reply_markup?.inline_keyboard),
        'quiet proactive card is not sent through the direct card path',
      );
      config.watch.quietHours = undefined;
      save();
      await runtime.nervous.call('watch.poll');
      await until(() => tg.sent().some((m) => !!m.reply_markup?.inline_keyboard));
      const card = tg.sent().find((m) => m.reply_markup?.inline_keyboard)!;
      const approve = card
        .reply_markup!.inline_keyboard.flat()
        .map((b) => b.callback_data)
        .find((x) => x.startsWith('a:'))!;
      assert.ok(approve);
      config.watch.quietHours = quiet;
      save();
      tg.tap(OWNER, approve);
      const end = Date.now() + 8000;
      while ((await runtime.sortie(watch!.sortieId))?.status !== 'done') {
        if (Date.now() > end) throw Error('watch did not resume');
        await wait(25);
      }
      assert.equal(
        tg.sent().some((m) => m.text === 'Fixture background check finished.'),
        false,
        'resume listener must not bypass quiet-hour inbox delivery',
      );
      config.watch.quietHours = undefined;
      save();
      await runtime.nervous.call('watch.poll');
      await until(() => tg.sent().some((m) => m.text === 'Fixture background check finished.'));
      assert.equal(tg.sent().filter((m) => m.text === 'Fixture background check finished.').length, 1);
    } finally {
      await channel.stop();
      await runtime.close();
      await model.close();
      await tg.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test('F-082-T03: Telegram checklist toggles items by editing in place and answers stale buttons', async () => {
  const token = '123456:' + 'x'.repeat(35);
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-tg-list-'));
  const store = new Store(join(home, 'nerv.sqlite'));
  const channel = new TelegramChannel({
    api: new TelegramApi(token, tg.base),
    store,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
  });
  try {
    const added = store.lists.addItems('Grocery', ['milk', 'bread']);
    const milk = added.items.find((i) => i.text === 'milk')!;
    const bread = added.items.find((i) => i.text === 'bread')!;
    await channel.start(50);
    tg.text(OWNER, '/list Grocery');
    await until(() => tg.sent().some((m) => m.text.startsWith('Grocery\n')));
    const sendCountBefore = tg.calls.filter((c) => c.method === 'sendMessage').length;
    const msg = tg.sent().find((m) => m.text.startsWith('Grocery\n'))!;
    assert.deepEqual(
      msg.reply_markup?.inline_keyboard?.flat().map((b) => b.callback_data),
      [`lt:${milk.id}`, `lt:${bread.id}`],
    );
    tg.tap(OWNER, `lt:${milk.id}`);
    await until(() => tg.calls.some((c) => c.method === 'editMessageText'));
    assert.equal(
      tg.calls.filter((c) => c.method === 'sendMessage').length,
      sendCountBefore,
      'toggling must edit the existing message, not resend it',
    );
    const edit = tg.calls.find((c) => c.method === 'editMessageText')!;
    assert.match(String(edit.body.text), /☑ milk/);
    assert.equal(store.lists.show('Grocery')?.items.find((i) => i.id === milk.id)?.done, true);

    store.lists.removeItem('Grocery', 'bread');
    const answersBefore = tg.calls.filter((c) => c.method === 'answerCallbackQuery').length;
    tg.tap(OWNER, `lt:${bread.id}`);
    await until(() => tg.calls.filter((c) => c.method === 'answerCallbackQuery').length > answersBefore);
    const staleAnswer = tg.calls.filter((c) => c.method === 'answerCallbackQuery').at(-1)!;
    assert.equal(staleAnswer.body.text, 'The list changed.');
  } finally {
    await channel.stop();
    store.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-008-T14: Telegram "stato batterie" and "battery status" return formatted CLI lines without a model call', async () => {
  const token = '123456:' + 'x'.repeat(35);
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-tg-batteries-'));
  const store = new Store(join(home, 'nerv.sqlite'));
  let chatCalled = false;
  store.batteries.register({
    packNumber: 7,
    series: 'blu',
    seriesColor: 'blu',
    brand: 'Tattu',
    batteryType: 'LiPo 6S',
    cellCount: 6,
    capacityMah: 1300,
    purchaseDate: '2026-10-01',
    initialResistanceMohm: [2.1, 2.2, 2.1, 2.3, 2.2, 2.1],
  });
  store.batteries.recordState(store.batteries.list()[0]!.id, 'charged', '2026-11-20T10:00:00Z');
  const expectedIt = formatBatteryStateLines(store.batteries.list(), 'it');
  const expectedEn = formatBatteryStateLines(store.batteries.list(), 'en');
  const apiStore = {
    inboxPage: store.inboxPage.bind(store),
    approvals: store.approvals.bind(store),
    pendingApprovalIds: store.pendingApprovalIds.bind(store),
    decide: store.decide.bind(store),
    batteryCards: store.batteryCards.bind(store),
    chat: async () => {
      chatCalled = true;
      return { sortieId: '', reply: 'should not be called', steps: [], waiting: [] };
    },
  } as unknown as StoreApi;
  const channel = new TelegramChannel({
    api: new TelegramApi(token, tg.base),
    store: apiStore,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
  });
  try {
    await channel.start(50);
    tg.text(OWNER, 'stato batterie');
    await until(() => tg.sent().some((m) => m.text === expectedIt));
    tg.text(OWNER, 'battery status');
    await until(() => tg.sent().some((m) => m.text === expectedEn));
    assert.equal(chatCalled, false);
  } finally {
    await channel.stop();
    store.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-056-T02: Telegram /cards sends pending cards with inline buttons and read-only commands answer without model calls or sorties', async () => {
  const token = 'tg-f056-t02-token';
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-tg-f056-t02-'));
  let runtime: Runtime | undefined;
  let channel: TelegramChannel | undefined;
  try {
    const dbPath = join(home, 'nerv.sqlite');
    const seed = new Store(dbPath);
    seed.add('Water plants', '2030-01-02T08:00:00.000Z');
    seed.addBrief('Morning brief ready.', new Date(), '2030-01-02');
    const sortie = seed.ledger.openSortie('misato', 'Telegram cards sortie', 'trusted');
    await seed.ledger.propose(sortie, {
      tool: 'memory.remember',
      args: { text: 'Owner likes espresso' },
      stage: 'production',
    });
    seed.close();

    runtime = new Runtime(dbPath, undefined, home);
    let modelCalls = 0;
    runtime.setDispatch(async () => {
      modelCalls++;
      return undefined;
    });
    (runtime as unknown as { bases: () => Promise<unknown[]> }).bases = async () => [
      { baseId: 'NERV-01', name: 'Tokyo-3', online: true, self: true },
    ];
    await runtime.ready();
    channel = new TelegramChannel({
      api: new TelegramApi(token, tg.base),
      store: runtime,
      chatId: OWNER,
      statePath: join(home, 'telegram-state.json'),
      log: () => {},
    });
    await channel.start(50);
    await until(() => tg.calls.some((c) => c.method === 'setMyCommands'));
    const menuCall = tg.calls.find((c) => c.method === 'setMyCommands')!;
    assert.ok(Array.isArray(menuCall.body.commands) && (menuCall.body.commands as unknown[]).length >= 10);
    tg.text(OWNER, '/cards');
    await until(() =>
      tg.sent().some((m) => m.text.includes('memory.remember') && !!m.reply_markup?.inline_keyboard?.length),
    );
    tg.text(OWNER, '/reminders');
    await until(() => tg.sent().some((m) => m.text.includes('Water plants')));
    tg.text(OWNER, '/brief');
    await until(() => tg.sent().some((m) => m.text.includes('Morning brief ready.')));
    tg.text(OWNER, '/bases');
    await until(() => tg.sent().some((m) => m.text.includes('NERV-01 · Tokyo-3')));
    tg.text(OWNER, '/pilots');
    await until(() => tg.sent().some((m) => m.text.includes('No specialist pilots configured.')));
    tg.text(OWNER, `/why S-${sortie.slice(0, 4).toUpperCase()}`);
    await until(() => tg.sent().some((m) => m.text.includes('Telegram cards sortie')));
    assert.equal(modelCalls, 0);
    assert.equal((await runtime.sorties()).length, 1);

    // F-056-T03: Telegram /spear sends confirmation buttons; tapping Confirm Spear stops the sortie.
    tg.text(OWNER, `/spear S-${sortie.slice(0, 4).toUpperCase()}`);
    await until(() =>
      tg
        .sent()
        .some((m) => m.reply_markup?.inline_keyboard?.[0]?.some((b) => b.callback_data === `spear:confirm:${sortie}`)),
    );
    tg.tap(OWNER, `spear:confirm:${sortie}`);
    await until(() => tg.sent().some((m) => m.text.includes(`Stopped S-${sortie.slice(0, 4).toUpperCase()}`)));
    assert.equal((await runtime.sorties()).find((s) => s.id === sortie)?.status, 'revoked');
  } finally {
    await channel?.stop();
    await runtime?.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("B-168: a Telegram command with no language signal answers in the owner's config.language (Telegram → Runtime → config)", async () => {
  const token = 'tg-b168-token';
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-tg-b168-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ language: 'it' }));
  let runtime: Runtime | undefined;
  let channel: TelegramChannel | undefined;
  try {
    runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    await runtime.ready();
    channel = new TelegramChannel({
      api: new TelegramApi(token, tg.base),
      store: runtime,
      chatId: OWNER,
      statePath: join(home, 'telegram-state.json'),
      log: () => {},
    });
    await channel.start(50);
    // "/cards" has no Italian or English word, and there is no earlier exchange.
    tg.text(OWNER, '/cards');
    await until(() => tg.sent().some((m) => m.text === 'Nessuna scheda in attesa.'));
  } finally {
    await channel?.stop();
    await runtime?.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-016-T19: a base without coordinator authority never polls or calls the Bot API; activation hydrates and starts polling', async () => {
  const token = '123456:' + 'h'.repeat(35);
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-handover-'));
  const store = new Store(join(home, 'nerv.sqlite'));
  let authorized = false;
  const saved: number[] = [];
  const aoba = new TelegramChannel({
    api: new TelegramApi(token, tg.base),
    store: store as unknown as StoreApi,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
    authority: () => authorized,
    continuity: {
      load: () => ({ offset: 42 }),
      save: (state) => {
        if (state.offset !== undefined) saved.push(state.offset);
      },
    },
    standbyCheckMs: 20,
  });
  try {
    // A reminder already due: its delivery waits for authority too.
    const now = Date.now();
    store.add('Water plants', new Date(now + 60_000).toISOString(), new Date(now));
    store.tick(new Date(now + 120_000));
    await aoba.start(30);
    tg.text(OWNER, '/start');
    await wait(300);
    assert.equal(tg.calls.length, 0, 'a standby, draining or fenced base makes no Bot API call at all');

    // Activation: the replicated offset is hydrated before the first poll, then the base answers.
    authorized = true;
    await until(() => tg.calls.some((c) => c.method === 'getUpdates'));
    assert.equal(tg.calls.find((c) => c.method === 'getUpdates')!.body.offset, 42);
    tg.updates.push({
      update_id: 43,
      message: {
        date: Math.floor(Date.now() / 1000),
        text: '/start',
        chat: { id: OWNER, type: 'private' },
        from: { id: OWNER },
      },
    });
    await until(() => tg.sent().some((m) => m.text.startsWith('Aoba here')));
    await until(() => saved.includes(44));

    // Fenced again: polling and sends stop within the check interval.
    authorized = false;
    await wait(200);
    const frozen = tg.calls.length;
    tg.text(OWNER, '/start');
    await wait(300);
    assert.equal(tg.calls.length, frozen);
  } finally {
    await aoba.stop();
    store.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-016-T19 review (#704): hydrating twice never doubles the card messages', async () => {
  const token = '123456:' + 'm'.repeat(35);
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-hydrate-'));
  const store = new Store(join(home, 'nerv.sqlite'));
  const statePath = join(home, 'telegram-state.json');
  writeFileSync(statePath, JSON.stringify({ cards: [], messages: [{ messageId: 5, rows: [] }] }));
  let authorized = false;
  const aoba = new TelegramChannel({
    api: new TelegramApi(token, tg.base),
    store: store as unknown as StoreApi,
    chatId: OWNER,
    statePath,
    log: () => {},
    authority: () => authorized,
    continuity: {
      load: () => ({
        messages: [
          { messageId: 5, rows: [] },
          { messageId: 6, rows: [] },
        ],
      }),
      save: () => {},
    },
    standbyCheckMs: 20,
  });
  try {
    await aoba.start(30);
    for (let i = 0; i < 2; i++) {
      authorized = true;
      await until(() => tg.calls.filter((c) => c.method === 'getUpdates').length > i);
      authorized = false;
      await wait(100);
    }
    const saved = JSON.parse(readFileSync(statePath, 'utf8')) as { messages: { messageId: number }[] };
    assert.deepEqual(
      saved.messages.map((m) => m.messageId),
      [5, 6],
    );
  } finally {
    await aoba.stop();
    store.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-446-T01: in quiet hours coding-job notices wait for one digest when they end; cards and the inbox stay immediate', async () => {
  const token = 'tg-b446-t01-token';
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-tg-b446-'));
  const store = new Store(join(home, 'nerv.sqlite'));
  // The 2026-12-17 shape: queue jobs ending 23:21-00:22 CET, quiet hours 23:00-08:00 Europe/Rome.
  let clock = new Date('2026-12-17T22:21:00Z');
  const quiet = { from: '23:00', until: '08:00' };
  const jobs = [
    'Coding job b-441-t02-4afe84b4 (nerv, claude) completed: agent reports success; branch coding/b-441-t02-4afe84b4; 120 tokens. PR #1904.',
    'Coding job f-181-t48-1c2d3e4f (nerv, claude) completed: agent reports a problem; branch coding/f-181-t48-1c2d3e4f; 90 tokens. Tests failed.',
    'Coding job f-223-t10-5a6b7c8d (bricks, claude) failed: could not run: usage limit.',
  ];
  const apiStore = {
    inboxPage: store.inboxPage.bind(store),
    approvals: store.approvals.bind(store),
    pendingApprovalIds: store.pendingApprovalIds.bind(store),
    decide: store.decide.bind(store),
    quietHours: () => watchQuiet(clock, 'Europe/Rome', quiet),
  } as unknown as StoreApi;
  const channel = new TelegramChannel({
    api: new TelegramApi(token, tg.base),
    store: apiStore,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
  });
  const coding = () => tg.sent().filter((m) => /Coding job/.test(m.text));
  try {
    const sortie = store.ledger.openSortie('misato', 'Night card sortie', 'trusted');
    await store.ledger.propose(sortie, { tool: 'memory.remember', args: { text: 'Night fact' }, stage: 'production' });
    await channel.start(30);
    store.addCodingJobNotice(jobs[0]!);
    clock = new Date('2026-12-17T23:21:00Z');
    store.addCodingJobNotice(jobs[1]!);
    clock = new Date('2026-12-17T23:22:00Z');
    store.addCodingJobNotice(jobs[2]!);
    // A card is never held: it reaches Telegram in quiet hours.
    await until(() => tg.sent().some((m) => m.reply_markup));
    await wait(300);
    assert.equal(coding().length, 0, 'no coding-job notice reaches Telegram in quiet hours');
    // The inbox and River still show each at once.
    assert.deepEqual(
      (await store.inboxPage(0, 20)).items.filter((i) => i.kind === 'coding_job').map((i) => i.message),
      jobs,
    );
    clock = new Date('2026-12-18T07:05:00Z');
    await until(() => coding().length > 0);
    await wait(300);
    assert.equal(coding().length, 1, 'one digest, not one message per job');
    const digest = coding()[0]!.text;
    for (const step of ['b-441-t02', 'f-181-t48', 'f-223-t10']) assert.match(digest, new RegExp(step));
    assert.match(digest, /completed: agent reports success/);
    assert.match(digest, /failed: could not run/);
    assert.match(digest, /PR #1904/);
    // A notice after quiet hours goes out at once, as before.
    store.addCodingJobNotice('Coding job f-090-t07-9e8f7a6b (nerv, claude) completed: agent reports success.');
    await until(() => coding().length === 2);
    assert.doesNotMatch(coding()[1]!.text, /b-441-t02/);
  } finally {
    await channel.stop();
    store.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-450: a coding-job notice reaches Telegram by outcome in HTML, never with ⏰; the digest lists one line per job', async () => {
  const token = 'tg-b450-token';
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-tg-b450-'));
  // F-249-T02: a finished job is info; this test is about how each outcome reads, so it sends every level.
  writeFileSync(join(home, 'config.json'), JSON.stringify({ notices: { telegramLevel: 'all' } }));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  let quietNow = false;
  const apiStore = {
    inboxPage: store.inboxPage.bind(store),
    approvals: store.approvals.bind(store),
    pendingApprovalIds: store.pendingApprovalIds.bind(store),
    decide: store.decide.bind(store),
    quietHours: () => quietNow,
    language: () => 'en',
  } as unknown as StoreApi;
  const channel = new TelegramChannel({
    api: new TelegramApi(token, tg.base),
    store: apiStore,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
  });
  const done = {
    outcome: 'done' as const,
    jobId: 'f-001-t01-1a2b3c4d',
    repoId: 'alpha',
    stepId: 'F-001-T01',
    title: 'Sample <step> & title',
    queue: 2,
    durationMs: 5 * 60_000,
    summary: 'Ran <script>alert(1)</script> & passed.',
    prUrl: 'https://github.com/example/alpha/pull/7',
  };
  try {
    await channel.start(30);
    store.addCodingJobNotice(
      'Coding job f-001-t01-1a2b3c4d (alpha, claude) completed: agent reports success.',
      undefined,
      done,
    );
    await until(() => tg.sent().length === 1);
    const sent = tg.sent()[0] as { text: string; parse_mode?: string };
    assert.equal(sent.parse_mode, 'HTML');
    assert.equal(
      sent.text,
      '<b>✅ Q-02 · F-001-T01 · Sample &lt;step&gt; &amp; title</b>\n' +
        '<a href="https://github.com/example/alpha/pull/7">PR #7</a> · 5 min\n' +
        'Ran &lt;script&gt;alert(1)&lt;/script&gt; &amp; passed.',
    );
    // The inbox keeps the job's own line and its outcome as data.
    const item = (await store.inboxPage(0, 5)).items[0]!;
    assert.match(item.message, /^Coding job f-001-t01/);
    assert.deepEqual(item.notice, done);
    // A coding_job line with no outcome (a lane notice) goes plain: no ⏰, no HTML.
    store.addCodingJobNotice('Lane L1 is done: every step has started and ended.');
    await until(() => tg.sent().length === 2);
    const lane = tg.sent()[1] as { text: string; parse_mode?: string };
    assert.equal(lane.text, 'Lane L1 is done: every step has started and ended.');
    assert.equal(lane.parse_mode, undefined);
    // Quiet hours: held, then one digest line per job with its emoji, step and PR.
    quietNow = true;
    store.addCodingJobNotice('Coding job b-002-t01 failed.', undefined, {
      outcome: 'failed',
      jobId: 'b-002-t01-9f8e7d6c',
      repoId: 'alpha',
      stepId: 'B-002-T01',
      summary: 'tests fail',
    });
    store.addCodingJobNotice('Coding job f-001-t01 done.', undefined, done);
    await wait(300);
    assert.equal(tg.sent().length, 2, 'held in quiet hours');
    quietNow = false;
    await until(() => tg.sent().length === 3);
    assert.equal(tg.sent()[2]!.text, 'Coding jobs during quiet hours (2):\n• ❌ B-002-T01\n• ✅ F-001-T01 · PR #7');
    assert.doesNotMatch(
      tg
        .sent()
        .map((m) => m.text)
        .join('\n'),
      /⏰/,
    );
  } finally {
    await channel.stop();
    store.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-450 review: HTML Telegram refuses goes again as plain text, and the inbox moves on', async () => {
  const token = 'tg-b450-r1-token';
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-tg-b450r-'));
  const store = new Store(join(home, 'nerv.sqlite'));
  const apiStore = {
    inboxPage: store.inboxPage.bind(store),
    approvals: store.approvals.bind(store),
    pendingApprovalIds: store.pendingApprovalIds.bind(store),
    decide: store.decide.bind(store),
    language: () => 'en',
  } as unknown as StoreApi;
  const channel = new TelegramChannel({
    api: new TelegramApi(token, tg.base),
    store: apiStore,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
  });
  const notice = {
    outcome: 'failed' as const,
    jobId: 'b-002-t01-9f8e7d6c',
    repoId: 'alpha',
    stepId: 'B-002-T01',
    summary: 'tests fail',
  };
  try {
    tg.rejectHtml(true);
    await channel.start(30);
    store.addCodingJobNotice('Coding job b-002-t01 failed.', undefined, notice);
    store.addCodingJobNotice('Lane L1 is done: every step has started and ended.');
    await until(() => tg.sent().length === 2);
    await wait(300);
    const sent = tg.sent() as { text: string; parse_mode?: string }[];
    assert.equal(sent.length, 2, 'each item once: no resend loop');
    assert.equal(sent[0]!.text, codingNoticeText(notice));
    assert.equal(sent[0]!.parse_mode, undefined);
    assert.equal(sent[1]!.text, 'Lane L1 is done: every step has started and ended.');
    assert.equal(tg.failedSends(), 1, 'one refused HTML send');
  } finally {
    await channel.stop();
    store.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-450 re-review: an HTML send that fails for another reason (a 5xx, a timeout) sends no plain copy; it is retried', async () => {
  const token = 'tg-b450-r2-token';
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-tg-b450r2-'));
  const store = new Store(join(home, 'nerv.sqlite'));
  const apiStore = {
    inboxPage: store.inboxPage.bind(store),
    approvals: store.approvals.bind(store),
    pendingApprovalIds: store.pendingApprovalIds.bind(store),
    decide: store.decide.bind(store),
    language: () => 'en',
  } as unknown as StoreApi;
  const channel = new TelegramChannel({
    api: new TelegramApi(token, tg.base),
    store: apiStore,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
  });
  try {
    tg.rejectHtml(true, 503);
    await channel.start(30);
    store.addCodingJobNotice('Coding job b-002-t01 failed.', undefined, {
      outcome: 'failed',
      jobId: 'b-002-t01-9f8e7d6c',
      repoId: 'alpha',
      stepId: 'B-002-T01',
      summary: 'tests fail',
    });
    await until(() => tg.failedSends() > 0);
    await wait(300);
    assert.equal(tg.sent().length, 0, 'no plain copy: the send may have reached Telegram');
    tg.rejectHtml(false);
    await until(() => tg.sent().length > 0);
    await wait(300);
    const sent = tg.sent() as { text: string; parse_mode?: string }[];
    assert.equal(sent.length, 1, 'retried once it works, as before');
    assert.equal(sent[0]!.parse_mode, 'HTML');
  } finally {
    await channel.stop();
    store.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-087-T16: a forwarded message or one through a bot reaches chat as quoted, so it never pauses the print', async () => {
  const token = 'tg-f087-t16-token';
  const tg = await fakeTelegram(token);
  const home = mkdtempSync(join(tmpdir(), 'nerv-tg-f087-t16-'));
  const store = new Store(join(home, 'nerv.sqlite'));
  const asked: (boolean | undefined)[] = [];
  const channel = new TelegramChannel({
    api: new TelegramApi(token, tg.base),
    store: {
      inboxPage: store.inboxPage.bind(store),
      approvals: store.approvals.bind(store),
      pendingApprovalIds: store.pendingApprovalIds.bind(store),
      decide: store.decide.bind(store),
      chat: async (_text: string, _conversation: string, options: { quoted?: boolean }) => {
        asked.push(options.quoted);
        return { sortieId: '', reply: `n${asked.length}`, steps: [], waiting: [] };
      },
    } as unknown as StoreApi,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
  });
  try {
    await channel.start(50);
    for (const extra of [{}, { forward_origin: { type: 'hidden_user' } }, { via_bot: { id: 9 } }]) {
      tg.text(OWNER, 'metti in pausa la stampa');
      Object.assign((tg.updates.at(-1) as { message: object }).message, extra);
      const n = tg.updates.length;
      await until(() => tg.sent().some((m) => m.text === `n${n}`));
    }
    assert.deepEqual(asked, [undefined, true, true]);
  } finally {
    await channel.stop();
    store.close();
    await tg.close();
    rmSync(home, { recursive: true, force: true });
  }
});
