import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { FLY_SOURCES, FlyItemStore } from '../src/fly-items.ts';

const NOW = new Date('2026-12-30T10:00:00.000Z');

test('an order in words becomes an item, from the chat, the terminal and an agent', () => {
  const items = new FlyItemStore(new DatabaseSync(':memory:'));
  for (const source of FLY_SOURCES) {
    const item = items.add(
      { text: `Read the history (${source})`, askedBy: 'owner', source, projects: ['nerv'], tokenLimit: 20000 },
      NOW,
    );
    assert.equal(item.state, 'queued');
    assert.equal(item.source, source);
    assert.equal(item.created, NOW.toISOString());
  }
  assert.deepEqual(
    items.list().map((i) => i.source),
    ['chat', 'terminal', 'agent'],
  );
  assert.deepEqual(items.list()[0], {
    id: 1,
    text: 'Read the history (chat)',
    askedBy: 'owner',
    source: 'chat',
    projects: ['nerv'],
    tokenLimit: 20000,
    state: 'queued',
    created: NOW.toISOString(),
  });
});

test('an item needs no record and no pull request, and survives a restart of the store', () => {
  const db = new DatabaseSync(':memory:');
  new FlyItemStore(db).add(
    { text: 'Why is the queue idle?', askedBy: 'owner', source: 'chat', projects: [], tokenLimit: 1000 },
    NOW,
  );
  assert.equal(new FlyItemStore(db).list().length, 1);
});

test('invalid orders are refused', () => {
  const items = new FlyItemStore(new DatabaseSync(':memory:'));
  const ok = { text: 'x', askedBy: 'owner', source: 'chat', projects: ['nerv'], tokenLimit: 100 } as const;
  assert.throws(() => items.add({ ...ok, text: '   ' }), /text/i);
  assert.throws(() => items.add({ ...ok, askedBy: '' }), /who asked/i);
  assert.throws(() => items.add({ ...ok, source: 'phone' as never }), /source/i);
  assert.throws(() => items.add({ ...ok, tokenLimit: 0 }), /limit/i);
  assert.throws(() => items.add({ ...ok, tokenLimit: 1.5 }), /limit/i);
  assert.throws(() => items.add({ ...ok, projects: [''] }), /project/i);
  assert.equal(items.list().length, 0);
});
