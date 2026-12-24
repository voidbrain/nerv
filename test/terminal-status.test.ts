/** F-174-T05: what an agent's window says: working or waiting for the owner, and the title the agent gives itself. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentStatus } from '../src/terminal-status.ts';

const bytes = (s: string) => new TextEncoder().encode(s);

test('an agent works while it writes by itself, and waits once it is quiet', () => {
  const s = new AgentStatus();
  assert.equal(s.read(0).state, 'waiting', 'nothing written yet');
  s.see(bytes('Thinking'), 1000);
  assert.equal(s.read(1000).state, 'working');
  assert.equal(s.read(3999).state, 'working', 'a spinner writes more often than this');
  assert.equal(s.read(4000).state, 'waiting');
});

test("the echo of the owner's keys and a redraw after a resize are no work", () => {
  const s = new AgentStatus();
  s.touched(1000);
  s.see(bytes('h'), 1040);
  assert.equal(s.read(1050).state, 'waiting');
  s.see(bytes('Thinking'), 1400);
  assert.equal(s.read(1400).state, 'working');
});

test('the line is the last title, whole over split frames, without its spinner', () => {
  const s = new AgentStatus();
  assert.equal(s.read(0).line, undefined);
  const title = bytes('\x1b]0;\u2733 Sort caff\u00e8 by day\x07$ ');
  for (const b of title) s.see(Uint8Array.of(b), 0);
  assert.equal(s.read(0).line, 'Sort caff\u00e8 by day');
  s.see(bytes('\x1b]2;\u2802 Run the tests\x1b\\'), 0);
  assert.equal(s.read(0).line, 'Run the tests');
  s.see(bytes('\x1b]1;an icon\x07\x1b]8;;http://x.example\x07text\x1b]2;~/code\x07'), 0);
  assert.equal(s.read(0).line, '~/code');
  s.see(bytes('\x1b]2;\x07'), 0);
  assert.equal(s.read(0).line, undefined, 'an empty title takes it away');
});

test('the line is redacted, on one line and short, and an endless title is no line', () => {
  const s = new AgentStatus();
  const key = 'sk-ant-api03-' + 'a1B2'.repeat(12);
  s.see(bytes(`\x1b]2;use ${key} now\x07`), 0);
  assert.ok(s.read(0).line);
  assert.ok(!s.read(0).line!.includes(key), s.read(0).line);
  s.see(bytes(`\x1b]2;a\u202eb\nc${'x'.repeat(500)}\x07`), 0);
  assert.match(s.read(0).line!, /^ab ?cx+…$/);
  assert.ok(s.read(0).line!.length <= 120);
  s.see(bytes(`\x1b]2;${'y'.repeat(20_000)}`), 0);
  s.see(bytes('\x07'), 0);
  assert.doesNotMatch(s.read(0).line!, /y/);
});
