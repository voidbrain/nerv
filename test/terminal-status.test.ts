/** F-174-T05: what an agent's window says: working, quiet or waiting for the owner, and the title the agent gives itself. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentStatus } from '../src/terminal-status.ts';

const bytes = (s: string) => new TextEncoder().encode(s);

test('an agent works while it writes by itself; silence alone is only quiet, since its last output', () => {
  const s = new AgentStatus(500);
  assert.deepEqual(s.read(600), { state: 'quiet', since: 500 }, 'nothing written yet: since it was opened');
  s.see(bytes('Thinking'), 1000);
  assert.deepEqual(s.read(1000), { state: 'working' });
  assert.equal(s.read(3999).state, 'working', 'a spinner writes more often than this');
  assert.deepEqual(s.read(4000), { state: 'quiet', since: 1000 });
  assert.deepEqual(s.read(900_000), { state: 'quiet', since: 1000 }, 'however long: it may think or run a command');
});

test("the echo of the owner's keys and a redraw after a resize are no work", () => {
  const s = new AgentStatus(0);
  s.resized(1000);
  s.see(bytes('h'), 1040);
  assert.deepEqual(s.read(1050), { state: 'quiet', since: 0 });
  s.see(bytes('Thinking'), 1400);
  assert.equal(s.read(1400).state, 'working');
});

const ASKS = {
  'a bell': '\x07',
  'a notification': '\x1b]9;Claude needs your permission\x07',
  'a notification with a title': '\x1b]777;notify;Claude Code;Waiting\x1b\\',
  "kitty's notification": '\x1b]99;i=1;Done\x1b\\',
  'a title that says it waits': '\x1b]2;Waiting for your input\x07',
  'a title that needs an answer': '\x1b]2;Needs your approval \u2014 nerv\x07',
  'a title that wants an action': '\x1b]0;\u270b Action Required (nerv)\x07',
};
for (const [what, sign] of Object.entries(ASKS))
  test(`${what} says that the agent waits for the owner, also split over frames`, () => {
    for (const parts of [[bytes(sign)], [...bytes(sign)].map((b) => Uint8Array.of(b))]) {
      const s = new AgentStatus(0);
      s.see(bytes('Shall I go on?'), 1000);
      for (const part of parts) s.see(part, 1000);
      assert.equal(s.read(1000).state, 'waiting', 'at once');
      assert.equal(s.read(900_000).state, 'waiting', 'until something happens');
    }
  });

test('what only looks like a sign is none', () => {
  const none = {
    'the bell that ends a title': '\x1b]2;Sort the list\x07',
    'a progress report': '\x1b]9;4;1;40\x07',
    'a link': '\x1b]8;;http://x.example\x07text\x1b]8;;\x07',
    'a title about something else that waits': '\x1b]2;Fix the waiting list\x07',
    'a title about the words themselves': '\x1b]2;\u2733 Fix the "waiting for you" badge\x07',
    'a title about what an app needs': '\x1b]2;Explain why the app needs your location\x07',
    'the end of an endless title': `\x1b]2;${'y'.repeat(20_000)}\x07`,
  };
  for (const title of [
    'Action Required label is cut',
    'Action required: rename the label',
    'Waiting for input tests',
    'Waiting for your approval page is slow',
    'Need your help text reworded',
  ])
    Object.assign(none, { [title]: `\x1b]2;${title}\x07` });
  for (const [what, output] of Object.entries(none))
    for (const size of [output.length, 1000, 1]) {
      const s = new AgentStatus(0);
      for (let i = 0; i < output.length; i += size) s.see(bytes(output.slice(i, i + size)), 1000);
      assert.equal(s.read(9000).state, 'quiet', what);
    }
  const s = new AgentStatus(0);
  s.resized(1000);
  s.see(bytes('\x07'), 1040);
  assert.equal(s.read(1050).state, 'quiet', "the bell that answers the owner's key");
});

test('it waits until the owner answers or it goes on by itself', () => {
  const asked = () => {
    const s = new AgentStatus(0);
    s.see(bytes('Go on?\x07'), 1000);
    return s;
  };
  let s = asked();
  s.see(bytes('its last redraw'), 1500);
  assert.equal(s.read(1500).state, 'waiting');
  s.see(bytes('Thinking'), 5000);
  assert.equal(s.read(5000).state, 'working', 'went on');
  assert.equal(s.read(9000).state, 'quiet');
  s = asked();
  s.typed(bytes('y'), 2000);
  assert.deepEqual(s.read(2000), { state: 'working' }, 'it wrote a second ago');
  assert.deepEqual(s.read(5000), { state: 'quiet', since: 1000 });
  // Arrows choose in its menu; the emulator's own reports are no keys.
  for (const input of ['\x1b[B', '\x1bOB', '\x1b[I', '\x1b[O', '\x1b[12;4R', '\x1b]10;rgb:ff/ff/ff\x1b\\']) {
    s = asked();
    s.typed(bytes(input), 5000);
    s.see(bytes('redrawn'), 5040);
    assert.equal(s.read(5050).state, 'waiting', JSON.stringify(input));
  }
  s = asked();
  s.resized(5000);
  assert.equal(s.read(5000).state, 'waiting', 'a resize is no answer');
});

test('an agent at work stays at work while the owner types; the echo of the keys alone is no work', () => {
  const busy = new AgentStatus(0);
  const idle = new AgentStatus(0);
  for (let now = 10_000; now < 20_000; now += 10) {
    if (now % 120 === 0) for (const s of [busy, idle]) s.typed(bytes('h'), now);
    // A redraw of the input line in two parts.
    if (now % 120 === 10 || now % 120 === 20) for (const s of [busy, idle]) s.see(bytes('h'), now);
    if (now % 200 === 0) busy.see(bytes('*'), now);
    assert.equal(idle.read(now).state, 'quiet');
    if (now > 11_000) assert.equal(busy.read(now).state, 'working', String(now));
  }
  const s = new AgentStatus(0);
  s.typed(bytes('\t'), 1000);
  s.see(bytes('\x07'), 1020);
  assert.equal(s.read(1050).state, 'quiet', 'nothing to complete');
});

test('once the shell is back the agent has ended and its line is gone, until it runs again', () => {
  const s = new AgentStatus(0);
  s.front(true);
  assert.equal(s.read(0).state, 'quiet', 'not started yet');
  s.front(false);
  s.see(bytes('\x1b]2;Sort the list\x07Done\x07'), 1000);
  assert.deepEqual(s.read(1000), { state: 'waiting', line: 'Sort the list' });
  s.front(true);
  s.see(bytes('\x1b]2;~/code\x07$ '), 1100);
  assert.deepEqual(s.read(1100), { state: 'ended' });
  s.front(false);
  s.see(bytes('\x1b]2;Run the tests\x07'), 9000);
  assert.deepEqual(s.read(9000), { state: 'working', line: 'Run the tests' });
});

test('the line is the last title, whole over split frames, without its spinner', () => {
  const s = new AgentStatus(0);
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
  const s = new AgentStatus(0);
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
