// B-162-T01: the service logs only grew (no rotation), and a nearly full disk let the nightly snapshot run into it
// with no owner notice. One test for each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { rotateServiceLogs } from '../src/service.ts';
import { snapshotDates, snapshotDir, startSnapshots } from '../src/snapshots.ts';

const until = async (done: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; !done();) {
    if (Date.now() > end) throw Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

test('B-162-T01: service.log and service-error.log rotate at a size limit, keeping a few files, in place', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-logs-'));
  try {
    const log = join(home, 'service.log'),
      errors = join(home, 'service-error.log');
    writeFileSync(log, 'first week\n'.repeat(200));
    writeFileSync(errors, 'small\n');
    const inode = statSync(log).ino;
    rotateServiceLogs(home, 1000, 2);
    // launchd keeps the file open: the same file is emptied, its content moved to .1.
    assert.equal(statSync(log).ino, inode);
    assert.equal(statSync(log).size, 0);
    assert.match(readFileSync(log + '.1', 'utf8'), /^first week/);
    assert.equal(readFileSync(errors, 'utf8'), 'small\n', 'a log under the limit is left alone');
    for (const week of ['second week', 'third week']) {
      writeFileSync(log, `${week}\n`.repeat(200));
      rotateServiceLogs(home, 1000, 2);
    }
    assert.match(readFileSync(log + '.1', 'utf8'), /^third week/);
    assert.match(readFileSync(log + '.2', 'utf8'), /^second week/);
    assert.ok(!existsSync(log + '.3'), 'only the newest two are kept');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-162-T01: below the free-space threshold the snapshot is skipped and the owner told once, and again when space is back', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-disk-')),
    home = join(root, 'home');
  mkdirSync(home);
  const db = new DatabaseSync(join(home, 'nerv.sqlite'));
  db.exec(
    "CREATE TABLE reminders (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO reminders (title) VALUES ('Feed the cat')",
  );
  let free = 10 * 1024 * 1024; // 10 MB left
  const notices: string[] = [],
    lines: string[] = [];
  const stop = startSnapshots(
    home,
    () => join(home, 'nerv.sqlite'),
    () => 'UTC',
    (l) => lines.push(l),
    5,
    () => undefined,
    undefined,
    () => new Date('2030-01-15T12:00:00Z'),
    (message: string) => notices.push(message),
    () => free,
  );
  try {
    await until(() => notices.length === 1);
    await new Promise((r) => setTimeout(r, 50)); // more ticks while the disk stays low
    assert.equal(notices.length, 1, 'one notice per low-disk episode');
    assert.match(notices[0]!, /disk/i);
    assert.ok(!notices[0]!.includes(root), 'the notice names no path');
    assert.deepEqual(snapshotDates(snapshotDir(home)), [], 'no snapshot on a nearly full disk');
    free = 50 * 1024 * 1024 * 1024;
    await until(() => snapshotDates(snapshotDir(home)).length === 1);
    await until(() => notices.length === 2);
    assert.match(notices[1]!, /disk/i);
  } finally {
    await stop();
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
