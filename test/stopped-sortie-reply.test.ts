// F-130-T50: a sortie stopped from the dashboard, the command line or Telegram while the model thinks ends there: no
// further turn, no action, no late reply. What already ran is still said. A real Runtime, a stand-in model, invented data.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ChatReply } from '../src/runtime-api.ts';
import type { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { TelegramApi, TelegramChannel } from '../src/telegram.ts';
import { thinking } from './fixtures/thinking-runtime.ts';

const ASK = 'Remind me to water the plants';
const add = (title: string) => ({
  action: { tool: 'reminders.add', args: { title, due: '2099-01-01T00:00:00Z' } },
});
const until = async (what: string, ok: () => unknown) => {
  for (const end = Date.now() + 20_000; !(await ok());) {
    assert.ok(Date.now() < end, `in time: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

/** The dashboard's own two requests: the message and the stop. */
async function dashboard(t: TestContext, runtime: Runtime) {
  const token = 'a'.repeat(32);
  const server = makeServer(runtime, token, { language: 'en', timeZone: 'Europe/Rome' });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  return async (path: string, json: object) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(json),
    });
    return (await res.json()) as ChatReply & { happened: { tool: string }[] };
  };
}

async function nothingLate(runtime: Runtime, id: string, reminders: number) {
  assert.equal((await runtime.sortie(id))!.status, 'revoked');
  assert.equal((await runtime.reminderPage()).items.length, reminders);
  assert.equal((await runtime.approvals()).length, 0);
  const kinds = (await runtime.events(id)).map((e) => e.kind);
  assert.ok(kinds.includes('spear') && !kinds.includes('misato.reply'), kinds.join());
}

test(
  'the dashboard stops a sortie while the model thinks: no turn, no action, no late reply',
  { timeout: 60_000 },
  async (t) => {
    const { runtime, waiting, turns } = await thinking(t);
    const post = await dashboard(t, runtime);
    const chat = post('/api/chat', { message: ASK, conversation: 'dashboard:one' });
    await until('the model thinks', () => waiting.length);
    const id = (await runtime.sorties(1))[0]!.id;
    await post(`/api/sorties/${id}/spear`, {});
    const said = await chat;
    assert.deepEqual([said.reply, said.error, turns()], [undefined, 'Stopped before it was answered.', 1]);
    await nothingLate(runtime, id, 0);
  },
);

test('what had run before the stop is still said', { timeout: 60_000 }, async (t) => {
  const { runtime, waiting, say, turns } = await thinking(t);
  const post = await dashboard(t, runtime);
  const chat = post('/api/chat', { message: ASK, conversation: 'dashboard:one' });
  await until('the first turn', () => waiting.length);
  say(add('Water the plants'));
  await until('the second turn', () => waiting.length);
  const id = (await runtime.sorties(1))[0]!.id;
  const stop = await post(`/api/sorties/${id}/spear`, {});
  assert.deepEqual(
    stop.happened.map((h) => h.tool),
    ['reminders.add'],
  );
  const said = await chat;
  assert.equal(said.reply, undefined);
  assert.equal(said.error, 'Stopped before it was answered. Already ran: reminders.add.');
  assert.equal(turns(), 2);
  await nothingLate(runtime, id, 1);
});

test('the command line stops it from its own process', { timeout: 60_000 }, async (t) => {
  const { runtime, home, waiting, turns } = await thinking(t);
  const chat = runtime.chat(ASK, 'cli');
  await until('the model thinks', () => waiting.length);
  const id = (await runtime.sorties(1))[0]!.id;
  await promisify(execFile)(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), 'spear', id], {
    env: { ...process.env, NERV_HOME: home },
  });
  const said = await chat;
  assert.deepEqual([said.reply, said.error, turns()], [undefined, 'Stopped before it was answered.', 1]);
  await nothingLate(runtime, id, 0);
});

test('Telegram stops it, and sends no late reply', { timeout: 60_000 }, async (t) => {
  const { runtime, home, waiting, turns } = await thinking(t);
  const [updates, sent]: [object[], string[]] = [[], []];
  const from = { id: 1 };
  const chat = { id: 1, type: 'private' };
  const api = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', async () => {
        const body = JSON.parse(raw || '{}') as { text?: string };
        if (req.url!.endsWith('/sendMessage')) sent.push(body.text!);
        const news = req.url!.endsWith('/getUpdates') ? updates.splice(0) : undefined;
        if (news && !news.length) await new Promise((r) => setTimeout(r, 30));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, result: news ?? { message_id: 7 } }));
      });
  });
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', done));
  const channel = new TelegramChannel({
    api: new TelegramApi('invented', `http://127.0.0.1:${(api.address() as AddressInfo).port}`),
    store: runtime,
    chatId: 1,
    statePath: join(home, 'telegram-state.json'),
    log: () => {},
  });
  await channel.start(50);
  t.after(async () => {
    await channel.stop();
    api.closeAllConnections();
    await new Promise((done) => api.close(done));
  });
  updates.push({ update_id: 1, message: { date: Math.floor(Date.now() / 1000), text: ASK, chat, from } });
  await until('the model thinks', () => waiting.length);
  const id = (await runtime.sorties(1))[0]!.id;
  const data = `spear:confirm:${id}`;
  updates.push({ update_id: 2, callback_query: { id: 'q', data, from, message: { message_id: 7, chat } } });
  await until('the stop', () => sent.some((s) => s.includes('Stopped S-')));
  await until('the end of the request', () => sent.some((s) => /could not finish|Done late/.test(s)));
  assert.ok(!sent.some((s) => s.includes('Done late')), sent.join(' | '));
  assert.ok(sent.some((s) => s.includes('Stopped before it was answered.')));
  assert.equal(turns(), 1);
  await nothingLate(runtime, id, 0);
});

test('a reply that was already on its way when the sortie was stopped is not recorded', async (t) => {
  const { runtime } = await thinking(t);
  const open = async (stop: boolean) => {
    const id = (await runtime.nervous.call('sorties.open', { title: ASK, source: 'misato' })) as string;
    if (stop) await runtime.spear(id, 'dashboard');
    await runtime.nervous.call('sorties.finish', { sortieId: id, status: 'done', reply: 'Done late.' });
    return (await runtime.events(id)).some((e) => e.kind === 'misato.reply');
  };
  assert.deepEqual([await open(false), await open(true)], [true, false]);
});

test(
  'an answer from another main base after the stop is neither shown nor recorded',
  { timeout: 60_000 },
  async (t) => {
    const { runtime } = await thinking(t);
    const base = { id: 'base-b', name: 'Base B' };
    runtime.setDispatch(async (_message, _conversation, sent) => {
      await sent(base);
      await runtime.spear((await runtime.sorties(1))[0]!.id, 'dashboard');
      return { sortieId: 'there', reply: 'Done late.', steps: [], waiting: [], base };
    });
    const said = await runtime.chat(ASK, 'cli');
    assert.deepEqual([said.reply, said.error], [undefined, 'Stopped before it was answered.']);
    await nothingLate(runtime, said.sortieId, 0);
  },
);
