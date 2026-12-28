// F-250-T02, across the join: chat request → ledger → planner call → brain → a fake local model.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RollingSummaries, sizeHistory } from '../src/chat-summary.ts';
import { cloudStepInput } from '../src/cloud-privacy.ts';
import { buildStepInput, type StepContext } from '../src/misato-input.ts';
import { misatoAsk, type StepInput, type Turn } from '../src/misato.ts';
import { Runtime } from '../src/runtime.ts';

const SUMMARY = 'The owner planned a garden.';

test('F-250-T02: a long conversation keeps its answers: every exchange reaches the model, or its summary does', async () => {
  const plans: Record<string, unknown>[] = [];
  let summaries = 0;
  const model = createServer((req, res) => {
    let body = '';
    req
      .on('data', (c) => (body += c))
      .on('end', () => {
        const r = JSON.parse(body) as { messages: { content: string }[] };
        const system = r.messages[0]!.content;
        let content = '{"reply":"Noted."}';
        if (system.startsWith('You keep the memory of a chat')) {
          summaries++;
          content = SUMMARY;
        } else plans.push(JSON.parse(r.messages.at(-1)!.content) as Record<string, unknown>);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-history-'));
  const baseUrl = `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`;
  writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { local: { baseUrl, model: 'test' } } }));
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  try {
    await runtime.ready();
    for (let i = 1; i <= 5; i++) {
      const said = await runtime.chat(`The bed number ${i} gets tomatoes`, 'cli');
      assert.equal(said.error, undefined, `message ${i}`);
      assert.equal(said.reply, 'Noted.', `message ${i}`);
    }
    assert.equal((plans.at(-1)!.earlier as Turn[]).length, 4);
    assert.equal(summaries, 0, 'all of them fit');
    for (let i = 6; i <= 10; i++)
      await runtime.chat(`The bed number ${i} gets tomatoes ${'and basil '.repeat(80)}`, 'cli');
    const last = plans.at(-1)!;
    assert.ok(summaries > 0);
    assert.equal(last.earlierSummary, SUMMARY);
    assert.match(JSON.stringify(last.earlier), /bed number 9/, 'the newest stays word for word');
  } finally {
    await runtime.close();
    await new Promise<void>((done) => {
      model.close(() => done());
      model.closeAllConnections();
    });
    rmSync(home, { recursive: true, force: true });
  }
});

const turn = (i: number, size = 300, extra: Partial<Turn> = {}): Turn => ({
  source: `s${i}`,
  request: `question ${i} ${'x'.repeat(size)}`,
  reply: `answer ${i} ${'y'.repeat(size)}`,
  ...extra,
});
const step = (context: Turn[], params: Record<string, unknown> = {}, numCtx?: number) =>
  buildStepInput({
    params: { request: 'yes', history: [], context, ...params },
    tools: [],
    subjects: [],
    timeZone: 'UTC',
    personaName: null,
    route: 'local',
    models: { local: { baseUrl: '', model: 'test', ...(numCtx ? { numCtx } : {}) } },
    proactive: false,
    local: async () => 'A summary.',
  } as StepContext);

test('F-250-T02: the newest exchange always stays word for word, however long, so "yes" has its question', async () => {
  const input = await step([turn(1, 1000), turn(2, 1000)]);
  assert.equal(input.context?.at(-1)?.source, 's2');
  const prompt = JSON.parse(misatoAsk(input, 'local').prompt) as { earlier?: Turn[] };
  assert.equal(prompt.earlier?.at(-1)?.source, 's2');
});

test('F-250-T02: the answer to a question keeps the request it belongs to', async () => {
  const input = await step([turn(1, 1000), turn(2, 1000), turn(3, 1000)], { clarification: true });
  const prompt = JSON.parse(misatoAsk(input, 'local').prompt) as { originalRequest?: string };
  assert.match(prompt.originalRequest ?? '', /^question 1 /);
});

test('F-250-T02: much recalled memory pushes no kept exchange out', async () => {
  const memory = Array.from({ length: 10 }, (_, i) => ({ id: `m${i}`, text: 'z'.repeat(900), kind: 'fact' }));
  const long = Array.from({ length: 40 }, (_, i) => turn(i, 600));
  const input = await step(long, { memory }, 32768);
  const prompt = JSON.parse(misatoAsk(input, 'local').prompt) as { earlier?: Turn[] };
  assert.equal(prompt.earlier?.length, input.context?.length);
});

test('F-250-T02: a summary of text from outside is marked, and goes to the cloud only when such text may', async () => {
  const all = Array.from({ length: 12 }, (_, i) =>
    turn(i, 300, { source: `t${i}`, ...(i === 0 ? { tainted: true } : {}) }),
  );
  const input = (await step(all)) as StepInput;
  assert.deepEqual(input.summary, { text: 'A summary.', tainted: true });
  assert.match(misatoAsk(input, 'local').prompt, /"earlierSummary":\{"text":"A summary\.","tainted":true\}/);
  const cloud = (categories: Record<string, 'allow' | 'deny'>) =>
    cloudStepInput(input, { categories } as unknown as Parameters<typeof cloudStepInput>[1]).summary;
  assert.equal(cloud({ conversation: 'allow', 'tool-results-tainted': 'deny' }), undefined);
  assert.deepEqual(cloud({ conversation: 'allow', 'tool-results-tainted': 'allow' }), {
    text: 'A summary.',
    tainted: true,
  });
  // The mark stays when the summary rolls on past the outside text.
  const rolled = (await step([...all.slice(1), turn(12), turn(13)])) as StepInput;
  assert.match(misatoAsk(rolled, 'local').prompt, /"tainted":true\},"earlier"/);
});

test('F-250-T02: many older exchanges are summarised in pieces a small window can read', async () => {
  const prompts: string[] = [];
  await new RollingSummaries().summarize(
    Array.from({ length: 30 }, (_, i) => turn(i, 600)),
    async (_system, prompt) => (prompts.push(prompt), `summary ${prompts.length}`),
  );
  assert.ok(prompts.length > 1);
  for (const p of prompts) assert.ok(p.length <= 8000, `${p.length} characters`);
  assert.match(prompts.at(-1)!, /Summary so far:\nsummary /);
  assert.match(prompts.at(-1)!, /question 29 /);
});

test('F-250-T02: a summary cut off half-way keeps what it has, and the next turn goes on from there', async () => {
  const older = Array.from({ length: 40 }, (_, i) => ({ ...turn(i, 600), source: `h${i}` }));
  let calls = 0;
  const failing = async () => {
    if (++calls > 2) throw new Error('too slow');
    return `summary ${calls}`;
  };
  assert.equal((await sizeHistory(older, 4096, undefined, failing)).summary, 'summary 2');
});
