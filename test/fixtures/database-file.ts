import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';

/** A database that another process can open too. */
export function databaseFile(t: TestContext): DatabaseSync {
  const folder = mkdtempSync(join(tmpdir(), 'nerv-two-'));
  const db = new DatabaseSync(join(folder, 'nerv.sqlite'));
  t.after(() => {
    db.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  });
  return db;
}
