// B-288: on a slow Windows runner the nervous child stalled 30 s in its start-up step "database: first reads" (CI run
// 48344057532). On a new database that step made commits before the switch to WAL: each one in the rollback journal
// at synchronous=FULL, which creates, flushes and deletes a journal file (slow on a loaded Windows disk). Every
// start-up commit belongs after the switch to WAL, where B-126-T03 lowers the durability for the start-up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.ts';

test('B-288: the first reads of a new database commit nothing before the switch to WAL', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-first-reads-'));
  const seen: { tables: number; journal: string }[] = [];
  const store = new Store(join(dir, 'nerv.sqlite'), undefined, {
    onStep: (step, db) => {
      if (step !== 'database: journal mode and core schema' || !db) return;
      seen.push({
        tables: (db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table'").get() as { n: number }).n,
        journal: (db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode,
      });
    },
  });
  try {
    assert.deepEqual(seen, [{ tables: 0, journal: 'wal' }]);
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
