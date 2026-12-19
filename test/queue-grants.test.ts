/**
 * F-221-T06 (follow-up to #1993): the queue tables are created and extended when the service starts on an older
 * database, with no separate migration step.
 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueGrants } from '../src/queue-grants.ts';

const columns = (db: DatabaseSync, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);

describe('F-221-T06: queue_grants migration', () => {
  it('a database without queue_grants has the table, with the additive columns, after start', () => {
    const db = new DatabaseSync(':memory:');
    assert.equal(columns(db, 'queue_grants').length, 0, 'the table is missing before start');
    new QueueGrants(db);
    const found = columns(db, 'queue_grants');
    for (const c of ['queue', 'batch', 'state', 'steps', 'round', 'cover', 'switch_to']) {
      assert.ok(found.includes(c), `queue_grants has ${c}`);
    }
  });

  it('a queue_grants table from before the switch offer gains switch_to and keeps its rows', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(
      'CREATE TABLE queue_grants(queue INTEGER NOT NULL, batch INTEGER NOT NULL, frozen TEXT NOT NULL, approval TEXT, ' +
        "state TEXT NOT NULL CHECK(state IN ('proposed','approved','refused','interrupted','ended')), " +
        'steps TEXT NOT NULL, round INTEGER NOT NULL, reason TEXT, created TEXT NOT NULL, decided TEXT, ' +
        'PRIMARY KEY(queue, batch))',
    );
    db.prepare(
      "INSERT INTO queue_grants VALUES(1, 3, 'frozen', 'ap-1', 'approved', '[]', 1, NULL, '2030-01-08T09:00:00.000Z', NULL)",
    ).run();
    const grants = new QueueGrants(db);
    assert.ok(columns(db, 'queue_grants').includes('switch_to'));
    const g = grants.get(1, 3)!;
    assert.equal(g.state, 'approved');
    assert.equal(g.switchTo, null);
  });
});
