// F-250-T03 (owner 2026-12-27: "why in misato chat … i cannot see more than 1h?"): what was said with Misato is read
// back page by page, from every conversation, while what she sees stays as it was. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { saidBefore } from '../src/conversation-reads.ts';
import { memoryLine, olderPage, saidAt, saidFrom } from '../src/older-messages.ts';
import { MAX_FRAME_BYTES } from '../src/rpc.ts';

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

/** An exchange as the service records it, `at` minutes ago. */
function said(store: Store, conversation: string, request: string, reply: string, at: number): string {
  const id = store.ledger.openSortie('misato', request.slice(0, 200), 'trusted', minutesAgo(at));
  store.ledger.note(id, 'misato.request', { text: request, conversation }, minutesAgo(at));
  store.ledger.reply(id, reply, minutesAgo(at));
  store.ledger.close(id, 'done');
  return id;
}

test('F-250-T03: the ledger gives what was said in pages, newest first, and nothing of the brief', () => {
  const store = new Store(':memory:');
  try {
    for (let i = 0; i < 50; i++)
      said(store, i % 2 ? 'dashboard:one' : 'telegram:42', `Ask ${i}`, `Answer ${i}`, 5000 - i);
    const brief = store.ledger.openSortie('hyuga', 'Brief', 'trusted');
    store.ledger.note(brief, 'misato.request', { text: 'Neutral brief' });
    const texts: string[] = [];
    let before: number | undefined;
    let pages = 0;
    do {
      const page = saidBefore(store.db, before);
      assert.ok(page.events.length <= 40);
      texts.unshift(...page.events.map((e) => (e.payload as { text: string }).text));
      before = page.next ?? undefined;
      pages++;
    } while (before !== undefined);
    assert.equal(pages, 3);
    assert.deepEqual(texts, Array.from({ length: 50 }, (_, i) => [`Ask ${i}`, `Answer ${i}`]).flat());
    assert.equal(saidBefore(store.db).events.at(-1)?.conversation, 'dashboard:one');
    assert.throws(() => saidBefore(store.db, 0));

    // The longest messages, in letters of three bytes: a page still fits one call between NERV's processes.
    for (let i = 0; i < 6; i++) said(store, 'dashboard:one', '語'.repeat(4000), '語'.repeat(4000), 1);
    const long = saidBefore(store.db);
    assert.ok(long.events.length >= 1 && long.next);
    assert.ok(Buffer.byteLength(JSON.stringify(long)) < MAX_FRAME_BYTES);
  } finally {
    store.close();
  }
});

test('F-250-T03: a message whose text is no longer kept (F-137) is left out, and the page still opens', () => {
  const store = new Store(':memory:');
  try {
    const old = store.ledger.openSortie('misato', 'Neutral old ask', 'trusted', minutesAgo(9));
    store.db
      .prepare("INSERT INTO events(sortie_id,kind,payload,created) VALUES(?,'misato.request','{}',?)")
      .run(old, minutesAgo(9).toISOString());
    said(store, 'dashboard:one', 'Neutral ask', 'Neutral answer', 5);
    const page = saidBefore(store.db);
    assert.deepEqual(
      page.events.map((e) => (e.payload as { text: string }).text),
      ['Neutral ask', 'Neutral answer'],
    );
    assert.equal(page.next, null);
  } finally {
    store.close();
  }
});

test('F-250-T03: messages blanked by the nightly prune (F-137-T03) and one nobody can read do not stand in the way', () => {
  const store = new Store(':memory:');
  try {
    const record = (minutes: number, request: string, reply: string) => {
      const id = store.ledger.openSortie('misato', 'Neutral', 'trusted', minutesAgo(minutes));
      const add = store.db.prepare('INSERT INTO events(sortie_id,kind,payload,created) VALUES(?,?,?,?)');
      add.run(id, 'misato.request', request, minutesAgo(minutes).toISOString());
      add.run(id, 'misato.reply', reply, minutesAgo(minutes).toISOString());
    };
    said(store, 'cli', 'Neutral first', 'Neutral first answer', 9);
    // As src/retention.ts leaves an exchange: its shape, and a mark in place of each text.
    record(8, '{"text":"…","conversation":"…"}', '{"text":"…"}');
    record(7, 'not json', '{"text":"Neutral answer to a lost ask"}');
    said(store, 'dashboard:one', 'Neutral ask', 'Neutral answer', 5);
    const page = saidBefore(store.db);
    assert.deepEqual(
      page.events.map((e) => [(e.payload as { text: string }).text, e.conversation]),
      [
        ['Neutral first', 'cli'],
        ['Neutral first answer', 'cli'],
        ['Neutral answer to a lost ask', null],
        ['Neutral ask', 'dashboard:one'],
        ['Neutral answer', 'dashboard:one'],
      ],
    );
    assert.equal(page.next, null);
    // The newest page also asks what Misato still sees.
    assert.equal(store.ledger.conversation('dashboard:one').length, 1);
  } finally {
    store.close();
  }
});

test('F-250-T03: a page is found by an index, however long the history is', () => {
  const store = new Store(':memory:');
  try {
    const asked: string[] = [];
    const prepare = store.db.prepare.bind(store.db);
    store.db.prepare = (sql) => (asked.push(sql), prepare(sql));
    saidBefore(store.db);
    store.db.prepare = prepare;
    const plan = asked.flatMap((sql) =>
      (prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((p) => p.detail),
    );
    assert.equal(plan.filter((d) => /^SEARCH e USING INDEX events_kind_sequence/.test(d)).length, 4, plan.join('; '));
    assert.ok(
      plan.some((d) => /^SEARCH r USING INDEX events_sortie/.test(d)),
      plan.join('; '),
    );
    assert.ok(!plan.some((d) => /^SCAN (events|r|s)\b/.test(d)), plan.join('; '));
  } finally {
    store.close();
  }
});

test('F-250-T03: GET /api/chat/history, with the sign-in of the chat, says where each line was said', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-older-'));
  const file = join(home, 'nerv.sqlite');
  const store = new Store(file);
  said(store, 'telegram:4242', 'From the phone', 'Seen', 3000);
  said(store, 'cli', 'From the shell', 'Seen', 2000);
  said(store, 'dashboard:other', 'From another tab', 'Seen', 1000);
  const old = said(store, 'dashboard:here', 'Here, long ago', 'Seen', 300);
  const now = said(store, 'dashboard:here', 'Here, just now', 'Seen', 1);
  store.close();
  const runtime = new Runtime(file, undefined, home);
  const token = 'o'.repeat(32);
  const server = makeServer(runtime, token, { language: 'en' });
  await runtime.ready();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chat/history`;
  const get = (query: string, bearer = token) => fetch(url + query, { headers: { authorization: 'Bearer ' + bearer } });
  try {
    assert.equal((await get('?conversation=dashboard:here', 'x'.repeat(32))).status, 401);
    for (const bad of [
      '',
      '?conversation=telegram:4242',
      '?conversation=dashboard:here&before=0',
      '?conversation=dashboard:here&before=1e3',
      '?conversation=dashboard:here&before=5&before=6',
      '?conversation=dashboard:here&limit=9',
    ])
      assert.equal((await get(bad)).status, 400, bad);
    const response = await get('?conversation=dashboard:here');
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(!text.includes('4242') && !text.includes('dashboard:'), 'no id of a chat leaves the service');
    const body = JSON.parse(text);
    assert.deepEqual(
      body.events.map((e: { channel: string }) => e.channel),
      ['telegram', 'telegram', 'terminal', 'terminal', 'chat', 'chat', 'here', 'here', 'here', 'here'],
    );
    assert.equal(body.next, null);
    assert.deepEqual(body.remembers, [now], 'she still sees only the last one');
    const page = olderPage(body, 'it');
    assert.deepEqual(
      page.lines.map((l) => saidFrom(l.from, 'it')),
      ['Telegram', 'Telegram', 'terminale', 'terminale', "un'altra chat", "un'altra chat", '', '', '', ''],
    );
    assert.equal(page.lines.at(-4)?.exchange, old);
    const earlier = await (await get(`?conversation=dashboard:here&before=${body.events[2].sequence}`)).json();
    assert.deepEqual([earlier.events.length, earlier.remembers], [2, undefined]);
  } finally {
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
    await runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-250-T03: one line marks where her memory begins, or that she sees none of it', () => {
  const lines = [{ exchange: 'a' }, { exchange: 'a' }, { exchange: 'b' }, { exchange: 'b' }, {}];
  const at = (seen: string[] | null, of: { exchange?: string }[] = lines) =>
    memoryLine(of, seen && new Set(seen), 'en');
  assert.equal(at(['b'])?.at, 2);
  assert.match(at(['b'])!.text, /^From here on Misato remembers/);
  assert.equal(at([])?.at, 4, 'before the question that still waits');
  assert.match(at([])!.text, /^Misato no longer sees/);
  assert.equal(at(['a', 'b']), null, 'she sees all of it');
  assert.equal(at(null), null, 'not known yet');
  assert.equal(at([], [{}]), null, 'nothing was said');
  assert.match(memoryLine(lines, new Set(['b']), 'it')!.text, /^Da qui in poi Misato ricorda/);
});

test('F-250-T03: a line says its time, and its day when it is not today', () => {
  const now = new Date(2026, 11, 27, 12, 0).getTime();
  assert.equal(saidAt(new Date(2026, 11, 27, 9, 5).getTime(), 'en', now), '09:05');
  assert.equal(saidAt(new Date(2026, 11, 27, 9, 5, 7).getTime(), 'en', now, true), '09:05:07');
  assert.equal(saidAt(new Date(2026, 11, 26, 9, 5).getTime(), 'en', now, true), '26 Dec 09:05');
  assert.equal(saidAt(new Date(2026, 11, 26, 9, 5).getTime(), 'it', now), '26 dic 09:05');
  assert.equal(saidAt(new Date(2025, 11, 26, 9, 5).getTime(), 'en', now), '26 Dec 2025 09:05');
});
