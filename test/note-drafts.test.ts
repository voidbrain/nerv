import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { countMoving } from '../src/still-drafts.ts';
import type { OpenPrCount } from '../src/queues.ts';
import { VERIFY_BRIEF } from '../src/queue-store.ts';

// F-185-T54: the notes of verify jobs are drafts too, but they never hold a queue: they do not fill the limit.
function store(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'CREATE TABLE queue_steps(queue INTEGER, batch INTEGER, position INTEGER, step TEXT, state TEXT, pr INTEGER, note TEXT, updated TEXT);' +
      'CREATE TABLE queue_step_briefs(queue INTEGER, batch INTEGER, step TEXT, brief TEXT);',
  );
  return db;
}

function step(db: DatabaseSync, name: string, pr: number, brief: string) {
  db.prepare("INSERT INTO queue_steps VALUES (1, 1, 1, ?, 'done', ?, NULL, NULL)").run(name, pr);
  db.prepare('INSERT INTO queue_step_briefs VALUES (1, 1, ?, ?)').run(name, brief);
}

const drafts = (c: OpenPrCount) => ('drafts' in c ? c.drafts : undefined);
const list = (drafts: number[]) => JSON.stringify(drafts.map((number) => ({ number, isDraft: true })));

test('four note drafts at the limit of ten leave the limit free', () => {
  const db = store();
  for (const pr of [101, 102, 103, 104]) step(db, `nerv:F-1-T${pr}`, pr, `${VERIFY_BRIEF} #1 merged`);
  step(db, 'nerv:F-1-T200', 201, 'a code step'); // a draft of an ordinary step still counts
  const run = () => list([101, 102, 103, 104, 201, 202, 203, 204, 205, 206]);
  assert.equal(drafts(countMoving(db, 'nerv', undefined, run)), 6);
});

test('a repository with no note draft counts every draft', () => {
  const run = () => list([1, 2, 3]);
  assert.equal(drafts(countMoving(store(), 'nerv', undefined, run)), 3);
});

test('a verify step of another repository does not hide a draft', () => {
  const db = store();
  step(db, 'other:F-1-T1', 7, `${VERIFY_BRIEF} #1 merged`);
  assert.equal(drafts(countMoving(db, 'nerv', undefined, () => list([7, 8]))), 2);
});
