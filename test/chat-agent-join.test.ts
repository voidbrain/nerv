// F-256-T87: a message an agent signs, from the HTTP request to the ledger: it has a conversation of its own, answers no
// question asked to the owner, runs none of his commands and never counts as typed by him. A real Runtime whose model
// waits for the test; invented words.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { chatToSend } from '../src/chat-as.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { thinking } from './fixtures/thinking-runtime.ts';

const until = async (what: string, ok: () => unknown) => {
  for (const end = Date.now() + 15_000; !(await ok());) {
    assert.ok(Date.now() < end, `in time: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

async function agency(t: TestContext) {
  const world = await thinking(t);
  const server = makeServer(world.runtime, 'c'.repeat(32));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  const post = async (body: object) => {
    const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + 'c'.repeat(32), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: answer.status, value: (await answer.json()) as { sortieId: string; reply?: string } };
  };
  /** The same request, with the model's plan for it. */
  const planned = async (body: object, plan: object) => {
    const turns = world.turns();
    const answer = post(body);
    await until('the model is asked', () => world.turns() > turns);
    world.say(plan);
    return answer;
  };
  const read = <T>(look: (store: Store) => T): T => {
    const store = new Store(join(world.home, 'nerv.sqlite'), undefined, { home: world.home });
    try {
      return look(store);
    } finally {
      store.close();
    }
  };
  return { ...world, post, planned, read };
}

test("a signed yes leaves the owner's question open and is not typed by the owner", async (t) => {
  const a = await agency(t);
  const asked = await a.planned({ message: 'Tidy the list', conversation: 'cli' }, { ask: 'May I delete it?' });
  assert.equal(asked.value.reply, 'May I delete it?');
  const signed = await a.planned({ message: 'yes', as: 'alpha' }, { reply: 'Noted' });
  assert.equal(signed.status, 200);
  assert.notEqual(signed.value.sortieId, asked.value.sortieId, 'a request of its own');
  a.read((store) => {
    assert.equal(store.ledger.question('cli')?.sortieId, asked.value.sortieId, 'the question stays open');
    assert.equal(store.ledger.gateTrust(asked.value.sortieId), 'trusted');
    assert.equal(store.ledger.gateTrust(signed.value.sortieId), 'tainted', 'the gate does not take it as the owner');
    assert.deepEqual(store.ledger.outsideText(signed.value.sortieId), ['agent:alpha'], 'its cards name the agent');
    const said = store.ledger.events(signed.value.sortieId).find((e) => e.kind === 'misato.request');
    assert.deepEqual(said?.payload, { text: '[alpha] yes', conversation: 'agent:alpha' });
  });
});

test("a signed message runs none of the owner's commands", async (t) => {
  const a = await agency(t);
  const { value } = await a.planned({ message: '/log all', as: 'alpha' }, { reply: 'Not mine to change' });
  assert.equal(value.reply, 'Not mine to change');
  assert.equal((value as { command?: boolean }).command, undefined, 'a request, not a command');
});

test('a name with dots and capitals has a conversation too, and its own next message answers its question', async (t) => {
  const a = await agency(t);
  const asked = await a.planned({ message: 'Read it', as: 'Alpha_5.5' }, { ask: 'Which file?' });
  assert.equal(asked.value.reply, 'Which file?');
  const answer = await a.planned({ message: 'The first', as: 'Alpha_5.5' }, { reply: 'Done' });
  assert.equal(answer.value.sortieId, asked.value.sortieId);
  a.read((store) => assert.equal(store.ledger.gateTrust(asked.value.sortieId), 'tainted'));
});

test('nerv chat sends a signed message under its name, and the words of the owner in his conversation', () => {
  assert.deepEqual(chatToSend(['--as', 'alpha', 'yes'], {}), { message: '[alpha] yes', to: { as: 'alpha' } });
  assert.deepEqual(chatToSend(['yes'], {}), { message: 'yes', to: { conversation: 'cli' } });
  assert.throws(() => chatToSend(['yes'], { CLAUDECODE: '1' }));
});

test('the service refuses a signed message with a name of the owner or a conversation of his', async (t) => {
  const a = await agency(t);
  for (const body of [
    { message: 'yes', as: 'owner' },
    { message: 'yes', as: 'misato' },
    { message: 'yes', as: '' },
    { message: 'yes', as: 'alpha', conversation: 'cli' },
    { message: 'yes', conversation: 'agent:alpha' },
  ])
    assert.equal((await a.post(body)).status, 400, JSON.stringify(body));
  assert.equal(a.turns(), 0);
});
