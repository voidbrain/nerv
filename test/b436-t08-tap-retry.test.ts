// B-436-T08: a tap the full process queue refuses (-32004: nothing was sent) is tried again for a few seconds.
// Invented ids and text only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RpcFault } from '../src/rpc.ts';
import { TelegramChannel } from '../src/telegram.ts';

const OWNER = 1111;
const APPROVAL = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

const tapOn = async (decide: (calls: number) => unknown, tapRetryMs = 3000, lateAnswer = false) => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-b436-t08-'));
  const answers: string[] = [];
  const markups: unknown[] = [];
  const sent: string[] = [];
  let decides = 0;
  const api = {
    send: async (_chat: number, text: string) => (sent.push(text), { message_id: 1 }),
    call: async (method: string, body: Record<string, unknown>) => {
      if (method === 'answerCallbackQuery') {
        // B-585-T09: Telegram refuses the answer to a tap that comes late.
        if (lateAnswer) throw new Error('Telegram answerCallbackQuery failed: query is too old');
        answers.push(String(body.text));
      }
      if (method === 'editMessageReplyMarkup') markups.push(body);
      return { message_id: 1 };
    },
  };
  const store = {
    pendingApprovalIds: async (ids: string[]) => ids,
    decide: async () => decide(++decides),
  };
  const channel = new TelegramChannel({
    api: api as never,
    store: store as never,
    chatId: OWNER,
    statePath: join(dir, 'telegram.json'),
    log: () => {},
    tapRetryMs,
  });
  try {
    await (channel as unknown as { handle(u: object): Promise<void> }).handle({
      update_id: 1,
      callback_query: {
        id: 'q1',
        data: `a:${APPROVAL}`,
        from: { id: OWNER },
        message: {
          message_id: 7,
          chat: { id: OWNER },
          reply_markup: { inline_keyboard: [[{ text: 'Approve', callback_data: `a:${APPROVAL}` }]] },
        },
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { answers, markups, sent, decides: () => decides };
};

const full = () => new RpcFault(-32004, 'Process queue is full.');

test('a tap refused with -32004 is tried again and applied once', async () => {
  const r = await tapOn((n) => {
    if (n < 3) throw full();
    return { decision: 'approve', result: 'ok' };
  });
  assert.equal(r.decides(), 3);
  assert.deepEqual(r.answers, ['Decision: approve']);
  assert.equal(r.markups.length, 1);
});

test('a queue that stays full answers as before and keeps the buttons', async () => {
  const r = await tapOn(() => {
    throw full();
  }, 300);
  assert.ok(r.decides() > 1);
  assert.deepEqual(r.answers, ['Could not apply it.']);
  assert.equal(r.markups.length, 0);
});

test('B-585-T09: a late answer Telegram refuses still lets the buttons go and the result be sent', async () => {
  const r = await tapOn(() => ({ decision: 'approve', result: 'ok' }), 3000, true);
  assert.equal(r.markups.length, 1);
  assert.equal(r.sent.length, 1);
});

test('a timeout (-32001) or any other error is never tried again', async () => {
  for (const e of [new RpcFault(-32001, 'timed out'), new Error('boom')]) {
    const r = await tapOn(() => {
      throw e;
    });
    assert.equal(r.decides(), 1);
    assert.deepEqual(r.answers, ['Could not apply it.']);
  }
});
