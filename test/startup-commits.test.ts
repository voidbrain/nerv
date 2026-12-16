// B-415: the nervous child runs `recoverQueues` once the Store is open, at the connection's own durability
// (synchronous=FULL), where every commit waits for the disk. On a loaded Windows runner a flush took long enough that
// this step alone stalled past 10 s (CI run 49550680633: "still in start-up step "recovering interrupted jobs"
// after 10099 ms", three times in test/kaji-run.test.ts). The step created its tables one commit at a time: 17 commits
// on a new database, measured from the WAL. It must commit once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.ts';

/** Commit frames in the WAL since its last reset: a frame whose "database size after commit" field is not zero. */
function walCommits(path: string): number {
  const wal = `${path}-wal`;
  if (!existsSync(wal)) return 0;
  const bytes = readFileSync(wal);
  if (bytes.length < 32) return 0;
  const page = bytes.readUInt32BE(8),
    salt1 = bytes.readUInt32BE(16),
    salt2 = bytes.readUInt32BE(20);
  let commits = 0;
  for (let at = 32; at + 24 + page <= bytes.length; at += 24 + page) {
    if (bytes.readUInt32BE(at + 8) !== salt1 || bytes.readUInt32BE(at + 12) !== salt2) break;
    if (bytes.readUInt32BE(at + 4) > 0) commits++;
  }
  return commits;
}

test('B-415: recovering interrupted jobs on a new database commits once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-startup-commits-'));
  const path = join(dir, 'nerv.sqlite');
  const store = new Store(path);
  try {
    store.db.exec('PRAGMA wal_autocheckpoint=0; PRAGMA wal_checkpoint(TRUNCATE)');
    assert.equal(walCommits(path), 0);
    store.recoverQueues();
    const commits = walCommits(path);
    // At most one: once the Store creates these tables itself, the step may have nothing left to commit.
    assert.ok(commits <= 1, `recovering interrupted jobs committed ${commits} times; expected at most 1`);
  } finally {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
