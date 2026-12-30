// B-444-T11: the Store opens its database with synchronous lowered to NORMAL, so the tables it creates do not wait for the
// disk; the connection then goes back to FULL, where every commit waits. A table that the nervous child creates after
// that costs a disk flush each on a new database: on a loaded Windows runner (0.7-2 s a flush) the step after the Store
// passed 10 s and test/worker-link-heartbeat.test.ts timed out (CI job 157958303776). So the real child, started and
// ready, must hold no table or index that the Store had not already created when it opened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const schema = (path: string): string[] => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','index') ORDER BY name").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
  } finally {
    db.close();
  }
};

test('B-444-T11: the nervous child creates no table after the Store has opened', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-startup-tables-'));
  try {
    const home = (name: string) => {
      const dir = mkdtempSync(join(root, `${name}-`));
      writeFileSync(join(dir, 'config.json'), '{}');
      return dir;
    };
    const opened = home('store');
    new Store(join(opened, 'nerv.sqlite'), undefined, { home: opened }).close();
    const started = home('child');
    const runtime = new Runtime(join(started, 'nerv.sqlite'), undefined, started);
    try {
      await runtime.ready();
    } finally {
      await runtime.close();
    }
    const known = new Set(schema(join(opened, 'nerv.sqlite')));
    assert.deepEqual(
      schema(join(started, 'nerv.sqlite')).filter((name) => !known.has(name)),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The queue tables gain columns with ALTER TABLE after a look at the columns they have. The Store now does that while it
// opens, so two processes opening one older database (the service and a `nerv` command) must not both add a column.
test('B-444-T11: another process cannot add a queue column between the look and the ALTER while the Store opens', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-startup-alter-'));
  const path = join(home, 'nerv.sqlite');
  const exec = DatabaseSync.prototype.exec;
  try {
    const first = new Store(path, undefined, { home });
    first.queues();
    first.close();
    const older = new DatabaseSync(path);
    older.exec('ALTER TABLE queue_standing DROP COLUMN steps');
    older.close();
    let other = 'never tried';
    DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
      if (sql.startsWith('ALTER TABLE queue_standing')) {
        DatabaseSync.prototype.exec = exec;
        const second = new DatabaseSync(path, { timeout: 0 });
        try {
          second.exec(sql);
          other = 'added it';
        } catch (e) {
          other = (e as Error).message;
        } finally {
          second.close();
        }
      }
      return exec.call(this, sql);
    };
    const store = new Store(path, undefined, { home });
    store.close();
    assert.match(other, /locked/);
  } finally {
    DatabaseSync.prototype.exec = exec;
    rmSync(home, { recursive: true, force: true });
  }
});

// B-444-T12: the same race for the columns the Store, Memory and DeliveryChannels add at open: each reads table_info and
// then runs ALTER TABLE outside a transaction, so two processes opening one new database can both add the column ("duplicate
// column name"). The look and the ALTER must be one write transaction: a second connection is then locked out between them.
const columns: { table: string; column: string; drop?: string }[] = [
  { table: 'coding_job_plans', column: 'hidden' },
  { table: 'delivery_channels', column: 'receipt', drop: 'DROP INDEX delivery_channels_receipt' },
  { table: 'delivery_channels', column: 'attempt_at' },
  { table: 'episodes', column: 'tainted' },
  { table: 'episodes', column: 'forgotten' },
  { table: 'episodes', column: 'requests' },
  { table: 'events', column: 'v' },
  { table: 'keeper_readings', column: 'main' },
  { table: 'keeper_readings', column: 'over' },
  { table: 'push_subscriptions', column: 'device_id' },
  { table: 'terminal_open', column: 'unguarded' },
];
for (const { table, column, drop } of columns) {
  test(`B-444-T12: another process cannot add ${table}.${column} between the look and the ALTER while the Store opens`, () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-startup-column-'));
    const path = join(home, 'nerv.sqlite');
    const exec = DatabaseSync.prototype.exec;
    try {
      new Store(path, undefined, { home }).close();
      const older = new DatabaseSync(path);
      if (drop) older.exec(drop);
      older.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      older.close();
      let other = 'never tried';
      DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
        if (sql.startsWith(`ALTER TABLE ${table} ADD COLUMN ${column} `)) {
          DatabaseSync.prototype.exec = exec;
          const second = new DatabaseSync(path, { timeout: 0 });
          try {
            second.exec(sql);
            other = 'added it';
          } catch (e) {
            other = (e as Error).message;
          } finally {
            second.close();
          }
        }
        return exec.call(this, sql);
      };
      new Store(path, undefined, { home }).close();
      assert.match(other, /locked/);
    } finally {
      DatabaseSync.prototype.exec = exec;
      rmSync(home, { recursive: true, force: true });
    }
  });
}

test('B-444-T12: another process cannot change the tables between the look at the summaries index and its filling', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-startup-index-'));
  const path = join(home, 'nerv.sqlite');
  const exec = DatabaseSync.prototype.exec;
  let other = 'never tried';
  try {
    DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
      if (sql.startsWith('INSERT INTO episodes_fts')) {
        DatabaseSync.prototype.exec = exec;
        const second = new DatabaseSync(path, { timeout: 0 });
        try {
          second.exec('CREATE TABLE other_process(id TEXT)');
          other = 'changed them';
        } catch (e) {
          other = (e as Error).message;
        } finally {
          second.close();
        }
      }
      return exec.call(this, sql);
    };
    new Store(path, undefined, { home }).close();
    assert.match(other, /locked/);
  } finally {
    DatabaseSync.prototype.exec = exec;
    rmSync(home, { recursive: true, force: true });
  }
});

// B-444-T12: SQLite does not wait its busy timeout at the switch to WAL (the connection already reads), so the process
// that comes second got "database is locked" at once. Real processes: the lock is between them.
const opener = async (): Promise<ChildProcess> => {
  const child = fork(new URL('./fixtures/store-opener.ts', import.meta.url));
  await once(child, 'message');
  return child;
};
const ask = async (child: ChildProcess, what: 'open' | 'hold', home: string): Promise<unknown> => {
  const answer = once(child, 'message');
  child.send({ what, home, path: join(home, 'nerv.sqlite') });
  return (await answer)[0];
};

test('B-444-T12: the Store waits at the switch to WAL while another process writes the new database', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-startup-wal-'));
  const other = await opener();
  try {
    assert.equal(await ask(other, 'hold', home), 'held');
    new Store(join(home, 'nerv.sqlite'), undefined, { home }).close();
  } finally {
    other.kill();
    await once(other, 'exit');
    rmSync(home, { recursive: true, force: true });
  }
});

test('B-444-T12: two processes that open one new database at once both succeed', async () => {
  const pair = await Promise.all([opener(), opener()]);
  const homes: string[] = [];
  try {
    const answers: unknown[] = [];
    for (let round = 0; round < 20; round++) {
      const home = mkdtempSync(join(tmpdir(), 'nerv-startup-race-'));
      homes.push(home);
      answers.push(...(await Promise.all(pair.map((child) => ask(child, 'open', home)))));
    }
    assert.deepEqual(
      answers.filter((a) => a !== 'ok'),
      [],
    );
  } finally {
    for (const child of pair) {
      child.kill();
      await once(child, 'exit');
    }
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  }
});
