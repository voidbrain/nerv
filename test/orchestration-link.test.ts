// F-193-T13, the join: a piece's model call goes nervous process -> coordinator -> brain -> model and back, with its
// abort. A fake local model on 127.0.0.1; no real model, no cloud.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PieceModelLink, PieceModelRelay } from '../src/orchestration-link.ts';
import type { PieceModelAsk } from '../src/orchestration-turns.ts';
import { ProcessClient } from '../src/process-client.ts';
import { Runtime } from '../src/runtime.ts';
import { OWNER_SOURCE, Store } from '../src/store.ts';

const ask: PieceModelAsk = {
  sortieId: 's-1',
  role: 'coder',
  pilot: { id: 'planner', name: 'Planner', model: 'invented-model:1b', stage: 'production' },
  system: 'Answer in JSON.',
  prompt: '{"goal":"Neutral."}',
  tainted: false,
  used: [],
};
async function fakeModel(answer: (body: { messages: { content: string }[] }, res: ServerResponse) => void) {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c)).on('end', () => answer(JSON.parse(raw), res));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
const say = (res: ServerResponse, value: object) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      model: 'invented-model:1b',
      choices: [{ message: { role: 'assistant', content: JSON.stringify(value) }, finish_reason: 'stop' }],
    }),
  );
};
const homeWith = (config: object) => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-piece-link-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  return home;
};

test('F-193-T13: an abort in the nervous process reaches the brain; a late or unknown answer is dropped', async () => {
  const aborted: string[] = [];
  let answer = (_: { text: string }) => {};
  const link = new PieceModelLink((m) => void relay.handle(m));
  const relay = new PieceModelRelay({
    call: () => new Promise((done) => (answer = done)),
    abort: (id) => aborted.push(id),
    reply: async (r) => link.answered(r),
  });
  const stop = new AbortController();
  const pending = link.ask(ask, stop.signal);
  await new Promise(setImmediate);
  stop.abort();
  await assert.rejects(pending, /aborted/);
  assert.equal(aborted.length, 1);
  answer({ text: 'too late' });
  await new Promise(setImmediate);
  const next = link.ask(ask, new AbortController().signal);
  await new Promise(setImmediate);
  answer({ text: '{"reply":"ok"}' });
  assert.deepEqual(await next, { text: '{"reply":"ok"}' });
});

test('F-193-T13: the brain drops the model connection when a piece call is aborted, and refuses outside text to the cloud', async () => {
  let closed = () => {};
  const dropped = new Promise<void>((done) => (closed = done));
  let arrived = () => {};
  const waiting = new Promise<void>((done) => (arrived = done));
  const model = await fakeModel((_, res) => {
    res.on('close', closed);
    arrived();
  });
  const home = homeWith({ models: { local: { baseUrl: model.baseUrl, model: 'invented-model:1b' } } });
  const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [home], 'brain', 10_000);
  try {
    const call = brain.call('orchestration.turn', { ...ask, callId: 'c-1' });
    await waiting;
    await brain.call('orchestration.abort', { callId: 'c-1' });
    await dropped;
    const { value } = (await call) as { value: { error?: string } };
    assert.ok(value.error);
    const cloud = { ...ask, callId: 'c-2', tainted: true, pilot: { ...ask.pilot, route: 'cloud' } };
    const refused = (await brain.call('orchestration.turn', cloud)) as { value: { error?: string } };
    assert.match(refused.value.error ?? '', /taint|cloud/i);
  } finally {
    await brain.close();
    model.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-193-T13: the service builds the runner and starts no plan; a run it is told to start goes through every process', async () => {
  const seen: string[] = [];
  const model = await fakeModel((body, res) => {
    seen.push(body.messages[0]!.content);
    const tools = body.messages[0]!.content.includes('reminders.list');
    say(res, tools ? { reply: 'Nothing to change.' } : { verdict: 'approve', findings: 'Fine.' });
  });
  const home = homeWith({
    models: { local: { baseUrl: model.baseUrl, model: 'invented-model:1b' } },
    pilots: [
      {
        id: 'planner',
        name: 'Planner',
        domain: 'agenda',
        keywords: ['agenda'],
        model: 'invented-model:1b',
        stage: 'test',
      },
    ],
  });
  const path = join(home, 'nerv.sqlite');
  let store = new Store(path, undefined, { home });
  const run = store.orchestration.createRun({
    sortieId: store.ledger.openSortie(OWNER_SOURCE, 'a large request', 'trusted'),
    plan: { pieces: [{ id: 'a', goal: 'Look.', dependsOn: [], items: [], domain: 'agenda' }] },
  });
  store.close();
  const status = () => {
    store = new Store(path, undefined, { home });
    try {
      return store.orchestration.run(run)!.status;
    } finally {
      store.close();
    }
  };
  try {
    for (const start of [false, true]) {
      const runtime = new Runtime(path, undefined, home, start ? { orchestrationRun: run } : {});
      await runtime.ready();
      const until = Date.now() + (start ? 20_000 : 500);
      while (Date.now() < until && !(start && seen.length >= 2)) await new Promise((r) => setTimeout(r, 50));
      if (start) await new Promise((r) => setTimeout(r, 300));
      const usage = await runtime.modelUsage();
      await runtime.close();
      assert.equal(status(), start ? 'completed' : 'planned');
      assert.equal(seen.length, start ? 2 : 0);
      assert.equal(usage.items.length, start ? 2 : 0, 'each call is in the usage record');
    }
  } finally {
    model.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-193-T13: an abort that arrives before its call stops it; a cloud pilot stops at the monthly limit and at what the owner keeps home', async () => {
  let asked = 0;
  const model = await fakeModel((_, res) => {
    asked++;
    say(res, { reply: 'x' });
  });
  const home = homeWith({
    models: {
      local: { baseUrl: model.baseUrl, model: 'invented-model:1b' },
      cloud: { provider: 'anthropic', model: 'invented-cloud', enabled: true },
    },
  });
  writeFileSync(join(home, 'scrolls.json'), JSON.stringify({ localOnly: ['docs.show'] }));
  writeFileSync(join(home, 'anthropic-key'), 'invented-key-for-tests-only', { mode: 0o600 });
  const brain = new ProcessClient(new URL('../src/brain-process.ts', import.meta.url), [home], 'brain', 10_000);
  const turn = async (params: object) =>
    ((await brain.call('orchestration.turn', { ...ask, ...params })) as { value: object }).value;
  try {
    await brain.call('orchestration.abort', { callId: 'c-3' });
    assert.deepEqual(await turn({ callId: 'c-3' }), { error: 'The model call was aborted.' });
    const pilot = { ...ask.pilot, route: 'cloud' };
    const limited = (await turn({ callId: 'c-4', pilot })) as { error: string; cloudLimit?: boolean };
    assert.match(limited.error, /no monthly limit is set/);
    assert.equal(limited.cloudLimit, true);
    for (const [tool, why] of [
      ['docs.show', /Scrolls keep tool "docs\.show" on the machine/],
      ['weather.forecast', /tool results may not be sent/],
    ] as const) {
      const kept = await turn({ callId: `c-${tool}`, pilot, used: [{ tool, tainted: false }] });
      assert.match((kept as { error: string }).error, why);
      assert.ok(!('cloudLimit' in kept));
    }
    assert.equal(asked, 0, 'no refused call falls back to the local model');
  } finally {
    await brain.close();
    model.close();
    rmSync(home, { recursive: true, force: true });
  }
});
