// F-174-T51: a window that ran an agent continues the same conversation, by the ID that NERV gave its program at the
// start. Never "the last one", never by itself, and an ID is checked before it is part of a command.
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { TERMINAL_AGENTS } from '../src/terminal-agents.ts';
import { agentCommand, conversationOf, isConversation, lookForGone } from '../src/terminal-conversation.ts';
import { encodeNote, parseNote, readWindows } from '../src/terminal-layout.ts';
import { TerminalRefused, Terminals } from '../src/terminals.ts';
import { StandInAgents } from './fixtures/stand-in-agents.ts';

const CLAUDE = `claude --settings '{"sandbox":{"enabled":false}}'`;
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const OTHER = '3f2b8c1e-0000-4000-8000-000000000001';
const HOME = { id: 'home', label: '~', path: '/invented/home' };

function base(folders = () => [HOME]) {
  const agents = new StandInAgents();
  const used = new Set(TERMINAL_AGENTS.map((a) => a.line));
  const terminals = new Terminals({
    folders,
    record: { open: async () => 'sortie', close: async () => {} },
    commands: { used: async () => [...used], use: async (line) => void used.add(line) },
    guard: (command) => command,
    codex: (_tree, _repo, command = []) => command,
    hasProgram: () => true,
    startHost: agents.start,
  });
  return { agents, terminals, used };
}
const until = async (ok: () => boolean) => {
  const end = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > end) throw new Error('Timed out.');
    await new Promise((done) => setTimeout(done, 5));
  }
};
/** A page that shows terminal `id`: the messages it hears. */
function page(terminals: Terminals, id: string): string[] {
  const heard: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    bufferedAmount: 0,
    send: (data: string | Buffer, sent?: () => void) => {
      heard.push(String(data));
      sent?.();
    },
    close: () => client.emit('close'),
    ping: () => {},
    terminate: () => {},
  });
  terminals.attach(id, client as unknown as WebSocket, () => true);
  return heard;
}
const refused = (status: number, words: RegExp) => (e: unknown) =>
  e instanceof TerminalRefused && e.status === status && words.test(e.message);

test('each program gets its conversation ID by its own option; Codex and agy take none', () => {
  const lines = TERMINAL_AGENTS.map((a) => {
    const id = conversationOf(a.id);
    return id ? [agentCommand(a, id), agentCommand(a, id, true)].map((x) => x.replace(id, 'ID')) : [agentCommand(a)];
  });
  assert.deepEqual(lines, [
    [`${CLAUDE} --session-id ID`, `${CLAUDE} --resume ID`],
    ['codex --no-daemon --sandbox danger-full-access'],
    ['qwen --session-id ID', 'qwen --resume ID'],
    ['agy --no-server'],
    ['opencode --standalone --session ID', 'opencode --standalone --session ID'],
  ]);
  assert.match(conversationOf('claude')!, new RegExp(`^${UUID}$`));
  assert.match(conversationOf('opencode')!, /^ses_[a-z0-9]{26}$/);
  assert.notEqual(conversationOf('claude'), conversationOf('claude'));
  for (const line of lines.flat()) assert.doesNotMatch(line, /--continue|--last|(^| )-c( |$)/);
});

test('only an ID in its program’s own form passes, so nothing else becomes part of a command', () => {
  assert.ok(isConversation('claude', OTHER));
  assert.ok(isConversation('opencode', `ses_${'a1'.repeat(13)}`));
  for (const id of [
    '',
    'last',
    '--continue',
    `${OTHER}; ls`,
    `${OTHER}\r`,
    `${OTHER}\n`,
    ` ${OTHER}`,
    OTHER.toUpperCase(),
    'ses_$(ls)',
    7,
    null,
    [OTHER],
  ])
    for (const agent of ['claude', 'qwen', 'opencode'])
      assert.equal(isConversation(agent, id), false, JSON.stringify(id));
  assert.equal(isConversation('codex', OTHER), false, 'Codex names no ID at its start');
  assert.equal(isConversation('opencode', OTHER), false);
  assert.throws(() => agentCommand(TERMINAL_AGENTS[0]!, `${OTHER}; ls`, true));
});

test('the end of the terminal host: two windows of one folder each continue their own conversation', async () => {
  const { agents, terminals } = base();
  const open = () => terminals.open({ folder: 'home', agent: 'claude' }, 'dashboard');
  const [one, two] = [await open(), await open()];
  await until(() => agents.typed.length === 2);
  assert.match(one.conversation!, new RegExp(`^${UUID}$`));
  assert.notEqual(one.conversation, two.conversation);
  assert.deepEqual(
    (await terminals.list()).terminals.map((x) => x.conversation),
    [one.conversation, two.conversation],
    'another device hears it too',
  );
  agents.end();
  await until(() => agents.opened.length === 2);
  while ((await terminals.list()).terminals.length) await new Promise((done) => setTimeout(done, 5));
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(agents.typed.length, 2, 'nothing continues by itself');

  for (const x of [two, one]) {
    const again = await terminals.open({ folder: 'home', agent: 'claude', conversation: x.conversation }, 'dashboard');
    assert.equal(again.conversation, x.conversation);
  }
  await until(() => agents.typed.length === 4);
  assert.deepEqual(
    agents.typed.slice(2).sort(),
    [one, two].map((x) => `${CLAUDE} --resume ${x.conversation}\r`).sort(),
  );
  await terminals.stop();
});

test('a button that ran once still starts at once, with a new ID each time; the first one waits for Enter', async () => {
  const { agents, terminals, used } = base();
  used.clear();
  const { id, waits, conversation } = await terminals.open({ folder: 'home', agent: 'qwen' }, 'dashboard');
  assert.equal(waits, true);
  await until(() => agents.typed.length === 1);
  assert.deepEqual(agents.typed, [`qwen --session-id ${conversation}`], 'the whole command stands there');
  const heard: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    bufferedAmount: 0,
    send: (data: string) => void heard.push(String(data)),
    close: () => client.emit('close'),
  });
  terminals.attach(id, client as unknown as WebSocket, () => true);
  client.emit('message', Buffer.from('\r'), true);
  await until(() => used.size === 1);
  assert.deepEqual([...used], ['qwen'], 'kept without the ID');
  assert.equal((await terminals.open({ folder: 'home', agent: 'qwen' }, 'dashboard')).waits, false);
  client.emit('close');
  await terminals.stop();
});

test('a wrong ID, an agent without one, a plain shell and a folder that is gone start nothing', async () => {
  const folders = [HOME, { id: 'relay/fix', label: 'relay', path: '/invented/fix', repo: '/invented/relay' }];
  const { agents, terminals } = base(() => folders);
  const open = (value: Record<string, unknown>) => terminals.open({ folder: 'home', ...value }, 'dashboard');
  for (const conversation of ['last', `${OTHER}; ls`, null, 7])
    await assert.rejects(open({ agent: 'claude', conversation }), refused(400, /conversation/));
  await assert.rejects(open({ agent: 'agy', conversation: OTHER }), refused(400, /conversation/));
  await assert.rejects(
    open({ folder: 'relay/fix', agent: 'codex', conversation: OTHER }),
    refused(400, /conversation/),
  );
  await assert.rejects(open({ conversation: OTHER }), refused(400, /conversation/));
  folders.pop();
  await assert.rejects(open({ folder: 'relay/fix', agent: 'claude', conversation: OTHER }), refused(400, /folder/));
  assert.deepEqual(agents.opened, []);
});

test('a conversation that is open in a terminal does not open in a second one', async () => {
  const { agents, terminals } = base();
  const { id, conversation } = await terminals.open({ folder: 'home', agent: 'claude' }, 'dashboard');
  const again = () => terminals.open({ folder: 'home', agent: 'claude', conversation }, 'Phone');
  await assert.rejects(again(), refused(409, /open in another terminal/));
  terminals.close(id);
  while ((await terminals.list()).terminals.length) await new Promise((done) => setTimeout(done, 5));
  const both = await Promise.allSettled([again(), again()]);
  assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected'], 'also when both ask at once');
  assert.equal(agents.opened.length, 2);
  await terminals.stop();
});

test('a conversation its program no longer finds is said, and nothing else is opened', async () => {
  for (const agent of ['claude', 'qwen']) {
    const { agents, terminals } = base();
    const { id } = await terminals.open({ folder: 'home', agent, conversation: OTHER }, 'dashboard');
    const heard = page(terminals, id);
    await until(() => heard.includes('{"gone":true}'));
    assert.equal((await terminals.list()).terminals[0]!.gone, true, 'a page that comes later reads it');
    assert.equal(agents.opened.length, 1);
    await terminals.stop();
  }
});

test('a page that connects after the program said so hears it too', async () => {
  const { terminals } = base();
  const { id } = await terminals.open({ folder: 'home', agent: 'claude', conversation: OTHER }, 'dashboard');
  // The page read the list before, and its connection comes late, as on a loaded machine.
  while (!(await terminals.list()).terminals[0]!.gone) await new Promise((done) => setTimeout(done, 5));
  const heard = page(terminals, id);
  await until(() => heard.includes('{"gone":true}'));
  await terminals.stop();
});

test('the program’s words count only for the very ID that was asked, and only when one was', async () => {
  const says = (agent: string, ...pieces: (string | Buffer)[]) => {
    const look = lookForGone(agent, OTHER);
    return pieces.map((x) => look?.(Buffer.from(x))).includes(true);
  };
  const words = `No conversation found with session ID: ${OTHER}`;
  assert.ok(says('claude', `\x1b[31m${words}\x1b[0m`));
  assert.equal(says('claude', words.replace(OTHER, OTHER.replace('1', '2'))), false);
  assert.equal(says('opencode', 'New session'), false, 'OpenCode opens an empty one and says nothing');
  const drawn = Buffer.from(
    `\x1b]0;a title\x1b\\│ \x1b[1;31m${words.slice(0, 30)} │\r\n│ \x1b[31m${words.slice(30)}\x1b[0m │`,
  );
  assert.ok(says('claude', ...[...drawn].map((x) => Buffer.of(x))), 'cut anywhere, inside a colour or a frame too');
  const { terminals, agents } = base();
  const { id, conversation } = await terminals.open({ folder: 'home', agent: 'claude' }, 'dashboard');
  const heard = page(terminals, id);
  agents.print(id, `No conversation found with session ID: ${conversation}`);
  await until(() => heard.some((x) => x.startsWith('No conversation')));
  assert.equal((await terminals.list()).terminals[0]!.gone, undefined);
  await terminals.stop();
});

test('the saved window and the host’s note keep the ID, checked; the page hears which agents can continue', async () => {
  const window = { id: OTHER, folder: 'home', agent: 'claude', conversation: OTHER, x: 0, y: 0, width: 1, height: 1 };
  assert.deepEqual(readWindows([window]), [window]);
  const { agent: _agent, ...shell } = window;
  for (const wrong of [{ ...window, conversation: 'last' }, { ...window, agent: 'codex' }, shell])
    assert.equal(readWindows([wrong]), undefined);
  const note = {
    folder: 'home',
    label: '~',
    path: '/invented/home',
    agent: 'claude',
    conversation: OTHER,
    device: 'dashboard',
    started: '2026-12-27T10:00:00.000Z',
    sortieId: 's',
    mains: {},
  };
  assert.deepEqual(parseNote(encodeNote(note)), note);
  const { conversation: _id, ...without } = note;
  assert.deepEqual(parseNote(JSON.stringify({ ...note, conversation: '$(ls)' })), without, 'a wrong one is left out');
  const { terminals } = base();
  assert.deepEqual(Object.fromEntries((await terminals.list()).agents.map((a) => [a.id, a.continues])), {
    claude: 'says',
    codex: undefined,
    qwen: 'says',
    agy: undefined,
    opencode: 'silent',
  });
});

test('looking for those words reads each piece of output once, not all of it again', async (t) => {
  const { terminals, agents } = base();
  agents.known.add(OTHER);
  const { id } = await terminals.open({ folder: 'home', agent: 'claude', conversation: OTHER }, 'dashboard');
  const heard = page(terminals, id);
  let read = 0;
  const { replace } = String.prototype;
  t.mock.method(String.prototype, 'replace', function (this: string, ...by: Parameters<typeof replace>) {
    read += this.length;
    return replace.apply(this, by);
  });
  for (let n = 0; n < 4000; n++) agents.print(id, 'word ');
  agents.print(id, 'the end');
  await until(() => heard.includes('the end'));
  t.mock.restoreAll();
  assert.ok(read < 1_000_000, `${read} characters read for 20,000 written`);
  await terminals.stop();
});
