import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OwnerAsked } from '../src/owner-asked.ts';

// F-256-T54: a question of the owner stays open until it was answered, across a fresh start too; the oldest is shown.
const T1 = new Date('2030-03-04T09:00:00Z');
const T2 = new Date('2030-03-04T10:00:00Z');
const T3 = new Date('2030-03-04T11:00:00Z');

function inFolder(run: (path: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'owner-asked-'));
  try {
    run(join(dir, 'asked.db'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('F-256-T54: a question that a fresh start did not answer is still open', () => {
  inFolder((path) => {
    const first = new DatabaseSync(path);
    const before = new OwnerAsked(first);
    before.ask('q-1', 'Which printer?', T1);
    before.ask('q-2', 'Which day?', T2);
    first.close();

    const second = new DatabaseSync(path);
    try {
      const after = new OwnerAsked(second);
      assert.deepEqual(
        after.open().map((q) => q.id),
        ['q-1', 'q-2'],
      );
      assert.equal(after.oldest()?.id, 'q-1');
    } finally {
      second.close();
    }
  });
});

test('F-256-T54: an answered question closes for good, and asking again does not reopen or move it', () => {
  const db = new DatabaseSync(':memory:');
  const asked = new OwnerAsked(db);
  asked.ask('q-1', 'Which printer?', T1);
  asked.ask('q-2', 'Which day?', T2);
  asked.ask('q-1', 'Which printer?', T3);
  assert.equal(asked.answer('q-1', T3), true);
  assert.equal(asked.answer('q-1', T3), false);
  assert.equal(asked.answer('missing', T3), false);
  asked.ask('q-1', 'Which printer?', T3);
  assert.deepEqual(
    asked.open().map((q) => q.id),
    ['q-2'],
  );
  assert.equal(asked.oldest()?.asked, T2.toISOString());
  db.close();
});

test('F-256-T54: the oldest open question is the first asked, and none is left when all are answered', () => {
  const db = new DatabaseSync(':memory:');
  const asked = new OwnerAsked(db);
  assert.equal(asked.oldest(), null);
  asked.ask('b', 'Second', T2);
  asked.ask('a', 'First', T1);
  assert.equal(asked.oldest()?.id, 'a');
  asked.answer('a', T3);
  asked.answer('b', T3);
  assert.equal(asked.oldest(), null);
  db.close();
});

test('F-256-T54: an empty or oversized question is refused', () => {
  const db = new DatabaseSync(':memory:');
  const asked = new OwnerAsked(db);
  assert.throws(() => asked.ask('q', '  ', T1), /question/i);
  assert.throws(() => asked.ask('q', 'x'.repeat(4001), T1), /question/i);
  db.close();
});
