import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signedChat } from '../src/actor.ts';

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
