import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { allApprovals, approvalsInTheWay, runsInTheWay } from '../src/approval-pages.ts';
import { databasePath, readConfig } from '../src/config.ts';
import { ItemLockManager, itemKeysForTool } from '../src/item-locks.ts';
import { sanitizeRelay } from '../src/kaji-link.ts';
import type { ProcessClient } from '../src/process-client.ts';
import { RpcFault } from '../src/rpc.ts';
import type { ChatReply, StoreApi } from '../src/runtime-api.ts';
import { callGrantedMcp } from '../src/runtime-tools.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { TelegramApi, TelegramChannel, type OneChannel } from '../src/telegram.ts';
import { watchQuiet } from '../src/watch.ts';
import { fakeBotApi, fakePushService, until, wait } from './fixtures/delivery-fakes.ts';

// F-249-T03 (owner 2026-12-23: "i am still receiving telegram notification in silent hours", "you will not wake me up to
// auth a card"): in quiet hours only reminders and timers the owner set, attack warnings and serious alarms, and "NERV is
// down" reach Telegram or the phone. The rest is one message when they end, then the cards that still wait.
const OWNER = 5150;
const TOKEN = '123456:' + 'n'.repeat(35);
const HOUR = 3_600_000;
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const clock = (offset: number) => new Date(Date.now() + offset).toISOString().slice(11, 16);
/** A home whose quiet hours hold now, or ended an hour ago; the real clock runs, so the test works at any hour. */
function makeHome() {
  const home = mkdtempSync(join(tmpdir(), 'nerv-night-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const save = (night: boolean) =>
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        port: 4317,
        language: 'en',
        timeZone: 'UTC',
        models: {},
        base: { id: 'NERV-01', name: 'NERV-01' },
        watch: {
          triggers: [],
          quietHours: night
            ? { from: clock(-HOUR), until: clock(HOUR) }
            : { from: clock(-3 * HOUR), until: clock(-HOUR) },
        },
      }),
    );
  save(true);
  return { home, night: () => save(true), day: () => save(false) };
}
async function fakes() {
  const push = await fakePushService(201);
  const bot = await fakeBotApi(TOKEN);
  cleanups.push(
    () => push.close(),
    () => bot.close(),
  );
  return { push, bot };
}
type Fakes = Awaited<ReturnType<typeof fakes>>;
/** One life of the service over the home. `chat`: what Misato does with the owner's message. */
async function serve(
  home: string,
  f: Fakes,
  o: {
    device?: boolean;
    oneChannel?: OneChannel;
    morningWaitMs?: number;
    approvals?: (store: Store) => StoreApi['approvals'];
    fallbackMs?: number;
    chat?: (store: Store) => Promise<ChatReply>;
  } = {},
) {
  const store = new Store(databasePath(home), undefined, { home });
  if (o.device) store.savePushSubscription(f.push.subscription);
  let resumed: (reply: ChatReply) => void = () => {};
  const api = Object.assign(Object.create(store) as object, {
    quietHours: () => watchQuiet(new Date(), 'UTC', readConfig(home).watch?.quietHours),
    onResumed: (listener: (reply: ChatReply) => void) => (resumed = listener),
    ...(o.approvals ? { approvals: o.approvals(store) } : {}),
    ...(o.chat ? { chat: () => o.chat!(store) } : {}),
  }) as unknown as StoreApi;
  const channel = new TelegramChannel({
    api: new TelegramApi(TOKEN, f.bot.base),
    store: api,
    chatId: OWNER,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
    pushFallbackMs: o.fallbackMs ?? 60_000,
    morningWaitMs: o.morningWaitMs ?? 0,
    ...(o.oneChannel ? { oneChannel: o.oneChannel } : {}),
  });
  await channel.start(40);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await channel.stop();
    store.close();
  };
  cleanups.push(stop);
  return { store, channel, stop, resumed: (reply: string) => resumed({ sortieId: '', reply, steps: [], waiting: [] }) };
}
const brief = (store: Store, text: string, level?: 'urgent' | 'important' | 'info') =>
  store.addBrief(text, new Date(), undefined, level ? { level } : {}).id;
const card = async (store: Store, sortie: string, id: string) =>
  (await store.ledger.propose(sortie, { tool: 'queue.start_batch', args: { id }, stage: 'production' })).approvalId!;
const count = (f: Fakes, text: string) => f.bot.sent.filter((t) => t.includes(text)).length;
const reply = (text: string): ChatReply => ({ sortieId: '', reply: text, steps: [], waiting: [] });
const ownerWrites = (f: Fakes, text: string) =>
  f.bot.updates.push({
    update_id: f.bot.updates.length + 1,
    message: {
      date: Math.floor(Date.now() / 1000),
      text,
      chat: { id: OWNER, type: 'private' },
      from: { id: OWNER },
    },
  });

describe('F-249-T03: quiet hours', () => {
  it('only a reminder and an urgent notice go out; the rest is one message in the morning, once, across a restart', async () => {
    const f = await fakes();
    const h = makeHome();
    const night = await serve(h.home, f);
    // Today's daily digest was already sent, whatever the hour.
    const today = new Date().toISOString();
    night.store.db.prepare('INSERT INTO notice_digests(day, at) VALUES(?, ?)').run(today.slice(0, 10), today);
    brief(night.store, 'QUEUE STUCK', 'important');
    const read = brief(night.store, 'READ IN THE APP', 'important');
    brief(night.store, 'NO LEVEL');
    brief(night.store, 'JUST AN OUTCOME', 'info');
    night.store.addCodingJobNotice('JOB FAILED', undefined, undefined, 'important');
    night.store.db
      .prepare("INSERT INTO deliveries(id,kind,message,created) VALUES('odd','battery_resistance','NEW KIND',?)")
      .run(new Date().toISOString());
    brief(night.store, 'ATTACK', 'urgent');
    night.store.add('Water the plants', new Date(Date.now() + 1000).toISOString());
    await wait(1100);
    night.store.tick(new Date());
    await until(() => count(f, 'Water the plants') === 1 && count(f, 'ATTACK') === 1);
    await wait(200);
    assert.equal(f.bot.sent.length, 2, f.bot.sent.join(' | '));
    assert.ok(
      (night.store.inbox() as { message: string }[]).some((d) => d.message === 'QUEUE STUCK'),
      'on the dashboard',
    );
    await night.stop();

    const again = await serve(h.home, f);
    await wait(200);
    assert.equal(f.bot.sent.length, 2, 'a restart at night sends nothing');
    again.store.inboxRead(read);
    h.day();
    await until(() => count(f, 'QUEUE STUCK') === 1);
    await wait(200);
    assert.equal(f.bot.sent.length, 3, 'one message for the whole night');
    for (const text of ['QUEUE STUCK', 'NO LEVEL', 'JOB FAILED', 'NEW KIND'])
      assert.ok(f.bot.sent[2]!.includes(text), text);
    assert.ok(!f.bot.sent[2]!.includes('READ IN THE APP'));
    assert.ok(!f.bot.sent[2]!.includes('JUST AN OUTCOME'), 'info stays with the daily digest');
    brief(again.store, 'BY DAY', 'important');
    await until(() => count(f, 'BY DAY') === 1);
  });

  it('the morning message waits a moment for the daily digest, and the two are one', async () => {
    const f = await fakes();
    const h = makeHome();
    const { store } = await serve(h.home, f, { morningWaitMs: 60_000 });
    brief(store, 'QUEUE STUCK', 'important');
    await wait(150);
    h.day();
    await wait(300);
    assert.equal(f.bot.sent.length, 0);
    const digest = store.addBrief('Notices since the last digest (1): • OUTCOME', new Date(), undefined, {
      telegramOnly: true,
    }).id;
    store.db.prepare("INSERT INTO delivery_levels(delivery_id, level, held) VALUES(?, 'digest', 0)").run(digest);
    await until(() => f.bot.sent.length === 1);
    await wait(150);
    assert.equal(f.bot.sent.length, 1);
    assert.match(f.bot.sent[0]!, /^During the quiet hours \(1\):\n• QUEUE STUCK\n\nNotices since the last digest/);
  });

  it('the phone is as quiet as Telegram, also for the copy of a push from before the night', async () => {
    const f = await fakes();
    const h = makeHome();
    h.day();
    const { store } = await serve(h.home, f, { device: true, fallbackMs: 600 });
    brief(store, 'EVENING', 'important');
    await until(() => f.push.received.length === 1);
    h.night();
    brief(store, 'AT NIGHT', 'important');
    brief(store, 'ALARM', 'urgent');
    await until(() => f.push.received.length === 2);
    await until(() => count(f, 'ALARM') === 1);
    await wait(500);
    assert.match(JSON.stringify(f.push.received[1]), /ALARM/);
    assert.equal(f.push.received.length, 2);
    assert.equal(f.bot.sent.length, 1, f.bot.sent.join(' | '));
    h.day();
    await until(() => count(f, 'AT NIGHT') === 1);
    await wait(300);
    assert.equal(f.bot.sent.length, 2);
    assert.match(f.bot.sent[1]!, /EVENING/);
  });

  it('no card at night; in the morning each one that still waits, with its buttons, only the first with a sound', async () => {
    const f = await fakes();
    const h = makeHome();
    const night = await serve(h.home, f);
    const sortie = night.store.ledger.openSortie('misato', 'Night work', 'trusted');
    const ids = [];
    for (const n of ['one', 'two', 'answered']) ids.push(await card(night.store, sortie, n));
    const gone = night.store.ledger.openSortie('misato', 'Stopped', 'trusted');
    ids.push(await card(night.store, gone, 'void'));
    brief(night.store, 'QUEUE STUCK', 'important');
    await until(() => Date.parse(night.store.approvals(20)[0]!.expires) > Date.now() + 1.9 * HOUR);
    assert.equal(f.bot.sent.length, 0);
    const before = night.store.approvals(20).map((a) => [a.id, a.expires, a.card.expires]);
    await night.stop();

    const again = await serve(h.home, f);
    await wait(300);
    assert.equal(f.bot.sent.length, 0);
    assert.deepEqual(
      again.store.approvals(20).map((a) => [a.id, a.expires, a.card.expires]),
      before,
      'counted once',
    );
    // Nothing is ever approved by waiting: every card is still the owner's to answer.
    assert.ok(again.store.approvals(20).every((a) => a.decision === null));
    again.store.ledger.decide(ids[2]!, 'reject', 'dashboard');
    again.store.ledger.spear(gone, 'stopped');
    h.day();
    await until(() => f.bot.sent.length === 3);
    await wait(300);
    assert.equal(f.bot.sent.length, 3);
    assert.match(f.bot.bodies[0]!.text, /QUEUE STUCK/);
    assert.equal(f.bot.bodies[0]!.reply_markup, undefined, 'the message first');
    const cards = f.bot.bodies.slice(1);
    assert.deepEqual(
      cards.map((c) => c.reply_markup!.inline_keyboard[0]![0]!.callback_data).sort(),
      [`a:${ids[0]}`, `a:${ids[1]}`].sort(),
    );
    assert.deepEqual(
      cards.map((c) => c.disable_notification ?? false),
      [false, true],
    );
  });

  it('a card keeps its own end when waiting would be wrong; asking again never adds time', () => {
    const h = makeHome();
    const store = new Store(databasePath(h.home), undefined, { home: h.home });
    try {
      const sortie = store.ledger.openSortie('misato', 'Night work', 'trusted');
      const propose = (tool: string, args: Record<string, unknown>, ttl = HOUR, until?: number) =>
        store.ledger.propose(sortie, { tool, args, stage: 'production', approvalTtlMs: ttl }, new Date(), until)
          .approvalId!;
      const plain = propose('queue.start_batch', { id: 'one' });
      const short = propose('queue.start_batch', { id: 'two' }, HOUR / 6);
      const capped = propose('queue.start_batch', { id: 'three' }, HOUR, Date.now() + HOUR / 2);
      const printer = propose('printer.start', {});
      const there = propose('kaji.run', { base: 'NERV-02', tool: 'printer.resume', args: {} }, HOUR / 6);
      const unknown = propose('kaji.run', { base: 'NERV-02', tool: 'not.known.here', args: {} }, HOUR / 6);
      const day = propose('queue.start_batch', { id: 'four' }, 24 * HOUR);
      const ids = [plain, short, capped, printer, there, unknown, day];
      const ends = () => ids.map((id) => Date.parse(store.approvals(20).find((a) => a.id === id)!.expires));
      const was = ends();
      store.holdApprovals(ids);
      const held = ends();
      // The quiet hours end on a whole minute, about an hour from now.
      const night = held[0]! - HOUR;
      assert.ok(Math.abs(night - (Date.now() + HOUR)) <= 120_000, String(night));
      assert.ok(Math.abs(held[1]! - (night + HOUR / 6)) < 1000);
      assert.deepEqual(held.slice(2), was.slice(2));
      store.holdApprovals(ids);
      store.holdApprovals(ids);
      assert.deepEqual(ends(), held);
    } finally {
      store.close();
    }
  });

  it('many large cards, or cards that cannot be read, never stop an alarm; each card arrives in the morning', async () => {
    const f = await fakes();
    const h = makeHome();
    let broken = false;
    // As between NERV's processes: an answer over 64 KB is an error.
    const bound = (store: Store) => (limit?: number, offset?: number) => {
      const page = store.approvals(limit, offset);
      if (broken || JSON.stringify(page).length > 60_000) throw new Error('Response exceeds IPC bound');
      return page;
    };
    const { store } = await serve(h.home, f, { approvals: bound });
    const sortie = store.ledger.openSortie('misato', 'Night work', 'trusted');
    for (let i = 0; i < 24; i++) await card(store, sortie, `${i} ${'x'.repeat(7500)}`);
    brief(store, 'ALARM', 'urgent');
    await until(() => count(f, 'ALARM') === 1);
    broken = true;
    brief(store, 'SECOND', 'urgent');
    await until(() => count(f, 'SECOND') === 1);
    broken = false;
    await wait(300);
    assert.equal(f.bot.sent.length, 2);
    h.day();
    await until(() => f.bot.sent.length === 26);
    const buttons = f.bot.bodies.flatMap((b) => b.reply_markup?.inline_keyboard[0]?.[0]?.callback_data ?? []);
    assert.equal(new Set(buttons).size, 24);
  });

  it('through the real processes: many large cards are all read and held once', async () => {
    const h = makeHome();
    const seed = new Store(databasePath(h.home), undefined, { home: h.home });
    const sortie = seed.ledger.openSortie('misato', 'Night work', 'trusted');
    for (let i = 0; i < 24; i++) await card(seed, sortie, `${i} ${'x'.repeat(7500)}`);
    const { approvalId: remind } = seed.ledger.propose(sortie, {
      tool: 'reminders.cancel',
      args: { id: 'r1' },
      stage: 'production',
      alwaysAsk: true,
    });
    seed.ledger.note(sortie, 'misato.waiting', { approvalIds: seed.approvals(20).map((a) => a.id) });
    seed.close();
    const runtime = new Runtime(databasePath(h.home), undefined, h.home);
    try {
      await runtime.ready();
      await assert.rejects(runtime.approvals(20), /IPC bound/);
      const all = await allApprovals(runtime);
      assert.equal(all.length, 25);
      assert.deepEqual([await approvalsInTheWay(runtime), await runsInTheWay(runtime)], [25, 1]);
      await runtime.holdApprovals(all.map((a) => a.id));
      const held = await allApprovals(runtime);
      assert.ok(held.every((a, i) => a.expires > all[i]!.expires));
      await runtime.holdApprovals(all.map((a) => a.id));
      assert.deepEqual(await allApprovals(runtime), held);
      assert.deepEqual([await approvalsInTheWay(runtime), await runsInTheWay(runtime)], [0, 0]);
      // The owner answers one: its item is locked, whatever the size of the cards that wait beside it.
      const locked: string[][] = [];
      const { itemLocks } = runtime as unknown as { itemLocks: ItemLockManager };
      const withLock = itemLocks.withLock.bind(itemLocks);
      itemLocks.withLock = (keys, work, options) => {
        locked.push([...keys]);
        return withLock(keys, work, options);
      };
      await runtime.decide(remind!, 'reject', 'dashboard');
      assert.deepEqual(locked, [itemKeysForTool('reminders.cancel', { id: 'r1' })]);
      assert.equal(locked[0]!.length, 1);
    } finally {
      await runtime.close();
    }
  });

  it('a held card is the same after a restart and is sent once; the update does not wait for its run', async () => {
    const f = await fakes();
    const h = makeHome();
    const night = await serve(h.home, f);
    const sortie = night.store.ledger.openSortie('misato', 'Night work', 'trusted');
    const id = await card(night.store, sortie, 'one');
    await until(() => night.store.approvals(20)[0]!.card.heldUntil !== undefined);
    assert.equal(await runsInTheWay(night.store), 1, 'its turn is not over');
    night.store.ledger.note(sortie, 'misato.waiting', { approvalIds: [id] });
    const before = night.store.approvals(20);
    await night.stop();

    const again = await serve(h.home, f);
    await wait(300);
    assert.deepEqual(again.store.approvals(20), before, 'the same card, the same end');
    assert.equal(await approvalsInTheWay(again.store), 0);
    assert.equal(await runsInTheWay(again.store), 0);
    assert.equal(again.store.sorties(50).filter((s) => s.closed === null).length, 1, 'still open');
    h.day();
    await until(() => f.bot.sent.length === 1);
    await wait(200);
    assert.equal(f.bot.sent.length, 1, 'sent once');
    assert.equal(f.bot.bodies[0]!.reply_markup!.inline_keyboard[0]![0]!.callback_data, `a:${id}`);
  });

  it('F-249-T04: a run with a held card still holds the update back while anything of it runs or is not known to have ended', async () => {
    const h = makeHome();
    const store = new Store(databasePath(h.home), undefined, { home: h.home });
    cleanups.push(() => store.close());
    const { ledger, db } = store;
    /** A run whose turn is over, with the given cards, all held. */
    const run = async (source: string, ...names: string[]) => {
      const sortie = ledger.openSortie(source, 'Night work', 'trusted');
      const ids: string[] = [];
      for (const n of names) ids.push(await card(store, sortie, n));
      store.holdApprovals(ids);
      if (source === 'misato') ledger.note(sortie, 'misato.waiting', { approvalIds: ids });
      return { sortie, ids };
    };
    const only = async (what: string, change: (r: Awaited<ReturnType<typeof run>>) => unknown, source = 'misato') => {
      const r = await run(source, 'one', 'two');
      assert.equal(await runsInTheWay(store), 0, `${what}: before`);
      await change(r);
      assert.equal(await runsInTheWay(store), 1, what);
      ledger.spear(r.sortie, 'next case');
      assert.equal(await runsInTheWay(store), 0);
    };
    const action = (id: string) =>
      (db.prepare('SELECT action_id AS a FROM approvals WHERE id=?').get(id) as { a: string }).a;
    const at = new Date().toISOString();

    await only('approved at 03:59 and still running', (r) => ledger.decide(r.ids[0]!, 'approve', 'dashboard'));
    await only("the same for the owner's own run", (r) => ledger.decide(r.ids[0]!, 'approve', 'dashboard'), 'owner');
    await only('its grant is used, no outcome yet', (r) => {
      const { grantId } = ledger.decide(r.ids[0]!, 'approve', 'dashboard');
      ledger.authorize(grantId!, 'queue.start_batch', { id: 'one' });
    });
    await only('a new card that is not held', (r) => card(store, r.sortie, 'three'));
    await only('it carries on', (r) => ledger.note(r.sortie, 'misato.request', { text: 'and more' }));
    for (const state of ['running', 'uncertain'])
      await only(`a job of it is ${state}`, (r) =>
        db
          .prepare("INSERT INTO eva_jobs(id,sortie_id,lock_key,hash,state,started) VALUES(?,?,?,'h',?,?)")
          .run(state, r.sortie, state, state, at),
      );
    await only('its orchestration runs', (r) =>
      db.prepare("INSERT INTO orchestration_runs VALUES('o',?,'running','{}','{}',?,?)").run(r.sortie, at, at),
    );
    // Other sources never say that their turn is over.
    const other = await run('instrumentality', 'one');
    assert.equal(await runsInTheWay(store), 1);
    ledger.spear(other.sortie, 'next case');

    // An answered card whose action ended leaves the rest as it was: held.
    const ended = await run('misato', 'one', 'two', 'three');
    ledger.decide(ended.ids[0]!, 'reject', 'dashboard');
    ledger.decide(ended.ids[1]!, 'approve', 'dashboard');
    ledger.finished(ended.sortie, action(ended.ids[1]!), 'queue.start_batch', { result: 'ok' });
    assert.equal(await runsInTheWay(store), 0);
    // Nothing waits any more: it is about to carry on.
    ledger.decide(ended.ids[2]!, 'reject', 'dashboard');
    assert.equal(await runsInTheWay(store), 1);
  });

  it('F-249-T04: an action without a known outcome holds the update back for an hour, also when its run is closed', async (t) => {
    const h = makeHome();
    const store = new Store(databasePath(h.home), undefined, { home: h.home });
    cleanups.push(() => store.close());
    let send = (): Promise<unknown> => new Promise(() => {});
    Object.assign(store, { gmail: { send: () => send() }, executorTimeoutMs: 30 });
    const mail = async (source: string) => {
      const sortie = store.ledger.openSortie(source, 'Send the invoice mail', 'trusted');
      const args = { to: 'someone@example.test', subject: 'Invoice', body: 'Neutral.' };
      const { approvalId } = store.runAction(sortie, { tool: 'gmail.send', stage: 'production', args });
      return { sortie, id: approvalId! };
    };
    const approve = async (id: string) => JSON.stringify(await store.decide(id, 'approve', 'owner').pending);
    const closed = (sortie: string) => store.sorties(50).find((s) => s.id === sortie)!.closed !== null;

    // One card: its run closes as failed when the time is up, but the mail may still go out.
    const single = await mail('owner');
    assert.match(await approve(single.id), /outcome unknown/);
    assert.equal(closed(single.sortie), true);
    assert.equal(await runsInTheWay(store), 1);

    // Two held cards: the run would rest, but for the action that may still finish.
    const pair = await mail('misato');
    const other = await card(store, pair.sortie, 'one');
    store.holdApprovals([pair.id, other]);
    store.ledger.note(pair.sortie, 'misato.waiting', { approvalIds: [pair.id, other] });
    assert.equal(await runsInTheWay(store), 1);
    assert.match(await approve(pair.id), /outcome unknown/);
    assert.equal(await runsInTheWay(store), 2);

    // A failure with an answer has ended.
    send = () => Promise.reject(new Error('SMTP refused the message.'));
    const refused = await mail('owner');
    assert.match(await approve(refused.id), /SMTP refused/);
    assert.equal(await runsInTheWay(store), 2);

    // The quiet hours of this test end in an hour, and with them the hold of the other card: only the two actions count.
    store.ledger.spear(pair.sortie, 'next case');
    const now = Date.now();
    t.mock.timers.enable({ apis: ['Date'], now: now + 59 * 60_000 });
    assert.equal(await runsInTheWay(store), 2);
    t.mock.timers.setTime(now + 61 * 60_000);
    assert.equal(await runsInTheWay(store), 0, 'never for longer than an hour');
  });

  it('F-249-T04: a call to an outside tool that did not answer in time holds the update back too', async () => {
    const h = makeHome();
    const seed = new Store(databasePath(h.home), undefined, { home: h.home });
    const actions = ['late', 'late server', 'refused'].map((what) => {
      const sortieId = seed.ledger.openSortie('owner', what, 'trusted');
      return {
        sortieId,
        actionId: seed.ledger.propose(sortieId, { tool: 'mcp.x.y', args: {}, stage: 'production' }).actionId,
      };
    });
    for (const a of actions) seed.ledger.spear(a.sortieId, 'next case');
    seed.close();
    const runtime = new Runtime(databasePath(h.home), undefined, h.home);
    try {
      await runtime.ready();
      const { nervous } = runtime as unknown as { nervous: ProcessClient };
      const call = (action: (typeof actions)[number], answer: () => Promise<unknown>) =>
        callGrantedMcp({
          ...action,
          nervous,
          toolsProcess: () => ({ call: answer }) as unknown as ProcessClient,
          tool: 'mcp.x.y',
          granted: { server: 'x', tool: 'y', fingerprint: 'f' },
          args: {},
        });
      await call(actions[2]!, async () => ({ error: 'The tool reported an error.' }));
      assert.equal(await runsInTheWay(runtime), 0);
      await call(actions[0]!, () => Promise.reject(new RpcFault(-32001, 'tools tools.call timed out.')));
      assert.equal(await runsInTheWay(runtime), 1);
      await call(actions[1]!, async () => ({ error: 'MCP server did not answer tools/call in time.' }));
      assert.equal(await runsInTheWay(runtime), 2);
    } finally {
      await runtime.close();
    }
  });

  it('the owner writes at night: the answer and the card of that message come at once, another card does not', async () => {
    const f = await fakes();
    const h = makeHome();
    const mine: string[] = [];
    const { store, resumed } = await serve(h.home, f, {
      chat: async (s) => {
        const sortie = s.ledger.openSortie('misato', 'Cancel it', 'trusted');
        s.ledger.note(sortie, 'misato.request', { text: 'cancel it', conversation: `telegram:${OWNER}` });
        mine.push(await card(s, sortie, 'mine'));
        return reply('ANSWER');
      },
    });
    const other = store.ledger.openSortie('misato', 'Night work', 'trusted');
    await card(store, other, 'other');
    resumed('NOBODY WAITS FOR THIS');
    await wait(300);
    assert.equal(f.bot.sent.length, 0);
    ownerWrites(f, 'cancel it');
    await until(() => f.bot.sent.length === 2);
    resumed('DONE');
    await until(() => count(f, 'DONE') === 1);
    await wait(200);
    assert.equal(f.bot.sent.length, 3, f.bot.sent.join(' | '));
    assert.equal(count(f, 'ANSWER'), 1);
    const buttons = f.bot.bodies.flatMap((b) => b.reply_markup?.inline_keyboard[0]?.[0]?.callback_data ?? []);
    assert.deepEqual(buttons, [`a:${mine[0]}`]);
    h.day();
    await until(() => count(f, 'NOBODY WAITS FOR THIS') === 1);
  });

  it('between bases: this one relays only what may come at night, and the main base holds the rest it is given', async () => {
    const f = await fakes();
    const h = makeHome();
    const relayed: [string, boolean][] = [];
    const { store, channel } = await serve(h.home, f, {
      oneChannel: {
        quiet: async () => true,
        relay: async (text, _cards, urgent) => (relayed.push([text, urgent]), true),
      },
    });
    brief(store, 'HELD', 'important');
    brief(store, 'ALARM', 'urgent');
    await until(() => relayed.length === 1);
    await wait(150);
    assert.deepEqual(relayed, [['ALARM', true]]);

    assert.equal(await channel.relayed('NERV-02', 'Beta', { text: 'FROM BETA', cards: [] }), true);
    assert.equal(f.bot.sent.length, 0);
    await channel.relayed('NERV-02', 'Beta', { text: 'BETA ALARM', cards: [], urgent: true });
    assert.equal(count(f, 'BETA ALARM'), 1);
    assert.equal(sanitizeRelay({ text: 'x', cards: [], urgent: true })!.urgent, true);
    assert.equal(sanitizeRelay({ text: 'x', cards: [], urgent: 1 })!.urgent, undefined);
  });

  it('what the version before held in its file is told in the morning', async () => {
    const f = await fakes();
    const h = makeHome();
    writeFileSync(
      join(h.home, 'telegram-state.json'),
      JSON.stringify({ cards: [], inbox: { sequence: 0 }, heldJobs: [{ id: 'old', message: 'OLD JOB' }] }),
    );
    const { store } = await serve(h.home, f);
    store.db
      .prepare("INSERT INTO deliveries(id,kind,message,created) VALUES('old','coding_job','OLD JOB',?)")
      .run(new Date().toISOString());
    await wait(200);
    assert.equal(f.bot.sent.length, 0);
    h.day();
    await until(() => count(f, 'OLD JOB') === 1);
    await wait(150);
    assert.equal(f.bot.sent.length, 1);
  });

  it('nothing but these files can reach Telegram or the phone, so a new sender cannot go around the rule', () => {
    // telegram.ts holds in `out` and `relayed`; push is queued only by StorePush.queuePushFirst; the updater's own
    // notice says NERV is off, which the owner wants at night; cli-commands.ts links a chat while the owner types.
    const src = join(import.meta.dirname, '../src');
    const using = (pattern: RegExp) =>
      readdirSync(src, { recursive: true, encoding: 'utf8' })
        .filter((p) => p.endsWith('.ts') && pattern.test(readFileSync(join(src, p), 'utf8')))
        .map((p) => p.replaceAll('\\', '/'))
        .sort();
    assert.deepEqual(using(/new TelegramApi\(/), ['cli-commands.ts', 'cli.ts', 'updater-notice.ts']);
    assert.deepEqual(using(/api\.telegram\.org|['"]sendMessage['"]/), ['telegram.ts']);
    assert.deepEqual(using(/sendWebPush\(/), ['push.ts', 'store-push.ts']);
    assert.deepEqual(using(/\.queuePush\(/), ['store-push.ts']);
    const telegram = readFileSync(join(src, 'telegram.ts'), 'utf8');
    assert.equal(telegram.match(/\bapi\.send\(/g)?.length, 2, 'sendMessage and a list the owner asked for');
    // What NERV sends on its own is in these methods, and they never call the bot past `out`.
    for (const name of ['deliverOnce', 'deliverCards', 'pushFallback', 'morning', 'start']) {
      const body = new RegExp(`\\n  (?:private )?(?:async )?${name}\\([^]*?\\n  }\\n`).exec(telegram)?.[0];
      assert.ok(body, name);
      if (name !== 'morning') assert.doesNotMatch(body, /sendLocal|sendMessage/, name);
    }
  });
});
