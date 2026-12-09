// B-161-T01: a nightly snapshot or off-host copy that fails two nights in a row tells the owner once; one failure only
// logs. The service restarts between the two nights, so the count has to survive it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBackupKey } from '../src/offhost.ts';
import { startSnapshots } from '../src/snapshots.ts';

const key = createBackupKey('correct horse battery');

const until = async (done: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; !done();) {
    if (Date.now() > end) throw Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

function nights(database: (root: string) => string, copies: (root: string) => string[] | undefined) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-backup-notice-')),
    home = join(root, 'home');
  mkdirSync(home);
  const db = new DatabaseSync(join(home, 'nerv.sqlite'));
  db.exec(
    "CREATE TABLE reminders (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO reminders (title) VALUES ('Feed the cat')",
  );
  const lines: string[] = [],
    notices: string[] = [];
  let at = new Date('2030-01-15T12:00:00Z');
  const night = async (date: string) => {
    at = new Date(`${date}T12:00:00Z`);
    const seen = lines.length;
    const list = copies(root);
    const stop = startSnapshots(
      home,
      () => database(root),
      () => 'UTC',
      (l) => lines.push(l),
      5,
      () => (list ? { publicKey: key.publicKey, copies: list } : undefined),
      undefined,
      () => at,
      (message: string) => notices.push(message),
    );
    await until(() => lines.length > seen);
    await stop(); // a restart before the next night
  };
  return { root, lines, notices, night, done: () => (db.close(), rmSync(root, { recursive: true, force: true })) };
}

test('B-161-T01: two failed nightly snapshots produce one owner notice, the first only a log line', async () => {
  const f = nights(
    (root) => join(root, 'missing', 'nerv.sqlite'),
    () => undefined,
  );
  try {
    await f.night('2030-01-15');
    assert.match(f.lines.join('\n'), /Nightly snapshot for 2030-01-15 failed/);
    assert.equal(f.notices.length, 0, 'one failure only logs');
    await f.night('2030-01-16');
    assert.equal(f.notices.length, 1, `one notice after the second failed night; log:\n${f.lines.join('\n')}`);
    assert.match(f.notices[0]!, /snapshot/i);
    assert.ok(!f.notices[0]!.includes(f.root), 'the notice carries the reason, never a path');
  } finally {
    f.done();
  }
});

test('B-161-T01: two failed nightly off-host copies produce one owner notice, the first only a log line', async () => {
  const f = nights(
    (root) => join(root, 'home', 'nerv.sqlite'),
    (root) => [join(root, 'disk-not-connected')],
  );
  try {
    await f.night('2030-01-15');
    assert.match(f.lines.join('\n'), /Off-host copy 1 for 2030-01-15/);
    assert.equal(f.notices.length, 0, 'one failure only logs');
    await f.night('2030-01-16');
    assert.equal(f.notices.length, 1, `one notice after the second failed night; log:\n${f.lines.join('\n')}`);
    assert.match(f.notices[0]!, /off-host copy 1/i);
    assert.ok(!f.notices[0]!.includes(f.root), 'the notice carries the reason, never a path');
  } finally {
    f.done();
  }
});

test('B-161-T02: after a notice, the next good night tells the owner the copy works again, once', async () => {
  const f = nights(
    (root) => join(root, 'home', 'nerv.sqlite'),
    (root) => [join(root, 'disk')],
  );
  try {
    await f.night('2030-01-15');
    await f.night('2030-01-16');
    assert.equal(f.notices.length, 1);
    mkdirSync(join(f.root, 'disk')); // the disk is connected again
    const stop = startSnapshots(
      join(f.root, 'home'),
      () => join(f.root, 'home', 'nerv.sqlite'),
      () => 'UTC',
      (l) => f.lines.push(l),
      5,
      () => ({ publicKey: key.publicKey, copies: [join(f.root, 'disk')] }),
      undefined,
      () => new Date('2030-01-17T12:00:00Z'),
      (message: string) => f.notices.push(message),
    );
    await until(() => f.notices.length === 2);
    await new Promise((r) => setTimeout(r, 50)); // a few more ticks: no further notice
    await stop();
    assert.deepEqual(f.notices.slice(1), ['Off-host copy 1 works again.']);
  } finally {
    f.done();
  }
});
