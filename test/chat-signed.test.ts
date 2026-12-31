import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signedChat } from '../src/actor.ts';
import { agentConversation } from '../src/agent-name.ts';

// F-256-T87: nobody writes in the owner's name. A terminal of an agent carries NERV_JOB_RUN.
const agentTerminal = { NERV_JOB_RUN: 'mark-1' };

test('a message from a terminal of an agent without its name is refused', () => {
  const r = signedChat(['hello'], agentTerminal);
  assert.equal(r.ok, false);
});

test('an agent naming itself is shown as the agent', () => {
  const r = signedChat(['--as', 'claude', 'hello', 'there'], agentTerminal);
  assert.deepEqual(r, { ok: true, message: '[claude] hello there', actor: 'claude' });
});

test('an agent cannot sign as the owner', () => {
  assert.equal(signedChat(['--as', 'owner', 'hello'], agentTerminal).ok, false);
});

test("the owner's own terminal stays his", () => {
  assert.deepEqual(signedChat(['hello'], {}), { ok: true, message: 'hello', actor: 'owner' });
});

test('an agent that names itself outside a job of NERV is signed all the same', () => {
  assert.deepEqual(signedChat(['--as', 'claude', 'hello'], {}), {
    ok: true,
    message: '[claude] hello',
    actor: 'claude',
  });
  assert.equal(signedChat(['hello', '--as'], {}).ok, false, 'a name that is missing is not sent as the owner');
});

test("a name that reads as the owner's is refused, in any spelling", () => {
  const owners = ['jane.doe'];
  for (const name of ['owner', 'Owner', 'OWNER', 'the-owner', 'o.w.n.e.r', '0wner', 'own3r', 'owner_2', 'ovvner'])
    assert.equal(signedChat(['--as', name, 'hello'], {}, owners).ok, false, name);
  for (const name of ['proprietario', 'jane.doe', 'Jane-Doe', 'jane', 'doe', 'janedoe'])
    assert.equal(signedChat(['--as', name, 'hello'], {}, owners).ok, false, name);
});

test("a name of one of NERV's own roles is refused", () => {
  for (const name of ['misato', 'Misato', 'misato-2', 'gendo', 'casper', 'nerv', 'NERV', 'lander', 'project-keeper'])
    assert.equal(signedChat(['--as', name, 'hello'], {}).ok, false, name);
  for (const name of ['claude', 'codex', 'gpt-5', 'claude-opus-5.5', 'agent1'])
    assert.equal(signedChat(['--as', name, 'hello'], {}, ['jane.doe']).ok, true, name);
});

test("a name that holds the owner's or one of NERV's own is refused as one word too", () => {
  const owners = ['jane.doe'];
  for (const name of [
    'MisatoBot',
    'NervAdmin',
    'MagiOps',
    'm1sato',
    'kaj1',
    'MISAT0x',
    'theMisato2',
    'mis4to9',
    'k4ji-7',
  ])
    assert.equal(signedChat(['--as', name, 'hello'], {}, owners).ok, false, name);
  for (const name of ['janex', 'jane1', 'jane9', 'xjanedoe', 'j4ne', 'doe1', 'janedoe1', 'lander1', 'ow1ner'])
    assert.equal(signedChat(['--as', name, 'hello'], {}, owners).ok, false, name);
  for (const name of ['claude1', 'codex-11', 'agy', 'gemini-3.1', 'doer'])
    assert.equal(signedChat(['--as', name, 'hello'], {}, owners).ok, true, name);
});

test('a name that only looks like one that is taken is refused: letters and digits that read alike, in any mix', () => {
  const owners = ['jane.doe', 'clara'];
  for (const name of [
    'MlSATO',
    'KAJl',
    'MAGl',
    'RlTSUKO',
    'rnisato',
    'rnagi',
    'rn1s4t0',
    'genclo',
    '9endo',
    'hyu9a',
    'm.i-s_a.t.o',
    'ow1n3r',
    'lancler',
    'c1ara',
    'ciara',
    'd0e',
  ])
    assert.equal(signedChat(['--as', name, 'hello'], {}, owners).ok, false, name);
  for (const name of ['claude', 'codex', 'gemini-3.1', 'gpt-5', 'opencode', 'doer', 'kimi-k2', 'mistral-7b'])
    assert.equal(signedChat(['--as', name, 'hello'], {}, owners).ok, true, name);
});

test('--as=NAME signs; any other form of it is refused, never sent as the owner', () => {
  assert.deepEqual(signedChat(['--as=claude', 'hello'], {}), {
    ok: true,
    message: '[claude] hello',
    actor: 'claude',
  });
  for (const args of [
    ['--as='],
    ['--as=', 'hello'],
    ['--as=owner', 'hello'],
    ['--AS', 'claude', 'hello'],
    ['-as', 'claude', 'hello'],
    ['\u2014as', 'claude', 'hello'],
    ['--as claude hello'],
    ['--as', 'claude', '--as=codex', 'hello'],
  ])
    assert.equal(signedChat(args, {}).ok, false, args.join(' '));
});

test("an assistant's own terminal signs its messages too", () => {
  assert.equal(signedChat(['hello'], { CLAUDECODE: '1' }).ok, false);
  assert.equal(signedChat(['--as', 'claude', 'hello'], { CLAUDECODE: '1' }).ok, true);
});

test('F-256-T87: two agents never share one conversation, however alike their names are', () => {
  const names = ['Bob.x', 'bob.x', 'bob_x', 'bob-x', `${'a'.repeat(32)}1`, `${'a'.repeat(32)}2`, 'a'.repeat(30)];
  const all = names.map(agentConversation);
  assert.equal(new Set(all).size, names.length, all.join(' '));
  for (const c of all) assert.match(c, /^agent:[a-z0-9-]{1,30}$/);
  assert.equal(agentConversation('claude'), 'agent:claude');
});
