// F-136-T02: the restore drill NERV runs by itself: a backup is put back into an empty folder and compared; the backup is
// only read. What nobody tried, what failed and what cannot be checked again is due. Invented data in a temporary folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupCommand } from '../src/backup-cli.ts';
import { databasePath } from '../src/config.ts';
import {
  dataFolders,
  drillDue,
  drillHolds,
  drillTrouble,
  goodBackup,
  readDrills,
  runDrills,
  tryRestore,
} from '../src/restore-drill.ts';
import { snapshotDir, takeSnapshot } from '../src/snapshots.ts';

const NOW = new Date('2030-03-10T12:00:00Z');
const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000);

async function base() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-try-'));
  const home = join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  const db = new DatabaseSync(databasePath(home));
  db.exec("CREATE TABLE lamps(name TEXT); INSERT INTO lamps VALUES('hall'),('desk')");
  db.close();
  await takeSnapshot(databasePath(home), snapshotDir(home), '2030-03-10');
  const snapshot = join(snapshotDir(home), 'nerv-2030-03-10.sqlite');
  return { root, home, snapshot, close: () => rmSync(root, { recursive: true, force: true }) };
}

test('F-136-T02: a backup comes back whole from an empty folder; the backup and its folder stay as they were', async () => {
  const b = await base();
  try {
    const before = [readFileSync(b.snapshot), statSync(b.snapshot).mtimeMs, readdirSync(snapshotDir(b.home))];
    const temp = join(b.root, 'temp');
    mkdirSync(temp);
    const drill = tryRestore('nerv', b.snapshot, NOW, temp);
    assert.equal(drill.failed, undefined);
    assert.deepEqual([drill.backup, drill.tables, drill.rows], ['nerv-2030-03-10.sqlite', 1, 2]);
    assert.deepEqual(
      [readFileSync(b.snapshot), statSync(b.snapshot).mtimeMs, readdirSync(snapshotDir(b.home))],
      before,
    );
    assert.deepEqual(readdirSync(temp), [], 'nothing of the drill stays');
  } finally {
    b.close();
  }
});

test('F-136-T02: a backup cut short is no good backup, and its restore fails with why', async () => {
  const b = await base();
  try {
    truncateSync(b.snapshot, statSync(b.snapshot).size - 4096);
    assert.equal(goodBackup(b.snapshot), null);
    assert.ok(tryRestore('nerv', b.snapshot, NOW).failed);
    assert.equal(dataFolders(b.home, b.root)[0]!.newest, null);
  } finally {
    b.close();
  }
});

test('F-136-T02: a restore is due when never tried, when old, and when its backup is gone or another', async () => {
  const b = await base();
  try {
    const folder = () => dataFolders(b.home, b.root)[0]!;
    assert.equal(drillDue(folder(), undefined, 30, NOW), true);
    assert.equal(runDrills(b.home, { days: 30, now: NOW, userHome: b.root }).length, 1);
    const [drill] = readDrills(b.home);
    assert.ok(drill && drillHolds(drill, folder()));
    assert.equal(runDrills(b.home, { days: 30, now: later(29), userHome: b.root }).length, 0);
    assert.equal(drillDue(folder(), drill, 30, later(31)), true);
    const failed = { ...drill, failed: 'invented' };
    assert.match(drillTrouble(folder(), failed, 30, NOW)!, /failed: invented/);
    assert.equal(drillDue(folder(), failed, 30, NOW), false, 'not every hour');
    assert.equal(drillDue(folder(), failed, 30, later(1)), true);
    // A record somebody wrote by hand has the check sum of no backup.
    assert.equal(drillDue(folder(), { ...drill, sum: 'f'.repeat(64) }, 30, NOW), true);
    cpSync(b.snapshot, join(snapshotDir(b.home), 'nerv-2030-03-11.sqlite'));
    assert.equal(drillDue(folder(), drill, 30, NOW), false, 'the tried one is still there');
    rmSync(b.snapshot);
    assert.equal(drillDue(folder(), drill, 30, NOW), true);
  } finally {
    b.close();
  }
});

test('F-136-T02: an app with data of its own is a data folder too, with its newest backup and whether it changed since', async () => {
  const b = await base();
  try {
    const manifest = {
      contract: 1,
      id: 'clay',
      name: 'Lamps',
      icon: 'L',
      what: { en: 'Invented', it: 'Inventata' },
      version: '1.0.0',
      source: { checkout: join(b.root, 'lamps'), commit: 'a'.repeat(40) },
      address: 'http://127.0.0.1:4310',
      runs: 'on-demand',
      data: 'own',
    };
    writeFileSync(
      join(b.home, 'apps.json'),
      JSON.stringify({
        version: 1,
        apps: [{ kind: 'mac', id: 'clay', app: manifest, current: 'app', fingerprint: 'f'.repeat(64) }],
      }),
      { mode: 0o600 },
    );
    const data = join(b.root, '.clay/data');
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, 'lamps.json'), '[]');
    const app = () => dataFolders(b.home, b.root).find((f) => f.id === 'clay')!;
    assert.deepEqual([app().newest, app().changed], [null, true]);
    mkdirSync(join(b.root, '.clay/backups/one'), { recursive: true });
    writeFileSync(join(b.root, '.clay/backups/one/lamps.json'), '[]');
    // The backup's time is kept in whole milliseconds: data written just before it, in the same one, has not changed since.
    utimesSync(join(data, 'lamps.json'), 1_900_000_000.0001, 1_900_000_000.0001);
    utimesSync(join(b.root, '.clay/backups/one'), 1_900_000_000.0003, 1_900_000_000.0003);
    assert.equal(app().changed, false);
    assert.deepEqual(
      runDrills(b.home, { days: 30, now: NOW, userHome: b.root }).map((d) => [d.folder, d.failed]),
      [
        ['nerv', undefined],
        ['clay', undefined],
      ],
    );
  } finally {
    b.close();
  }
});

test('F-136-T02: nerv backup drill tries what is due and says what came back', async () => {
  const b = await base();
  try {
    const said: string[] = [];
    const io = { readSecret: async () => '', flag: () => undefined, print: (l: string) => void said.push(l) };
    await backupCommand(b.home, ['drill'], io);
    assert.match(
      said[0]!,
      /^nerv: nerv-2030-03-10\.sqlite was put back and is what was kept: \d+ bytes, 1 tables, 2 rows\.$/,
    );
    assert.ok(existsSync(join(b.home, 'restore-drills.json')));
    await backupCommand(b.home, ['drill'], io);
    assert.match(said[1]!, /^No restore to try/);
  } finally {
    b.close();
  }
});
