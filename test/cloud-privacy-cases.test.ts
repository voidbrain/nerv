import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cloudStepInput, type CloudCategories } from '../src/cloud-privacy.ts';
import { misatoAsk, type StepInput } from '../src/misato.ts';
import { complete, type CloudRoute } from '../src/model.ts';
// F-156-T03: Italian and English requests through a fake cloud route that records what it receives. A denied
// category is absent from the recorded request; an allowed one is present. All data is invented.
const cases: { name: string; input: StepInput; secrets: Record<string, string> }[] = [
  {
    name: 'Italian: memory, Grover and a tainted result',
    input: {
      request: 'quanto è umido il terrario oggi?',
      history: [
        { tool: 'grover.readings', args: {}, outcome: 'grant', result: { text: 'umidità inventata 71%' } },
        { tool: 'reminders.add', args: { title: 'visita inventata venerdì alle 14' }, outcome: 'approval' },
        {
          tool: 'web.fetch',
          args: {},
          outcome: 'grant',
          result: { text: 'pagina inventata non fidata' },
          tainted: true,
        },
      ],
      tools: [],
      now: '2030-01-01T10:00:00.000Z',
      timeZone: 'Europe/Rome',
      language: 'it',
      context: [{ request: 'domanda inventata di ieri', reply: 'risposta inventata' }],
      memory: [
        { id: 'f1', text: 'fatto inventato: il terrario è in salotto', shareable: true, tainted: false },
        { id: 's1', text: 'riassunto inventato della settimana', shareable: true, tainted: false, kind: 'summary' },
      ],
    },
    secrets: {
      grover: 'umidità inventata',
      reminders: 'visita inventata venerdì',
      'tool-results-tainted': 'pagina inventata',
      conversation: 'domanda inventata di ieri',
      'memory-facts': 'il terrario è in salotto',
      'memory-summaries': 'riassunto inventato',
    },
  },
  {
    name: 'English: memory, Grover and a tainted result',
    input: {
      request: 'how humid is the terrarium today?',
      history: [
        { tool: 'grover.readings', args: {}, outcome: 'grant', result: { text: 'invented humidity 64%' } },
        { tool: 'mail.read', args: {}, outcome: 'grant', result: { text: 'invented untrusted mail' }, tainted: true },
      ],
      tools: [],
      now: '2030-01-01T10:00:00.000Z',
      timeZone: 'Europe/Rome',
      language: 'en',
      context: [{ request: 'invented question from yesterday', reply: 'invented answer' }],
      memory: [
        { id: 'f1', text: 'invented fact: the terrarium is in the hall', shareable: true, tainted: false },
        { id: 's1', text: 'invented weekly summary', shareable: true, tainted: false, kind: 'summary' },
      ],
    },
    secrets: {
      grover: 'invented humidity',
      'tool-results-tainted': 'invented untrusted mail',
      conversation: 'invented question from yesterday',
      'memory-facts': 'the terrarium is in the hall',
      'memory-summaries': 'invented weekly summary',
    },
  },
];
const cloud: CloudRoute = { provider: 'anthropic', model: 'cloud-model', enabled: true, monthlyLimitEur: 5 };
test('Italian and English: denied categories are absent from what the cloud receives, allowed ones present', async () => {
  const received: string[] = [];
  const provider = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push(body);
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        id: 'msg_neutral',
        type: 'message',
        role: 'assistant',
        model: 'cloud-model',
        content: [{ type: 'text', text: '{"reply":"ok"}' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      }),
    );
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  const port = (provider.address() as { port: number }).port;
  const send = async (input: StepInput, categories: CloudCategories) => {
    const on = { ...cloud, categories };
    await complete(misatoAsk(cloudStepInput(input, on), 'cloud'), { cloud: on }, 'neutral-test-key', {
      timeoutMs: 2000,
      cloudBaseUrl: `http://127.0.0.1:${port}`,
    });
    return received.at(-1)!;
  };
  try {
    for (const c of cases) {
      // Everything denied but the question: a needed tool result refuses the call, so nothing is sent at all.
      const before = received.length;
      await assert.rejects(send(c.input, {}), /may not be sent to the cloud/, c.name);
      assert.equal(received.length, before, `${c.name}: nothing reached the cloud`);
      // Without the tool results the plan is possible: memory and conversation are removed, the question stays.
      const plain = await send({ ...c.input, history: [] }, {});
      assert.match(plain, new RegExp(c.input.request.slice(0, 20)), c.name);
      for (const [category, text] of Object.entries(c.secrets))
        assert.doesNotMatch(plain, new RegExp(text), `${c.name}: ${category} denied, so absent`);
      // Everything allowed by name: each category is present.
      const all = await send(c.input, {
        conversation: 'allow',
        grover: 'allow',
        'tool-results': 'allow',
        'tool-results-tainted': 'allow',
        'memory-facts': 'allow',
        'memory-summaries': 'allow',
        reminders: 'allow',
      });
      for (const [category, text] of Object.entries(c.secrets))
        assert.match(all, new RegExp(text), `${c.name}: ${category} allowed, so present`);
      // Allowed one at a time, with the tool results kept out: only that one appears.
      for (const category of ['conversation', 'memory-facts', 'memory-summaries'] as const) {
        const one = await send({ ...c.input, history: [] }, { [category]: 'allow' });
        for (const [other, text] of Object.entries(c.secrets))
          if (other === category) assert.match(one, new RegExp(text), `${c.name}: ${other} allowed`);
          else assert.doesNotMatch(one, new RegExp(text), `${c.name}: ${other} still denied`);
      }
    }
  } finally {
    await new Promise<void>((r) => provider.close(() => r()));
  }
});
