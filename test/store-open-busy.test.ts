// B-126: the nervous child and the runtime open the same database at start. Opening the Store while another
// connection briefly holds a write lock must wait (busy timeout), not fail at its first read with "database is locked".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { ProcessClient } from '../src/process-client.ts';
import { Store } from '../src/store.ts';

test('B-126: opening the Store waits for a short lock held by another process', { timeout: 20000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-busy-'));
  const path = join(dir, 'nerv.sqlite');
  new Store(path).db.close();
  const holder = spawn(
    process.execPath,
    [
      '-e',
      `const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);
       db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE');console.log('locked');
       setTimeout(()=>{db.exec('COMMIT');db.close();},700);`,
      path,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const exited = new Promise((done) => holder.on('exit', done));
  try {
    await new Promise<void>((done) => holder.stdout.on('data', (d) => String(d).includes('locked') && done()));
    const store = new Store(path);
    assert.equal(
      typeof (store.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      'number',
    );
    store.db.close();
  } finally {
    holder.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-126: a lock that is never released still fails, so a dead holder is not waited on forever', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-busy-'));
  const path = join(dir, 'nerv.sqlite');
  new Store(path).db.close();
  const holder = new DatabaseSync(path);
  holder.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE');
  try {
    const started = Date.now();
    assert.throws(() => new Store(path), /database is locked/);
    assert.ok(Date.now() - started < 15000);
  } finally {
    holder.exec('ROLLBACK');
    holder.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-574: the Store closes its file when the switch to WAL fails, and a failed close does not hide why', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-wal-fails-'));
  const { prepare, close } = DatabaseSync.prototype;
  let db: DatabaseSync | undefined;
  DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
    if (sql === 'PRAGMA journal_mode=WAL') throw Object.assign(new Error('disk I/O error'), { errcode: 10 });
    return prepare.call(this, sql);
  };
  DatabaseSync.prototype.close = function (this: DatabaseSync) {
    close.call(this);
    throw new Error('the close failed');
  };
  try {
    assert.throws(
      () =>
        new Store(join(dir, 'nerv.sqlite'), undefined, {
          onStep: (_step, open) => {
            db = open ?? db;
          },
        }),
      /disk I\/O error/,
    );
    assert.equal(db?.isOpen, false);
  } finally {
    Object.assign(DatabaseSync.prototype, { prepare, close });
    if (db?.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-574: the Store closes its file when another process holds an existing database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-busy-close-'));
  const path = join(dir, 'nerv.sqlite');
  new Store(path).db.close();
  const holder = new DatabaseSync(path);
  holder.exec('BEGIN IMMEDIATE');
  let db: DatabaseSync | undefined;
  try {
    assert.throws(
      () =>
        new Store(path, undefined, {
          onStep: (_step, open) => {
            db = open ?? db;
          },
        }),
      /database is locked/,
    );
    assert.equal(db?.isOpen, false);
  } finally {
    if (db?.isOpen) db.close();
    holder.exec('ROLLBACK');
    holder.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const words = {
  en: /probably another NERV process, is using a database that NERV needs, .*try again.*\(database is locked\)/,
  it: /probabilmente un altro processo di NERV, sta usando un database che serve a NERV: .*riprova.*\(database is locked\)/,
};
for (const language of ['en', 'it'] as const)
  test(
    `B-574: nerv and the service's start error say what holds the database and what to do (${language})`,
    { timeout: 60_000 },
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'nerv-in-use-'));
      const path = join(home, 'nerv.sqlite');
      writeFileSync(join(home, 'config.json'), JSON.stringify({ language }));
      new Store(path, undefined, { home }).db.close();
      const holder = new DatabaseSync(path);
      holder.exec('BEGIN IMMEDIATE');
      const nervous = new ProcessClient(
        new URL('../src/nervous-process.ts', import.meta.url),
        [path, home],
        'nervous',
        5000,
        40_000,
      );
      try {
        const cli = spawn(process.execPath, ['src/cli.ts', 'list'], {
          env: { ...process.env, NERV_HOME: home },
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        let said = '';
        cli.stderr.on('data', (d) => (said += d));
        const [code, start] = await Promise.all([
          new Promise((done) => cli.on('close', done)),
          nervous.call('runtime.ping').then(
            () => 'started',
            (e: Error) => e.message,
          ),
        ]);
        assert.equal(code, 1);
        assert.match(said, words[language]);
        assert.match(start, words[language]);
      } finally {
        await nervous.close();
        holder.exec('ROLLBACK');
        holder.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
