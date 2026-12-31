// F-256-T55: one list of the loops that must go on after an item that fails, and name it. Each runs with a broken item
// in the middle: the items before and after it are still done, and the broken one is said.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { LandingRounds } from '../src/landing-rounds.ts';
import { at, keeperWorld, NIGHT } from './fixtures/keeper-round.ts';

test('LandingRounds.prove: a commit that cannot be asked about does not stop the proof of the others', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE landings(id INTEGER PRIMARY KEY, repo TEXT, pr INTEGER, merged_as TEXT, proof TEXT); INSERT INTO landings VALUES(1,'alpha',11,'aaa',NULL),(2,'alpha',12,'bbb',NULL),(3,'alpha',13,'ccc',NULL)",
  );
  const rounds = new LandingRounds(db);
  const unasked = await rounds
    .prove('alpha', async (sha) => {
      if (sha === 'bbb') throw new Error('GitHub did not answer');
      return true;
    })
    .catch(() => undefined);
  const proof = (id: number) =>
    (db.prepare('SELECT proof FROM landings WHERE id=?').get(id) as { proof: string | null }).proof;
  assert.equal(proof(1), 'held');
  assert.equal(proof(2), null, 'the broken one stays unproved, to be asked again');
  assert.equal(proof(3), 'held', 'the one after it is still proved');
  assert.deepEqual(unasked, [12], 'the broken one is named by its pull request');
});

test('LandingRounds.prove: a proof that cannot be kept is no silence of GitHub, and is not hidden', async () => {
  const db = new DatabaseSync(':memory:');
  const rounds = new LandingRounds(db);
  db.exec(
    "CREATE TABLE landings(id INTEGER PRIMARY KEY, repo TEXT, pr INTEGER, merged_as TEXT, proof TEXT); INSERT INTO landings VALUES(1,'alpha',11,'aaa',NULL); CREATE TRIGGER full BEFORE UPDATE ON landings BEGIN SELECT RAISE(ABORT, 'the disk is full'); END",
  );
  await assert.rejects(
    rounds.prove('alpha', async () => true),
    /the disk is full/,
  );
});

test('KeeperRound.look: a solution reading that fails does not stop the other one, and is named', async () => {
  const w = keeperWorld({
    graph: async () => ({ nodes: [], projects: ['alpha'] }),
    solution: {
      repositories: async () => {
        throw new Error('the list of repositories cannot be read');
      },
      settings: async () => ({ names: ['setting-one'] }),
    },
  });
  await w.round.tick(at(NIGHT)).catch(() => undefined);
  assert.ok(
    w.round.unread().some((u) => u.what === 'solution:repository'),
    'the broken one is named',
  );
  assert.ok(
    w.round.unread().every((u) => u.what !== 'solution:setting'),
    'the other one was read',
  );
  assert.ok(w.db.prepare("SELECT 1 FROM solution_looks WHERE kind='setting'").get(), 'and kept');
});
