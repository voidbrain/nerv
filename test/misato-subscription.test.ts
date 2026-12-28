// F-154-T08: a real Runtime where Misato answers by the owner's Claude subscription. The program and the local model are
// stand-ins, with invented data; the real claude is never started in a test.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MisatoRoute } from '../src/misato-routes.ts';
import { offeredRoutes } from '../src/offered-routes.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { standInClaude } from './fixtures/stand-in-claude.ts';

const T = { timeout: 60_000, skip: process.platform === 'win32' && 'no Claude subscription on Windows yet' };

async function ended(program: ReturnType<typeof standInClaude>) {
  for (let i = 0; i < 100 && program.running().length; i++) await new Promise((done) => setTimeout(done, 50));
}

async function base(t: TestContext, subscription: object | undefined, more: object = {}) {
  const program = standInClaude();
  const before = process.env.NERV_TEST_CLAUDE;
  process.env.NERV_TEST_CLAUDE = program.bin;
  let local = 0;
  const server = createServer((req, res) => {
    let body = '';
    req
      .on('data', (c) => (body += c))
      .on('end', () => {
        if (body.includes('request')) local++;
        res.setHeader('content-type', 'application/json');
        const content = JSON.stringify({ reply: 'From the local model.' });
        res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-subscription-'));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const models = { local: { baseUrl, model: 'invented-model' }, ...(subscription ? { subscription } : {}), ...more };
  writeFileSync(join(home, 'config.json'), JSON.stringify({ models }));
  new Store(join(home, 'nerv.sqlite'), undefined, { home }).close();
  const runtime = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  t.after(async () => {
    await runtime.close();
    if (before === undefined) delete process.env.NERV_TEST_CLAUDE;
    else process.env.NERV_TEST_CLAUDE = before;
    server.closeAllConnections();
    server.close();
    rmSync(home, { recursive: true, force: true });
    await ended(program);
    program.remove();
  });
  await runtime.ready();
  const ask = async (message: string, route?: MisatoRoute, conversation = 'panel') => {
    const by: string[] = [];
    const stop = {
      signal: new AbortController().signal,
      opened: () => undefined,
      answered: (r: string) => by.push(r),
      ...(route ? { route } : {}),
    };
    const { reply } = (await runtime.chat(message, conversation, { stop })) as { reply?: string };
    return { reply: reply ?? '', by };
  };
  return { program, runtime, home, ask, local: () => local };
}
const SET = { roles: { misato: { route: 'subscription' } } };

test('one question goes to the subscription and the next one stays here', T, async (t) => {
  const b = await base(t, { enabled: true });
  assert.deepEqual(await offeredRoutes(b.home), ['local', 'claude-subscription']);
  assert.deepEqual(await b.ask('What is a relay?', 'claude-subscription'), {
    ...{ reply: 'From the subscription.', by: ['claude-subscription'] },
  });
  assert.deepEqual(await b.ask('What is a diode?'), { reply: 'From the local model.', by: ['local'] });
  await b.ask('What is a coil?', 'claude-subscription');
  assert.equal(b.program.starts(), 1, 'the same program');
  await b.runtime.close();
  await ended(b.program);
  assert.deepEqual(b.program.running(), [], 'it ends with NERV');
});

test('off, it is not offered and never started', { timeout: 60_000 }, async (t) => {
  const b = await base(t, undefined);
  assert.deepEqual(await offeredRoutes(b.home), ['local']);
  const { reply } = await b.ask('What is a relay?', 'claude-subscription');
  assert.match(
    reply,
    process.platform === 'win32'
      ? /not available on Windows\. With "Local"/
      : /subscription is off in NERV\. With "Local"/,
  );
  assert.deepEqual([b.program.starts(), b.local()], [0, 0]);
});

test('as the own route of Misato it answers, and its limit is never answered by another route', T, async (t) => {
  const b = await base(t, { enabled: true }, SET);
  assert.equal((await b.ask('What is a relay?')).reply, 'From the subscription.');
  b.program.behaves({ limit: { status: 'rejected', resetsAt: 4_000_000_000 }, error: 'You have hit your limit' });
  const { reply } = await b.ask('Che cosa è un diodo e a cosa serve?');
  assert.match(reply, /abbonamento Claude è al limite\. Si rinnova/);
  assert.equal(b.local(), 0);
});

test('only what may go to a cloud goes there, and another base cannot use it', T, async (t) => {
  const b = await base(t, { enabled: true }, SET);
  const args = { title: 'Water the plants', due: '2099-01-01T08:00:00Z' };
  b.program.behaves({ answer: JSON.stringify({ action: { tool: 'reminders.add', args } }) });
  await b.ask('Remind me to water the plants on 1 January 2099 at 9');
  const asked = () => b.program.heard().filter((h) => h !== '/clear').length;
  assert.equal(asked(), 1, 'the result of the tool is not sent');
  b.program.behaves({});
  const { reply } = await b.ask('What is a relay?', undefined, 'kaji:n-0002');
  assert.match(reply, /only for questions asked on this base/);
  assert.deepEqual([asked(), b.local()], [1, 0]);
});

test(
  'text that came from another base goes to it neither in the nightly summary nor as an earlier message',
  T,
  async (t) => {
    const cloud = {
      provider: 'anthropic',
      enabled: false,
      model: 'claude-haiku-5-5',
      categories: { conversation: 'allow' },
    };
    const b = await base(t, { enabled: true }, { cloud, ...SET });
    await b.ask('The word of the other base is zanzibar', undefined, 'kaji:n-0002');
    assert.deepEqual(await b.runtime.consolidate(new Date(Date.now() + 1000)), {
      ...{ summary: '', exchanges: 1, proposed: 0, skipped: 0 },
    });
    const heard = () => b.program.heard().filter((h) => h !== '/clear');
    assert.deepEqual(heard(), [], 'nothing else to sum up, so it is not asked');
    // The owner's own question that another base answered: its answer came from there.
    let sortieId = '';
    const stop = {
      signal: new AbortController().signal,
      opened: (id: string) => (sortieId = id),
      route: 'local' as const,
    };
    await b.runtime.chat('The word that came back is samarkand', 'panel', { stop });
    const { nervous } = b.runtime as unknown as { nervous: { call(method: string, params: object): Promise<unknown> } };
    const answered = { base: { id: 'N-0002', name: 'Other' }, sortieId: 'S-0001' };
    await nervous.call('misato.note', { sortieId, kind: 'kaji.answered', payload: answered });
    await b.ask('The colour is teal');
    await b.ask('What did I say?');
    assert.match(heard().at(-1)!, /teal/);
    await b.runtime.consolidate(new Date(Date.now() + 2000));
    assert.match(heard().at(-1)!, /exchanges.*teal/s);
    assert.doesNotMatch(heard().join('\n'), /zanzibar|samarkand/);
  },
);

test(
  'what was sent as Local goes to it neither later nor in the nightly summary, and an answer keeps its route',
  T,
  async (t) => {
    const cloud = {
      provider: 'anthropic',
      enabled: false,
      model: 'claude-haiku-5-5',
      categories: { conversation: 'allow' },
    };
    const b = await base(t, { enabled: true }, { cloud, ...SET });
    await b.ask('The invented word is zanzibar', 'local');
    b.program.behaves({ answer: JSON.stringify({ ask: 'Which relay?' }) });
    await b.ask('The colour is teal, what is a relay?', 'claude-subscription');
    b.program.behaves({});
    assert.match((await b.ask('The blue one', 'local')).reply, /request made with Claude/);
    assert.equal((await b.ask('The blue one')).reply, 'From the subscription.');
    await b.runtime.consolidate(new Date(Date.now() + 1000));
    assert.match(b.program.heard().join('\n'), /exchanges.*teal/s);
    assert.doesNotMatch(b.program.heard().join('\n'), /zanzibar/);
    assert.equal(b.local(), 1);
  },
);
