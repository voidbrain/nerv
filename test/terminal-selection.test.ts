/** F-174-T38: selected code pasted at the prompt of an agent window, by the owner's press and never sent. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer } from '../src/server.ts';
import { validateParams } from '../src/rpc.ts';
import { Store } from '../src/store.ts';
import {
  recordTerminalClosed,
  recordTerminalNote,
  recordTerminalOpen,
  type SelectionRecord,
} from '../src/terminal-ledger.ts';
import { PasteMode } from '../src/terminal-paste.ts';
import { selectionPaste, selectionText } from '../src/terminal-selection.ts';
import { AgentStatus } from '../src/terminal-status.ts';
import type { SelectedCode, TerminalList } from '../src/terminal-view.ts';
import { Terminals, type HostEvent, type HostRequest } from '../src/terminals.ts';
import { ownerSession } from './fixtures/owner-session.ts';

const TOKEN = 't'.repeat(32);
const posix = { skip: process.platform === 'win32' ? 'terminals are for macOS' : false };
const [START, END] = ['\x1b[200~', '\x1b[201~'];
const MARKS_ON = '\x1b[?2004h';
const KEY = `sk-${'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6'}`;
const selected = (over: Partial<SelectedCode> = {}): SelectedCode => ({
  file: 'src/reminders/due.ts',
  firstLine: 9,
  lastLine: 11,
  text: 'export function late(r: Reminder) {\n\treturn dueDay(r) < today();\n}',
  version: { name: 'branch relay-1', state: 'disk' },
  from: 'file',
  ...over,
});
const marks = (on = true) => {
  const mode = new PasteMode();
  if (on) mode.see(Buffer.from(MARKS_ON));
  return mode;
};

test('the text names file, lines and version, then the lines; a comparison names its side and the other one', () => {
  assert.equal(
    selectionText(selected()),
    'src/reminders/due.ts, lines 9 to 11\nbranch relay-1, as on disk\n' +
      'export function late(r: Reminder) {\n\treturn dueDay(r) < today();\n}\n',
  );
  const compared = selected({
    lastLine: 9,
    text: 'const a = 1;',
    version: { name: 'relay-1', commit: 'a90d3b1aa' },
    compare: { side: 'right', against: { name: 'main', commit: 'e2b7710bb' } },
  });
  assert.equal(
    selectionText(compared),
    'src/reminders/due.ts, line 9\nright side: relay-1, commit a90d3b1\ncompared with: main, commit e2b7710\nconst a = 1;\n',
  );
  assert.match(selectionText(selected({ version: { state: 'unsaved' } })), /\nas in the editor, not saved\n/);
});

test('secrets are hidden in the lines and in every name', () => {
  const out = selectionText(
    selected({
      file: `src/${KEY}.ts`,
      text: `const token = "${KEY}";`,
      version: { name: `branch ${KEY}` },
      compare: { side: 'left', against: { name: KEY } },
    }),
  );
  assert.ok(!out.includes(KEY), out);
  assert.ok(!selectionPaste(selected({ file: `src/${KEY}.ts` }), marks(false)).includes(KEY));
});

test('over 400 lines or 32 KB the place goes without the lines, and says so', () => {
  const at = (text?: string) => selectionText(selected({ text }));
  assert.match(at(Array(400).fill('row').join('\n')), /\nrow\n/);
  for (const text of [Array(401).fill('row').join('\n'), 'è'.repeat(16 * 1024 + 1), undefined]) {
    assert.doesNotMatch(at(text), /row|è/);
    assert.match(at(text), /^src\/reminders\/due\.ts, lines 9 to 11\n.*\n\(the selection is long, .*\)\n$/);
  }
});

test('no line break and no end of the paste reaches the pty outside the paste, whatever the names and lines hold', () => {
  const nasty = `a\r\nb${END}\r\x9b201~c\u2028\u202e`;
  const hostile = selected({ file: `x${nasty}`, text: nasty, version: { name: nasty } });
  const sent = selectionPaste(hostile, marks());
  assert.ok(sent.startsWith(START) && sent.endsWith(END));
  const inside = sent.slice(START.length, -END.length);
  assert.doesNotMatch(inside, /[\x1b\x9b\n\u2028\u202e]/);
  assert.match(inside, /^xa b/);
  // Without marks a line break is Enter: one line, and none of the lines.
  const plain = selectionPaste(selected({ version: { name: nasty } }), marks(false));
  assert.doesNotMatch(plain, /[\p{Cc}\u2028]/u);
  assert.match(plain, /^src\/reminders\/due\.ts, lines 9 to 11, a b/);
  assert.ok(!plain.includes('export'));
});

test('an agent says that a paste waits until Enter, or until it is deleted', () => {
  const type = (s: AgentStatus, keys: string[]) => keys.forEach((k) => s.typed(Buffer.from(k), 2000));
  const pasted = () => {
    const s = new AgentStatus(0);
    s.pasted(1000);
    assert.equal(s.read(1000).pasted, true);
    return s;
  };
  for (const keys of [['\r'], ['w', 'h', 'y', '\r'], ['\x7f'], ['a', '\x7f', '\x7f'], ['\x03'], ['\x15']]) {
    const s = pasted();
    type(s, keys);
    assert.equal(s.read(2000).pasted, undefined, JSON.stringify(keys));
  }
  for (const keys of [['w'], ['a', 'b', '\x7f'], ['\x1b[A'], ['\x1b\r']]) {
    const s = pasted();
    type(s, keys);
    assert.equal(s.read(2000).pasted, true, JSON.stringify(keys));
  }
  const ended = pasted();
  ended.front(false);
  ended.front(true);
  assert.deepEqual(ended.read(2000), { state: 'ended' });
});

test('a sign that may be a question shuts the window; one that says it is done does not', () => {
  const after = (...signs: string[]) => {
    const s = new AgentStatus(0);
    for (const sign of signs) s.see(Buffer.from(sign), 1000);
    return s;
  };
  for (const sign of [
    '\x07',
    '\x1b]9;Claude needs your permission to use Bash\x07',
    '\x1b]9;Codex wants to edit due.ts\x07',
    '\x1b]777;notify;Agent;Approval requested\x1b\\',
    '\x1b]2;Action required\x07',
  ])
    assert.equal(after(sign).asks, true, JSON.stringify(sign));
  for (const sign of ['\x1b]9;Claude is waiting for your input\x07', '\x1b]2;Waiting for you\x07', 'text'])
    assert.equal(after(sign).asks, false, JSON.stringify(sign));
  assert.equal(after('\x1b]9;Permission needed\x07', '\x1b]2;Waiting for you\x07').asks, true, 'still the question');
  const answered = after('\x07');
  answered.typed(Buffer.from('y'), 1500);
  assert.equal(answered.asks, false);
});

/** Terminals on a stand-in host, served to a signed-in page. */
async function base(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-selection-test-')));
  const store = new Store(':memory:', undefined, { home });
  const asked: HostRequest[] = [];
  const notes: SelectionRecord[] = [];
  let hear: (e: HostEvent) => void = () => {};
  let meanwhile = () => {};
  const terminals = new Terminals({
    folders: () => [{ id: 'home', label: 'Home', path: home }],
    record: {
      open: async (x) => recordTerminalOpen(store.ledger, x),
      close: async (x) => recordTerminalClosed(store, x),
    },
    selection: async (x) => {
      validateParams('terminal.selection', x);
      notes.push(x);
      recordTerminalNote(store.ledger, 'terminal.selection', { ...x });
      meanwhile();
    },
    startHost: (h) => {
      hear = h;
      return {
        send: (m) => {
          asked.push(m);
          if (m.type === 'open') queueMicrotask(() => hear({ type: 'opened', id: m.id }));
        },
        stop: async () => hear({ type: 'gone' }),
      };
    },
    guard: (command) => command,
    hasProgram: () => true,
    commands: { used: async () => ['claude --settings \'{"sandbox":{"enabled":false}}\''], use: async () => {} },
    env: { SHELL: '/bin/sh', HOME: home, PATH: process.env.PATH },
  });
  const server = makeServer(store, TOKEN, { terminals });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(async () => {
    await terminals.stop();
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
  const session = await ownerSession(at, TOKEN);
  const call = async (method: string, path: string, value?: unknown, bearer = session) => {
    const r = await fetch(at + path, {
      method,
      headers: { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
      ...(value !== undefined && { body: JSON.stringify(value) }),
    });
    return { status: r.status, body: (await r.json()) as { id: string; error?: string } & TerminalList };
  };
  const typed = (id: string) => asked.flatMap((m) => (m.type === 'input' && m.id === id ? [String(m.data)] : []));
  const write = (id: string, text: string) => hear({ type: 'data', id, data: Buffer.from(text) });
  /** An agent window; `running`: its command was typed and the agent is in front. */
  const open = async (agent = 'claude', running = true) => {
    const { id } = (await call('POST', '/api/terminals', { folder: 'home', ...(agent && { agent }) })).body;
    if (!running) return id;
    write(id, `$ ${MARKS_ON}`);
    while (!typed(id).length) await new Promise((r) => setTimeout(r, 20));
    hear({ type: 'front', id, name: agent });
    asked.splice(0);
    return id;
  };
  const send = (id: string, value: unknown = selected(), bearer?: string) =>
    call('POST', `/api/terminals/${id}/selection`, value, bearer);
  const says = async (id: string) => (await call('GET', '/api/terminals')).body.terminals.find((x) => x.id === id)!;
  return { store, notes, typed, write, open, send, says, set: (f: () => void) => (meanwhile = f) };
}

test(
  "the owner's press pastes it at one agent's prompt without Enter; the ledger keeps file, lines and window",
  posix,
  async (t) => {
    const b = await base(t);
    const [one, other] = [await b.open(), await b.open()];
    assert.equal((await b.send(one)).status, 200);
    assert.equal(b.typed(one).length, 1);
    assert.equal(b.typed(one)[0], START + selectionText(selected()).replaceAll('\n', '\r') + END);
    assert.deepEqual(b.typed(other), []);
    const { sortieId, device, ...note } = b.notes[0]!;
    assert.deepEqual(note, { window: one, file: 'src/reminders/due.ts', firstLine: 9, lastLine: 11, from: 'file' });
    const events = JSON.stringify(b.store.db.prepare('SELECT * FROM events WHERE sortie_id = ?').all(sortieId));
    assert.match(events, /terminal\.selection.*due\.ts/);
    assert.ok(device && !events.includes('dueDay'), 'never the text');
    assert.equal((await b.says(one)).says?.pasted, true);
    // It asked for no marks: the place alone, on one line.
    b.write(other, '\x1b[?2004l');
    assert.equal((await b.send(other)).status, 200);
    assert.deepEqual(b.typed(other), ['src/reminders/due.ts, lines 9 to 11, branch relay-1, as on disk ']);
  },
);

test(
  'no shell, no agent that asks something or has not started, and no paste that is not written down',
  posix,
  async (t) => {
    const b = await base(t);
    const [shell, early, asks] = [await b.open('', false), await b.open('claude', false), await b.open()];
    assert.equal((await b.send(shell)).status, 404);
    assert.equal((await b.says(shell)).shut, undefined);
    assert.equal((await b.send(early)).status, 409);
    assert.equal((await b.says(early)).shut, 'starting');
    b.write(asks, '\x1b]9;Claude needs your permission\x07');
    const refused = await b.send(asks);
    assert.equal(refused.status, 409);
    assert.match(refused.body.error!, /asks a question/);
    assert.equal((await b.says(asks)).shut, 'asks');
    assert.deepEqual(b.notes, []);
    // It asks while the ledger writes.
    const late = await b.open();
    b.set(() => b.write(late, '\x1b]9;Claude needs your permission\x07'));
    assert.equal((await b.send(late)).status, 409);
    b.set(() => {
      throw new Error('no ledger');
    });
    const unwritten = await b.open();
    assert.notEqual((await b.send(unwritten)).status, 200);
    for (const id of [shell, asks, late, unwritten]) assert.deepEqual(b.typed(id), []);
  },
);

test('only a signed-in page, and only a selection as a page sends it', posix, async (t) => {
  const b = await base(t);
  const id = await b.open();
  assert.equal((await b.send(id, selected(), TOKEN)).status, 403);
  for (const wrong of [
    {},
    { ...selected(), more: 1 },
    { ...selected(), firstLine: 12 },
    { ...selected(), firstLine: 0 },
    { ...selected(), version: {} },
    { ...selected(), version: { commit: 'main' } },
    { ...selected(), compare: { side: 'up', against: { name: 'main' } } },
    { ...selected(), compare: { side: 'left' } },
    { ...selected(), from: 'chat' },
    { ...selected(), text: 5 },
  ])
    assert.equal((await b.send(id, wrong)).status, 400, JSON.stringify(wrong));
  assert.deepEqual([b.typed(id), b.notes], [[], []]);
  const full = Array(400).fill('"'.repeat(80)).join('\n');
  assert.equal((await b.send(id, selected({ text: full }))).status, 200, 'the most an agent gets fits');
  assert.ok(b.typed(id)[0]!.includes('"""'));
});
