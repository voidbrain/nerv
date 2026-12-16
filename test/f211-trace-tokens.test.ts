import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { stepTokens, traceSpans } from '../src/run-trace.ts';
import { validateParams } from '../src/rpc.ts';

// F-211-T03 (found by F-211-T01, #1532): a trace's spans had null tokens because no step logged its own. Each model
// call of a Misato turn (the consulting pilot and every planning round) now logs the tokens its route reported.
test('F-211-T03: a span reads tokensIn and tokensOut from its own logged step', () => {
  const spans = traceSpans(
    's1',
    [
      {
        sequence: 1,
        kind: 'misato.consult',
        payload: { advice: 'a', model: 'advisor', durationMs: 10, tokensIn: 120, tokensOut: 7 },
        created: '2026-12-16T01:00:00.010Z',
      },
      {
        sequence: 2,
        kind: 'misato.reply',
        payload: { text: 'ok', model: 'm', durationMs: 20, tokensIn: 300 },
        created: '2026-12-16T01:00:00.040Z',
      },
    ],
    [],
  );
  const consult = spans.find((s) => s.kind === 'consult')!;
  assert.deepEqual([consult.tokensIn, consult.tokensOut], [120, 7]);
  const reply = spans.find((s) => s.kind === 'model')!;
  assert.deepEqual([reply.tokensIn, reply.tokensOut], [300, null], 'a count the route did not report stays null');
});

test("F-211-T03: a Misato turn logs each model call's tokens, and its trace spans carry them", async () => {
  const s = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        const r = JSON.parse(raw) as { model: string; messages: { content: string }[] };
        const sys = r.messages[0]!.content;
        let out: string, usage: { prompt_tokens: number; completion_tokens: number };
        if (sys.startsWith('You are a consultant')) {
          out = 'Use reminders.add.';
          usage = { prompt_tokens: 101, completion_tokens: 11 };
        } else if (sys.startsWith('You are Casper')) {
          out = '{"vote":"approve","reason":"Matches.","confidence":0.9}';
          usage = { prompt_tokens: 50, completion_tokens: 5 };
        } else if (r.messages.some((m) => m.content.includes('"outcome":"grant"'))) {
          out = '{"reply":"Done."}';
          usage = { prompt_tokens: 303, completion_tokens: 33 };
        } else {
          out = '{"action":{"tool":"reminders.add","args":{"title":"Call Ada","due":"2030-01-01T09:00:00Z"}}}';
          usage = { prompt_tokens: 202, completion_tokens: 22 };
        }
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({ model: r.model, choices: [{ message: { content: out }, finish_reason: 'stop' }], usage }),
        );
      });
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  const url = `http://127.0.0.1:${(s.address() as { port: number }).port}/v1`;
  const home = mkdtempSync(join(tmpdir(), 'nerv-f211t03-'));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      models: {
        local: { baseUrl: url, model: 'm' },
        roles: { misato: { route: 'local' }, consultant: { model: 'advisor' } },
      },
    }),
  );
  const rt = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await rt.ready();
    const out = await rt.chat('Please remind me tomorrow to Call Ada', 'cli');
    const events = (await rt.events(out.sortieId, 0, 50)) as { kind: string; payload: Record<string, unknown> }[];
    const tokens = (kind: string) => {
      const e = events.find((x) => x.kind === kind);
      assert.ok(e, kind);
      return [e.payload.tokensIn, e.payload.tokensOut];
    };
    assert.deepEqual(tokens('misato.consult'), [101, 11]);
    assert.deepEqual(tokens('misato.step'), [202, 22]);
    assert.deepEqual(tokens('misato.reply'), [303, 33]);

    const detail = (await rt.sortie(out.sortieId)) as {
      trace?: { kind: string; label: string; tokensIn: number | null; tokensOut: number | null }[];
    } | null;
    const trace = detail?.trace ?? [];
    const span = (kind: string, label: string) => trace.find((x) => x.kind === kind && x.label === label);
    assert.deepEqual([span('model', 'reminders.add')?.tokensIn, span('model', 'reminders.add')?.tokensOut], [202, 22]);
    assert.deepEqual([span('model', 'reply')?.tokensIn, span('model', 'reply')?.tokensOut], [303, 33]);
    const consult = trace.find((x) => x.kind === 'consult');
    assert.deepEqual([consult?.tokensIn, consult?.tokensOut], [101, 11]);
  } finally {
    await rt.close();
    await new Promise<void>((d) => {
      s.close(() => d());
      s.closeAllConnections();
    });
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-211-T03: token counts are whole non-negative numbers; anything else is refused or left out', () => {
  for (const method of ['sorties.finish', 'misato.ask'] as const) {
    const base =
      method === 'sorties.finish'
        ? { sortieId: 's1', reply: 'ok', durationMs: 5 }
        : { sortieId: 's1', text: 'Which day?', conversation: 'cli', durationMs: 5 };
    assert.doesNotThrow(() => validateParams(method, { ...base, tokensIn: 10, tokensOut: 0 }));
    for (const bad of [-1, 1.5, '10', null])
      assert.throws(() => validateParams(method, { ...base, tokensIn: bad }), /Invalid method parameters/, `${bad}`);
  }
  assert.deepEqual(stepTokens({ inputTokens: 4, outputTokens: 2 }), { tokensIn: 4, tokensOut: 2 });
  assert.deepEqual(stepTokens({ inputTokens: null, outputTokens: -3 }), {});
  assert.deepEqual(stepTokens(null), {});
});
