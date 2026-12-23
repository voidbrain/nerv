// B-436-T04: a Telegram delivery or card cleanup refused with 'Process queue is full.' (-32004) or timed out (-32001) is
// retried on the next pass, not lost, and service-error.log gets at most one warning a minute per call kind instead of
// one line per refusal. Invented data only.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TelegramChannel } from '../src/telegram.ts';
import { RpcFault } from '../src/rpc.ts';
import { refusalLog } from '../src/refusal-log.ts';
import { MAIN_SILENCE_MS, MainWatcher } from '../src/main-watcher.ts';
import { Store } from '../src/store.ts';
import type { StoreApi } from '../src/runtime.ts';

const REFUSED = () => new RpcFault(-32004, 'Process queue is full.');
const LATE = () => new RpcFault(-32001, 'nervous approvals.pending timed out after 5000 ms; outcome may be unknown.');

function channel(store: Partial<StoreApi>, state?: unknown) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b436-t04-'));
  const statePath = join(home, 'telegram.json');
  if (state) writeFileSync(statePath, JSON.stringify(state));
  const sent: string[] = [];
  const lines: string[] = [];
  const api = {
    send: async (_chat: number, text: string) => (sent.push(text), { message_id: 7 }),
    call: async () => ({}),
  };
  const c = new TelegramChannel({
    api: api as never,
    store: store as StoreApi,
    chatId: 1111,
    statePath,
    log: (line) => lines.push(line),
  });
  const pass = () => (c as unknown as { deliverOnce: () => Promise<void> }).deliverOnce();
  return { pass, sent, lines, done: () => rmSync(home, { recursive: true, force: true }) };
}

test('B-436-T04: a refused or late delivery pass is retried on the next pass, with one warning a minute', async () => {
  let refusals = 5;
  const item = { id: 'r1', kind: 'reminder', message: 'Water the plants', sequence: 1 };
  const t = channel({
    approvals: async () => [],
    // F-249-T03: a refused card read no longer holds a reminder back, so here the inbox itself is refused.
    inboxPage: async (sequence = 0) => {
      if (refusals-- > 0) throw refusals % 2 ? REFUSED() : LATE();
      return { items: sequence < 1 ? [item] : [], next: { sequence: 1, id: 'r1' } };
    },
  } as unknown as Partial<StoreApi>);
  try {
    for (let n = 0; n < 5; n++) await t.pass();
    assert.deepEqual(t.sent, [], 'nothing was lost or sent twice while refused');
    assert.ok(t.lines.filter((l) => /^Telegram delivery/.test(l)).length <= 1, t.lines.join('\n'));
    await t.pass();
    assert.deepEqual(t.sent, ['⏰ Water the plants'], 'the next pass delivers it');
  } finally {
    t.done();
  }
});

test('B-436-T04: the refusal log warns once a minute per kind, counts the rest, and never hides another failure', () => {
  const lines: string[] = [];
  let at = 0;
  const log = refusalLog(
    (l) => lines.push(l),
    () => at,
  );
  log('Kaji', REFUSED(), 'x');
  log('Kaji', LATE(), 'x');
  log('Kaji: relay', REFUSED(), 'x');
  assert.equal(lines.length, 2, 'one line per kind');
  log('Kaji', new Error('bad signature'), 'x');
  assert.equal(lines.length, 3, 'a failure that is not a refusal is always logged');
  at = 61_000;
  log('Kaji', REFUSED(), 'x');
  assert.match(lines.at(-1)!, /1 more since the last warning/);
});

test('B-436-T04: a refused card cleanup is retried on the next pass, with one warning a minute', async () => {
  let refusals = 5;
  const rows = [[{ text: '✅ Approve once', callback_data: 'a:ap1' }]];
  const t = channel(
    {
      approvals: async () => [],
      inboxPage: async () => ({ items: [], next: { sequence: 0 } }),
      pendingApprovalIds: async () => {
        if (refusals-- > 0) throw REFUSED();
        return [];
      },
    } as unknown as Partial<StoreApi>,
    { cards: [], messages: [{ messageId: 9, rows }] },
  );
  try {
    for (let n = 0; n < 5; n++) await t.pass();
    assert.ok(t.lines.filter((l) => /card cleanup/.test(l)).length <= 1, t.lines.join('\n'));
    await t.pass();
    assert.equal(refusals, -1, 'every pass asked again, and the sixth got its answer');
  } finally {
    t.done();
  }
});

/** A real store behind the channel, at a time the test moves. */
async function withStore(run: (t: ReturnType<typeof channel> & { store: Store }) => Promise<void>) {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-02T12:00:00Z') });
  const store = new Store(':memory:');
  const t = channel(store as unknown as Partial<StoreApi>);
  try {
    await run({ ...t, store });
  } finally {
    store.close();
    t.done();
    mock.timers.reset();
  }
}
const proposed = (store: Store) =>
  store.proposeCodingPr({
    jobId: 'f-001-t01-0a1b2c3d',
    args: {
      worktreePath: '/invented/alpha.worktrees/job-f-001-t01-0a1b2c3d',
      branch: 'coding/f-001-t01-0a1b2c3d',
      baseBranch: 'main',
      title: 'Invented',
      diffSummary: '1 commit',
      head: 'a'.repeat(40),
    },
  } as Parameters<Store['proposeCodingPr']>[0])!;

for (const [what, fault] of [
  ['refused', REFUSED],
  ['late', LATE],
] as const) {
  test(`B-436-T04: a card whose status read is ${what} goes out once when NERV answers again`, async () => {
    await withStore(async ({ store, pass, sent, lines }) => {
      proposed(store);
      const read = store.pendingApprovalIds.bind(store);
      store.pendingApprovalIds = () => {
        throw fault();
      };
      for (let n = 0; n < 4; n++) await pass();
      assert.equal(sent.length, 0);
      assert.equal(lines.filter((l) => /^Telegram cards/.test(l)).length, 1, lines.join('\n'));
      store.pendingApprovalIds = read;
      for (let n = 0; n < 4; n++) await pass();
      assert.equal(sent.filter((m) => /^Needs you/.test(m)).length, 1, 'once');
    });
  });

  test(`B-436-T04: a card that expired while its status read was ${what} never goes out`, async () => {
    await withStore(async ({ store, pass, sent }) => {
      proposed(store);
      const read = store.pendingApprovalIds.bind(store);
      store.pendingApprovalIds = () => {
        throw fault();
      };
      await pass();
      store.pendingApprovalIds = read;
      mock.timers.setTime(Date.parse('2027-03-02T12:00:00Z'));
      for (let n = 0; n < 3; n++) await pass();
      assert.deepEqual(
        sent.filter((m) => /^Needs you/.test(m)),
        [],
      );
    });
  });

  test(`B-436-T04: a message whose "sent" is ${what} is written on the next pass, so it does not go out again`, async () => {
    await withStore(async ({ store, pass, sent }) => {
      store.savePushSubscription({ endpoint: 'https://push.invalid/1', p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) });
      store.addBrief('Water the plants', new Date(), undefined, { level: 'important' });
      const { id } = store.inboxPage(0, 5).items[0]!;
      assert.ok(store.deliveryState(id).push, 'the phone has it first');
      mock.timers.tick(3_600_000);
      const write = store.recordDelivery.bind(store);
      store.recordDelivery = () => {
        throw fault();
      };
      await pass();
      assert.equal(sent.length, 1, 'nobody opened it on the phone');
      // Past the time after which a send without an outcome counts as lost (delivery-state.ts).
      mock.timers.tick(180_000);
      await pass();
      assert.equal(sent.length, 1, 'still unwritten: nothing is handed out again');
      store.recordDelivery = write;
      for (let n = 0; n < 3; n++) {
        mock.timers.tick(180_000);
        await pass();
      }
      assert.equal(sent.length, 1);
      assert.equal(store.deliveryState(id).telegram?.state, 'sent');
    });
  });
}

test('B-436-T04: a refused "answers again" notice of the main base is told on the next round', async () => {
  const sent: string[] = [];
  let busy = false;
  const w = new MainWatcher({
    limitMs: MAIN_SILENCE_MS,
    notify: (m) => {
      if (busy) throw REFUSED();
      sent.push(m);
    },
    timeZone: () => 'Europe/Rome',
  });
  const main = { id: 'NERV-01', label: 'Alpha (NERV-01)' };
  await w.beat(main, false, '2026-03-02T11:00:00.000Z', new Date('2026-03-02T11:30:00.000Z'));
  busy = true;
  await assert.rejects(w.beat(main, true, '2026-03-02T11:40:00.000Z', new Date('2026-03-02T11:40:00.000Z')));
  busy = false;
  for (const at of ['2026-03-02T11:41:00.000Z', '2026-03-02T11:42:00.000Z']) await w.beat(main, true, at, new Date(at));
  assert.equal(sent.length, 2, sent.join('\n'));
  assert.match(sent[1]!, /answers again/);
});

test('B-436-T04: after a late "answers again" notice, a new silence of the main base is told again', async () => {
  const sent: string[] = [];
  let late = false;
  const w = new MainWatcher({
    limitMs: MAIN_SILENCE_MS,
    notify: (m) => {
      sent.push(m);
      if (late) throw LATE();
    },
    timeZone: () => 'Europe/Rome',
  });
  const main = { id: 'NERV-01', label: 'Alpha (NERV-01)' };
  const beat = (heard: boolean, lastHeard: string, at: string) =>
    w.beat(main, heard, `2026-03-02T${lastHeard}:00.000Z`, new Date(`2026-03-02T${at}:00.000Z`));
  await beat(false, '11:00', '11:30');
  late = true;
  await assert.rejects(beat(true, '11:40', '11:40'), 'the owner has the notice, its answer came late');
  late = false;
  for (const at of ['11:41', '11:54', '11:56', '12:30', '13:40']) await beat(false, '11:40', at);
  assert.equal(sent.length, 3, sent.join('\n'));
  assert.match(sent[1]!, /answers again/);
  assert.match(sent[2]!, /has not answered since 12:40 \(16 minutes\)/);
  for (const at of ['13:41', '13:42']) await beat(true, at, at);
  assert.equal(sent.length, 4, sent.join('\n'));
  assert.match(sent[3]!, /answers again, after 121 minutes/, 'the silence of the second outage, once');
});

test('B-436-T04: a kept outcome that then fails with another error does not hold back the push fallback', async () => {
  let fault: () => Error = REFUSED;
  let fallbacks = 0;
  const item = { id: 'r1', kind: 'reminder', message: 'Water the plants', sequence: 1 };
  const t = channel({
    approvals: async () => [],
    inboxPage: async (sequence = 0) => ({ items: sequence < 1 ? [item] : [], next: { sequence: 1, id: 'r1' } }),
    recordDelivery: async () => {
      throw fault();
    },
    pushFallback: async () => (fallbacks++, []),
  } as unknown as Partial<StoreApi>);
  try {
    await t.pass();
    assert.deepEqual([t.sent.length, fallbacks], [1, 0], 'refused: the fallback waits');
    fault = () => new Error('invented lasting error');
    for (let n = 0; n < 3; n++) await t.pass();
    assert.equal(t.sent.length, 1);
    assert.equal(fallbacks, 3, 'the other messages are not held back');
  } finally {
    t.done();
  }
});
