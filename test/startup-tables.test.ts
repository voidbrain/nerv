// B-444-T11: the Store opens its database with synchronous lowered to NORMAL, so the tables it creates do not wait for the
// disk; the connection then goes back to FULL, where every commit waits. A table that the nervous child creates after
// that costs a disk flush each on a new database: on a loaded Windows runner (0.7-2 s a flush) the step after the Store
// passed 10 s and test/worker-link-heartbeat.test.ts timed out (CI job 157958303776). So the real child, started and
// ready, must hold no table or index that the Store had not already created when it opened.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
