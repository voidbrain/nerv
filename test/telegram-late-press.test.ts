// B-651-T02: a press whose answer comes late says what was decided. Invented ids and text only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createPeerHandlers } from '../src/peer-handlers.ts';
import { PROCESS_GONE, RpcFault } from '../src/rpc.ts';
import { TelegramChannel } from '../src/telegram.ts';
import { until } from './fixtures/delivery-fakes.ts';

const OWNER = 1111;
const CARD = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const INNER = /nervous|outcome may be unknown|timed out|approvals\.decide|Process queue|process unavailable/;

/** What the process client throws when a decision takes longer than its limit; `end` is the answer that comes later. */
const tookTooLong = (end: () => unknown) =>
  new RpcFault(
    -32001,
    'nervous approvals.decide timed out after 5000 ms; outcome may be unknown.',
    new Promise((done) => setTimeout(done, 60)).then(end),
  );
const gone = () => {
  throw new RpcFault(PROCESS_GONE, 'nervous process unavailable.');
};

async function press(o: {
  data?: string;
  decide?: () => unknown;
  remote?: object;
  waits?: () => boolean;
  language?: 'it' | 'en';
  inboxAnswer?: () => unknown;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-b651-t02-'));
  const sent: string[] = [];
  const toasts: string[] = [];
  let markups = 0;
  let decides = 0;
  const data = o.data ?? `a:${CARD}`;
  const channel = new TelegramChannel({
    api: {
      send: async (_chat: number, text: string) => (sent.push(text), { message_id: 1 }),
      call: async (method: string, body: { text?: string }) => {
        if (method === 'answerCallbackQuery') toasts.push(String(body.text));
        if (method === 'editMessageReplyMarkup') markups++;
        return { message_id: 1 };
      },
    } as never,
    store: {
      pendingApprovalIds: async (ids: string[]) => ((o.waits?.() ?? true) ? ids : []),
      decide: async () => (decides++, o.decide?.()),
      keptHere: async () => [],
      language: () => o.language ?? 'en',
      inboxAnswer: o.inboxAnswer,
    } as never,
    chatId: OWNER,
    statePath: join(dir, 'telegram.json'),
    log: () => {},
    ...({ lookEveryMs: 1, ...(o.remote ? { remote: o.remote } : {}) } as object),
  });
  try {
    await (channel as unknown as { handle(u: object): Promise<void> }).handle({
      update_id: 1,
      callback_query: {
        id: 'q1',
        data,
        from: { id: OWNER },
        message: {
          message_id: 7,
          chat: { id: OWNER },
          reply_markup: { inline_keyboard: [[{ text: 'Approve', callback_data: data }]] },
        },
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const text of [...sent, ...toasts]) assert.doesNotMatch(text, INNER);
  return { sent, toasts, markups, decides };
}

test('a decision that comes late and succeeds: being applied, then done', async () => {
  const r = await press({
    decide: () => {
      throw tookTooLong(() => ({ decision: 'approve', result: 'installed' }));
    },
  });
  assert.equal(r.sent.length, 2);
  assert.match(r.sent[0]!, /being applied/);
  assert.match(r.sent[1]!, /^Approved and done: .*installed/);
  assert.equal(r.toasts.length, 1);
  assert.equal(r.decides, 1, 'never sent twice');
  assert.equal(r.markups, 1, 'its buttons go');
});

test('a decision that comes late and fails: being applied, then approved but failed', async () => {
  const r = await press({
    decide: () => {
      throw tookTooLong(() => ({ decision: 'approve', error: 'the disk is full' }));
    },
  });
  assert.match(r.sent[0]!, /being applied/);
  assert.equal(r.sent[1], 'Approved, but it failed: the disk is full');
  assert.doesNotMatch(r.sent.join(), /Not applied/);
});

test('a decision that never came: not applied, and the buttons stay', async () => {
  const r = await press({
    decide: () => {
      throw tookTooLong(gone);
    },
  });
  assert.match(r.sent.at(-1)!, /^Not applied: nothing was decided/);
  assert.equal(r.decides, 1);
  assert.equal(r.markups, 0);
});

test('the answer is lost but the card is decided: never "Not applied"', async () => {
  let decided = false;
  const r = await press({
    waits: () => !decided,
    decide: () => {
      decided = true;
      throw tookTooLong(gone);
    },
  });
  assert.match(r.sent.at(-1)!, /^This card is decided/);
  assert.equal(r.markups, 1);
});

test('one answer "still open" may be older than the press: only a second one is certain', async () => {
  let asked = 0;
  // Before the press, then a joined answer from before it, then the truth.
  const r = await press({
    waits: () => ++asked < 3,
    decide: () => {
      throw tookTooLong(gone);
    },
  });
  assert.match(r.sent.at(-1)!, /^This card is decided/);
});

test('a card that cannot be looked up: says so, never "Not applied"', async () => {
  const r = await press({
    waits: gone,
    decide: () => {
      throw tookTooLong(gone);
    },
  });
  assert.match(r.sent.at(-1)!, /cannot tell/);
  assert.equal(r.markups, 0);
});

test('Italian', async () => {
  const late = (end: () => unknown) =>
    press({
      language: 'it',
      decide: () => {
        throw tookTooLong(end);
      },
    });
  const done = await late(() => ({ decision: 'approve', result: 'ok' }));
  assert.match(done.sent[0]!, /applicando/);
  assert.match(done.sent[1]!, /^Approvato e fatto: /);
  assert.match((await late(() => ({ decision: 'approve', error: 'disco pieno' }))).sent[1]!, /^Approvato, ma .*disco/);
  assert.match((await late(gone)).sent.at(-1)!, /^Non applicato: non è stato deciso nulla/);
});

const FAR = `k:NERV-02:a:${CARD}`;
const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

test('a card of another base that answers too late is looked up there', async () => {
  const far = (open: boolean) =>
    press({
      data: FAR,
      remote: {
        decide: async () => {
          throw timeout();
        },
        pendingApprovalIds: async (_base: string, ids: string[]) => (open ? ids : []),
      },
    });
  const decided = await far(false);
  assert.match(decided.sent[0]!, /^🛰 NERV-02 · .*being applied/);
  assert.match(decided.sent.at(-1)!, /^🛰 NERV-02 · This card is decided/);
  assert.equal(decided.markups, 1);
  const open = await far(true);
  assert.match(open.sent.at(-1)!, /^🛰 NERV-02 · The card is still open/);
  assert.equal(open.markups, 0);
  for (const r of [decided, open]) assert.doesNotMatch(r.sent.join(), /Not applied/);
});

test('a card of another base that was never reached is not applied', async () => {
  const r = await press({
    data: FAR,
    remote: {
      decide: async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      },
    },
  });
  assert.match(r.sent[0]!, /^🛰 NERV-02 · Not applied: NERV-02 could not be reached/);
  assert.equal(r.sent.length, 1);
});

test('the base that owns the card answers before the main base gives up, and tells the end later', async () => {
  const told: string[] = [];
  const handlers = createPeerHandlers({
    base: { id: 'NERV-02', name: 'Tabgha' },
    getAoba: () => undefined,
    bases: async () => [],
    decide: async () => {
      throw tookTooLong(() => ({ decision: 'approve', result: 'installed' }));
    },
    chat: async () => ({}),
    sortie: async () => null,
    events: async () => [],
    kept: () => [],
    ...({ late: { open: async () => true, tell: async (text: string) => told.push(text), afterMs: 10 } } as object),
  });
  assert.match(await handlers.onDecide(CARD, 'approve', 'NERV-01'), /being applied/);
  await until(() => told.length > 0);
  assert.equal(told.length, 1);
  assert.match(told[0]!, /^Approved and done: .*installed/);
});

test('B-651-T15: "being applied" from the other base is no end: the buttons go only when its card is decided', async () => {
  for (const language of ['en', 'it'] as const)
    for (const [end, decidedThere] of [
      [gone, false],
      [() => ({ decision: 'approve', result: 'installed' }), true],
    ] as const) {
      const told: string[] = [];
      let decides = 0;
      let looks = 0;
      let open = true;
      const owning = createPeerHandlers({
        base: { id: 'NERV-02', name: 'Tabgha' },
        getAoba: () => undefined,
        bases: async () => [],
        decide: async () => {
          decides++;
          throw tookTooLong(() => {
            open = !decidedThere;
            return end();
          });
        },
        chat: async () => ({}),
        sortie: async () => null,
        events: async () => [],
        kept: () => [],
        late: { open: async () => open, tell: async (text) => told.push(text), afterMs: 10, language: () => language },
      });
      const r = await press({
        data: FAR,
        remote: {
          decide: (_base: string, card: string, decision: 'approve' | 'reject') =>
            owning.onDecide(card, decision, 'NERV-01'),
          pendingApprovalIds: async (_base: string, ids: string[]) => {
            // The first look finds it open; the next one comes after the end.
            if (looks++) await until(() => told.length > 0);
            return open ? ids : [];
          },
        },
      });
      await until(() => told.length > 0);
      assert.equal(r.sent.length, 1, 'the base that owns the card says the end, once');
      assert.equal(r.markups, decidedThere ? 1 : 0);
      assert.equal(decides, 1, 'nothing runs twice');
    }
});

test('a full queue is not named to the owner, and nothing was decided', async () => {
  const r = await press({
    data: `q:${CARD}:yes`,
    inboxAnswer: () => Promise.reject(new RpcFault(-32004, 'Process queue is full.')),
  });
  assert.match(r.sent[0]!, /^Not applied: /);
});

test('an answer to a question that runs out of time is not called "Not applied"', async () => {
  const r = await press({
    data: `q:${CARD}:yes`,
    inboxAnswer: () =>
      Promise.reject(
        new RpcFault(
          -32001,
          'nervous inbox.answer timed out after 5000 ms; outcome may be unknown.',
          Promise.resolve(),
        ),
      ),
  });
  assert.doesNotMatch([...r.sent, ...r.toasts].join(), /Not applied/);
  assert.match(r.sent[0]!, /cannot tell/);
});
