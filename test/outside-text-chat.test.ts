// B-585 across the join: a message in the chat, the conversation it carries, the gate and the owner's card. The planner is
// a stub that always proposes the same reminder, as one that obeys a mail would. All data here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const DUE = '2099-01-15T09:00:00Z';

/** One exchange of an earlier message: what `tool` returned, and the reply. */
function earlier(store: Store, conversation: string, tool: string, result: unknown) {
  const id = store.ledger.openSortie('misato', 'Fixture question', 'trusted');
  store.ledger.note(id, 'misato.request', { text: 'Fixture question', conversation });
  const { actionId } = store.ledger.propose(id, { tool: 'reminders.list', args: {}, stage: 'production' });
  store.ledger.finished(id, actionId, tool, { result });
  store.ledger.intake(id, `tool:${tool}`, 'tainted');
  store.ledger.reply(id, 'Fixture answer');
  store.ledger.close(id, 'done');
}

test('B-585: the message after a mail gets a card for a new reminder; after his own reminders, or in a new conversation, none', async () => {
  const model = createServer((req, res) => {
    let body = '';
    req
      .on('data', (c) => (body += c))
      .on('end', () => {
        const last = (JSON.parse(body || '{}') as { messages?: { content: string }[] }).messages?.at(-1)?.content;
        if (!last?.startsWith('{')) return void res.writeHead(404).end('{}');
        const about = (JSON.parse(last) as { request: string }).request.replace('remember to ', '');
        const content = last.includes('"outcome":"grant"')
          ? '{"reply":"Done."}'
          : JSON.stringify({ action: { tool: 'reminders.add', args: { title: about, due: DUE } } });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-outside-'));
  const baseUrl = `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`;
  writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { local: { baseUrl, model: 'gemma4:12b' } } }));
  const path = join(home, 'nerv.sqlite');
  const seed = new Store(path, undefined, { home });
  earlier(seed, 'dashboard:mail', 'gmail.read', { tainted: true, from: 'sender@example.test', subject: 'Weekly sync' });
  earlier(seed, 'dashboard:own', 'reminders.list', { items: [] });
  seed.close();
  const runtime = new Runtime(path, undefined, home);
  try {
    await runtime.ready();
    const say = async (message: string, conversation: string) => {
      await runtime.chat(message, conversation);
      const { items } = await runtime.reminderPage(0, 50);
      return items.map((r) => r.title);
    };
    assert.deepEqual(
      await say('remember to water the mint', 'dashboard:mail'),
      [],
      'nothing is written before the card',
    );
    const cards = (await runtime.approvals()) as { id: string; card: { args: unknown; reason: string } }[];
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0]!.card.args, { title: 'water the mint', due: DUE });
    assert.match(cards[0]!.card.reason, /mail "Weekly sync" from "sender@example\.test"/);
    assert.deepEqual(await say('remember to charge the drone', 'dashboard:own'), ['charge the drone']);
    assert.equal((await say('remember to order filament', 'dashboard:fresh')).length, 2);
    assert.equal(((await runtime.approvals()) as unknown[]).length, 1, 'no other card');
  } finally {
    await runtime.close();
    await new Promise<void>((done) => {
      model.close(() => done());
      model.closeAllConnections();
    });
    rmSync(home, { recursive: true, force: true });
  }
});
