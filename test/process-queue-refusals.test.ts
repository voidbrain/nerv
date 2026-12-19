// B-436-T04: a Telegram delivery or card cleanup refused with 'Process queue is full.' (-32004) or timed out (-32001) is
// retried on the next pass, not lost, and service-error.log gets at most one warning a minute per call kind instead of
// one line per refusal. Invented data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TelegramChannel } from '../src/telegram.ts';
import { RpcFault } from '../src/rpc.ts';
import { refusalLog } from '../src/refusal-log.ts';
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
    approvals: async () => {
      if (refusals-- > 0) throw refusals % 2 ? REFUSED() : LATE();
      return [];
    },
    inboxPage: async (sequence = 0) => ({
      items: sequence < 1 ? [item] : [],
      next: { sequence: 1, id: 'r1' },
    }),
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
