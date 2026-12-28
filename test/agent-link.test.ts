import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentLinks, type LinkNote, type LinkWindow } from '../src/agent-link.ts';

function setup(overrides: Partial<Record<string, Partial<LinkWindow>>> = {}) {
  const windows: LinkWindow[] = ['a', 'b', 'c'].map((id) => ({
    id,
    name: `Agent ${id}`,
    folder: `/work/${id}`,
    base: id === 'c' ? 'other-base' : 'base-1',
    agent: true,
    state: 'waiting',
    promptEmpty: true,
    ...overrides[id],
  }));
  const notes: LinkNote[] = [];
  const delivered: { id: string; text: string }[] = [];
  const links = createAgentLinks({
    windows: () => windows,
    now: () => '2026-12-28T10:00:00.000Z',
    note: (n) => notes.push(n),
    deliver: (id, text) => delivered.push({ id, text }),
    screenOf: (id) => `screen of ${id}`,
    makeSecret: (() => {
      let n = 0;
      return () => `secret-${++n}`;
    })(),
  });
  return { windows, notes, delivered, links };
}

test('without a connection the helper lists nothing and reaches nobody', () => {
  const { links } = setup();
  const s = links.issueSecret('a');
  assert.deepEqual(links.handle(s, { op: 'list' }), { ok: true, peers: [] });
  const r = links.handle(s, { op: 'ask', to: 'b', text: 'hi' });
  assert.equal(r.ok, false);
  assert.equal(links.handle(s, { op: 'screen', of: 'b' }).ok, false);
});

test('an unknown secret gets nothing', () => {
  const { links } = setup();
  assert.equal(links.handle('nope', { op: 'list' }).ok, false);
});

test('an agent asking for a connection gets none; only the owner connects', () => {
  const { links } = setup();
  const s = links.issueSecret('a');
  const asked = links.handle(s, { op: 'connect', to: 'b' });
  assert.equal(asked.ok, true);
  assert.equal(links.requests().length, 1);
  assert.equal(links.connections().length, 0);
  assert.throws(() => links.connect({ owner: false, a: 'a', b: 'b' }), /owner/);
  links.connect({ owner: true, a: 'a', b: 'b' });
  assert.equal(links.connections().length, 1);
  assert.equal(links.requests().length, 0);
});

test('windows on another base cannot be connected', () => {
  const { links } = setup();
  assert.throws(() => links.connect({ owner: true, a: 'a', b: 'c' }), /same base/);
});

test('a connection lists the peer, delivers a labelled question and reads a screen', () => {
  const { links, delivered, notes } = setup();
  const a = links.issueSecret('a');
  const b = links.issueSecret('b');
  links.connect({ owner: true, a: 'a', b: 'b' });
  const list = links.handle(a, { op: 'list' });
  assert.deepEqual(list, { ok: true, peers: [{ id: 'b', name: 'Agent b', folder: '/work/b', state: 'waiting' }] });
  assert.equal(links.handle(a, { op: 'ask', to: 'b', text: 'what is x?' }).ok, true);
  assert.match(delivered[0].text, /^another agent, not the owner/);
  assert.equal(delivered[0].id, 'b');
  assert.equal(links.handle(b, { op: 'answer', text: 'x is 3' }).ok, true);
  assert.deepEqual(links.handle(a, { op: 'wait' }), { ok: true, answer: 'x is 3' });
  assert.deepEqual(links.handle(a, { op: 'screen', of: 'b' }), { ok: true, screen: 'screen of b' });
  const serialized = JSON.stringify(notes);
  assert.ok(!serialized.includes('what is x'));
  assert.ok(!serialized.includes('x is 3'));
  assert.ok(!serialized.includes('screen of b'));
  assert.ok(notes.some((n) => n.kind === 'agent-link.screen-read'));
});

test('no message reaches an agent that shows a permission question or an unknown state', () => {
  for (const state of ['permission', 'unknown', 'working']) {
    const { links, delivered } = setup({ b: { state } });
    const a = links.issueSecret('a');
    links.connect({ owner: true, a: 'a', b: 'b' });
    assert.equal(links.handle(a, { op: 'ask', to: 'b', text: 'q' }).ok, false, state);
    assert.equal(delivered.length, 0);
  }
  const { links } = setup({ b: { promptEmpty: false } });
  const a = links.issueSecret('a');
  links.connect({ owner: true, a: 'a', b: 'b' });
  assert.equal(links.handle(a, { op: 'ask', to: 'b', text: 'q' }).ok, false);
});

test('one open question per direction, and 10 messages until the owner allows 10 more', () => {
  const { links } = setup();
  const a = links.issueSecret('a');
  const b = links.issueSecret('b');
  const id = links.connect({ owner: true, a: 'a', b: 'b' });
  assert.equal(links.handle(a, { op: 'ask', to: 'b', text: '1' }).ok, true);
  assert.equal(links.handle(a, { op: 'ask', to: 'b', text: '2' }).ok, false);
  links.handle(b, { op: 'answer', text: 'r' });
  // 1 question + 1 answer so far: 4 more pairs make 10.
  for (let i = 0; i < 4; i++) {
    assert.equal(links.handle(a, { op: 'ask', to: 'b', text: 'q' }).ok, true);
    links.handle(b, { op: 'answer', text: 'r' });
  }
  assert.equal(links.handle(a, { op: 'ask', to: 'b', text: 'q' }).ok, false);
  assert.throws(() => links.allowMore({ owner: false, id }), /owner/);
  links.allowMore({ owner: true, id });
  assert.equal(links.handle(a, { op: 'ask', to: 'b', text: 'q' }).ok, true);
});

test('closing a window ends its connection and its secret; it never comes back', () => {
  const { links, notes } = setup();
  const a = links.issueSecret('a');
  links.issueSecret('b');
  links.connect({ owner: true, a: 'a', b: 'b' });
  links.windowClosed('b');
  assert.equal(links.connections().length, 0);
  assert.deepEqual(links.handle(a, { op: 'list' }), { ok: true, peers: [] });
  const b2 = links.issueSecret('b');
  assert.deepEqual(links.handle(b2, { op: 'list' }), { ok: true, peers: [] });
  const ended = notes.find((n) => n.kind === 'agent-link.ended');
  assert.ok(ended);
  assert.equal(ended.data.messages, 0);
});

test('the owner ends a connection; a restart ends all', () => {
  const { links } = setup();
  links.issueSecret('a');
  links.issueSecret('b');
  const id = links.connect({ owner: true, a: 'a', b: 'b' });
  assert.throws(() => links.end({ owner: false, id }), /owner/);
  links.end({ owner: true, id });
  assert.equal(links.connections().length, 0);
  links.connect({ owner: true, a: 'a', b: 'b' });
  links.endAll();
  assert.equal(links.connections().length, 0);
});

test('the ledger notes who, when and how many, never text', () => {
  const { links, notes } = setup();
  const a = links.issueSecret('a');
  links.issueSecret('b');
  links.connect({ owner: true, a: 'a', b: 'b' });
  links.handle(a, { op: 'ask', to: 'b', text: 'secret question' });
  const connected = notes.find((n) => n.kind === 'agent-link.connected');
  assert.deepEqual(connected?.data, { a: 'a', b: 'b', at: '2026-12-28T10:00:00.000Z' });
  assert.ok(!JSON.stringify(notes).includes('secret question'));
});
