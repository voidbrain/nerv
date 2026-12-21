// F-129-T01: a sortie's model rounds, in event order, with role, model and duration: where the time went.
// A real Runtime against a fake OpenAI-compatible model. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';

test('F-129-T01: a consult, three steps and a reply give five rounds with role, model and duration', async () => {
  const plans = [
    '{"action":{"tool":"reminders.list","args":{}}}',
    '{"action":{"tool":"docs.list","args":{}}}',
    '{"action":{"tool":"approvals.list","args":{}}}',
    '{"reply":"Nothing is due."}',
  ];
  let planned = 0;
  const s = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        setTimeout(() => {
          const r = JSON.parse(raw) as { model: string; messages: { content: string }[] };
          const out = r.messages[0]!.content.startsWith('You are a consultant')
            ? 'Read the lists first.'
            : plans[Math.min(planned++, plans.length - 1)]!;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ model: r.model, choices: [{ message: { content: out }, finish_reason: 'stop' }] }));
        }, 5);
      });
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  const url = `http://127.0.0.1:${(s.address() as { port: number }).port}/v1`;
  const home = mkdtempSync(join(tmpdir(), 'nerv-rounds-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      models: {
        local: { baseUrl: url, model: 'planner-model' },
        roles: { misato: { route: 'local' }, consultant: { model: 'advisor-model' } },
      },
    }),
  );
  const rt = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await rt.ready();
    const out = await rt.chat('What is on my lists?', 'cli');
    const detail = (await rt.sortie(out.sortieId)) as {
      rounds?: { role: string; model?: string; durationMs: number }[];
    } | null;
    const rounds = detail?.rounds ?? [];
    assert.deepEqual(
      rounds.map((r) => [r.role, r.model]),
      [
        ['consultant', 'advisor-model'],
        ['misato', 'planner-model'],
        ['misato', 'planner-model'],
        ['misato', 'planner-model'],
        ['misato', 'planner-model'],
      ],
    );
    assert.ok(rounds.every((r) => Number.isInteger(r.durationMs) && r.durationMs >= 0));
    // The step and reply events carry the model that answered.
    const events = (await rt.events(out.sortieId, 0, 50)) as { kind: string; payload: Record<string, unknown> }[];
    const timed = events.filter((e) => ['misato.step', 'misato.reply'].includes(e.kind) && 'durationMs' in e.payload);
    assert.equal(timed.length, 4);
    assert.ok(timed.every((e) => e.payload.model === 'planner-model'));
  } finally {
    await rt.close();
    await new Promise<void>((d) => {
      s.close(() => d());
      s.closeAllConnections();
    });
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-129-T01: a round without a recorded model says its role only', async () => {
  const { Store, OWNER_SOURCE } = await import('../src/store.ts');
  const store = new Store(':memory:');
  try {
    const id = store.ledger.openSortie(OWNER_SOURCE, 'Older sortie', 'trusted');
    store.ledger.note(id, 'misato.step', { step: { outcome: 'grant', tool: 'reminders.list' }, durationMs: 1200 });
    store.ledger.note(id, 'misato.step', { step: { outcome: 'grant', tool: 'reminders.list' } });
    store.ledger.reply(id, 'Done.', new Date(), 800);
    assert.deepEqual(store.ledger.sortie(id)?.rounds, [
      { role: 'misato', durationMs: 1200 },
      { role: 'misato', durationMs: 800 },
    ]);
  } finally {
    store.close();
  }
});

test('F-129-T01: sorties.finish takes a model name of 1 to 200 characters, nothing else', async () => {
  const { validateParams } = await import('../src/rpc.ts');
  const finish = (model: unknown) => () =>
    validateParams('sorties.finish', { sortieId: 's1', reply: 'Done.', durationMs: 5, model });
  assert.doesNotThrow(finish('planner-model'));
  assert.throws(finish(''), /Invalid method parameters/);
  assert.throws(finish('m'.repeat(201)), /Invalid method parameters/);
  assert.throws(finish(7), /Invalid method parameters/);
});

test('B-495: sorties.finish takes a reason of 1 to 500 characters, nothing else', async () => {
  const { validateParams } = await import('../src/rpc.ts');
  const finish = (reason: unknown) => () =>
    validateParams('sorties.finish', { sortieId: 's1', status: 'failed', reply: 'Failed.', reason });
  assert.doesNotThrow(finish('Cloud route has no API key.'));
  assert.throws(finish(''), /Invalid method parameters/);
  assert.throws(finish('r'.repeat(501)), /Invalid method parameters/);
  assert.throws(finish(7), /Invalid method parameters/);
});
