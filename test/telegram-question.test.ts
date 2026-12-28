// F-193-T06: a question with a few choices reaches the owner's Telegram with a button for each; his tap is the same
// answer as in NERV, kept once. A loopback Bot API and the real Store; invented words.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { StoreApi } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { TelegramApi, TelegramChannel } from '../src/telegram.ts';
import { fakeBotApi, until, wait } from './fixtures/delivery-fakes.ts';

const OWNER = 5150;
const TOKEN = '123456:' + 'q'.repeat(35);
const question = (extra: object = {}) => ({
  version: 1,
  component: 'nerv-choice-card',
  props: {
    title: 'A part waits',
    prompt: 'Go on?',
    multiple: false,
    allowOther: false,
    options: [
      { id: 'resume', label: 'Go on with this part' },
      { id: 'cancel_run', label: 'Stop the whole plan' },
    ],
    ...extra,
  },
});
type Keyboard = { inline_keyboard: { text: string; callback_data: string }[][] } | undefined;

async function telegram(
  work: (t: {
    store: Store;
    bot: Awaited<ReturnType<typeof fakeBotApi>>;
    channel: TelegramChannel;
    quiet: (on: boolean) => void;
    tap: (data: string, from?: number) => void;
    keyboard: (n: number) => Keyboard;
  }) => Promise<void>,
  replyMs = 0,
) {
  const bot = await fakeBotApi(TOKEN, replyMs);
  const home = mkdtempSync(join(tmpdir(), 'nerv-tg-question-'));
  const store = new Store(':memory:');
  let night = false;
  const api = Object.assign(Object.create(store) as object, { quietHours: () => night }) as unknown as StoreApi;
  const channel = new TelegramChannel({
    api: new TelegramApi(TOKEN, bot.base),
    store: api,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
    pushFallbackMs: 200,
    morningWaitMs: 0,
  });
  let update = 1;
  const tap = (data: string, from = OWNER) =>
    void bot.updates.push({
      update_id: update++,
      callback_query: {
        id: 'cb' + update,
        from: { id: from },
        data,
        message: { message_id: 1, chat: { id: from }, reply_markup: bot.bodies[0]?.reply_markup },
      },
    });
  try {
    await work({
      store,
      bot,
      channel,
      tap,
      quiet: (on) => (night = on),
      keyboard: (n) => bot.bodies[n]?.reply_markup as Keyboard,
    });
  } finally {
    await channel.stop();
    store.close();
    await bot.close();
    rmSync(home, { recursive: true, force: true });
  }
}
const answer = (store: Store, id: string) => store.inboxPage(0, 20).items.find((i) => i.id === id)?.answer;

test('F-193-T06: a question arrives with a button for each choice, and a tap keeps that answer once', () =>
  telegram(async ({ store, bot, channel, tap, keyboard }) => {
    await channel.start(30);
    const { id } = store.addInboxQuestion('A part of the plan needs your decision.', question());
    await until(() => bot.sent.length === 1);
    const rows = keyboard(0)?.inline_keyboard ?? [];
    assert.deepEqual(
      rows.map((r) => r.map((b) => b.text)),
      [['Go on with this part'], ['Stop the whole plan']],
    );
    for (const b of rows.flat()) assert.ok(Buffer.byteLength(b.callback_data) <= 64, 'Telegram allows 64 bytes');
    tap(rows[0]![0]!.callback_data, 999);
    await wait(300);
    assert.equal(answer(store, id), null, 'only the owner answers');
    tap(rows[0]![0]!.callback_data);
    await until(() => !!answer(store, id));
    assert.deepEqual(answer(store, id)?.answer, { optionIds: ['resume'], other: null });
    await until(() => bot.sent.some((t) => t.includes('Go on with this part')));
    tap(rows[1]![0]!.callback_data);
    await until(() => bot.sent.length === 3);
    assert.match(bot.sent[2]!, /already answered/i);
    assert.deepEqual(answer(store, id)?.answer, { optionIds: ['resume'], other: null });
  }));

test('F-193-T06: a question a button cannot answer, and one answered before it leaves, go without buttons', () =>
  telegram(async ({ store, bot, channel, keyboard }) => {
    await channel.start(30);
    store.addInboxQuestion('Several.', question({ multiple: true }));
    store.addInboxQuestion('Own words.', question({ allowOther: true }));
    const { id } = store.addInboxQuestion('Answered.', question());
    store.inboxAnswer(id, { optionIds: ['resume'], other: null });
    await until(() => bot.sent.length === 3);
    for (const n of [0, 1, 2]) assert.equal(keyboard(n), undefined, bot.sent[n]);
  }));

test('F-193-T06: in quiet hours the question waits for the morning message and is not lost', () =>
  telegram(async ({ store, bot, channel, quiet }) => {
    quiet(true);
    await channel.start(30);
    store.addInboxQuestion('A part of the plan needs your decision.', question());
    await wait(300);
    assert.deepEqual(bot.sent, []);
    quiet(false);
    await until(() => bot.sent.some((t) => t.includes('A part of the plan needs your decision.')));
  }));

test('F-193-T06: a question the phone did not open comes to Telegram with its buttons', () =>
  telegram(async ({ store, bot, channel, keyboard }) => {
    await channel.start(30);
    const { id } = store.addInboxQuestion('A part of the plan needs your decision.', question());
    await until(() => bot.sent.length === 1);
    // Telegram's row comes after the bot's answer; one written later would undo what follows.
    await until(() => !!store.deliveryState(id).telegram?.sentAt);
    // The phone had it first: what the fallback hands over carries the same question.
    store.db
      .prepare("INSERT OR REPLACE INTO delivery_channels(delivery_id,channel,created) VALUES(?,'push',?)")
      .run(id, new Date(Date.now() - 60_000).toISOString());
    store.db.prepare("DELETE FROM delivery_channels WHERE delivery_id=? AND channel='telegram'").run(id);
    await until(() => bot.sent.length === 2);
    assert.equal(bot.sent[1], bot.sent[0]);
    assert.equal(keyboard(1)?.inline_keyboard.length, 2);
    // The bot answers late, as on a loaded machine.
  }, 400));
test('F-193-T06: a choice NERV cannot carry out yet is told with its reason, and the buttons stay', () =>
  telegram(async ({ store, bot, channel, tap, keyboard }) => {
    await channel.start(30);
    const real = store.inboxAnswer.bind(store);
    store.inboxAnswer = () => ({ ok: false, error: 'invalid', reason: 'Answer the approval card first.' });
    const { id } = store.addInboxQuestion('A part of the plan needs your decision.', question());
    await until(() => bot.sent.length === 1);
    const data = keyboard(0)!.inline_keyboard[0]![0]!.callback_data;
    tap(data);
    await until(() => bot.sent.length === 2);
    assert.match(bot.sent[1]!, /Answer the approval card first/);
    assert.equal(answer(store, id), null);
    store.inboxAnswer = real;
    tap(data);
    await until(() => !!answer(store, id));
  }));
