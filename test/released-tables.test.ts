// F-005-T39: before an update, the installed NERV tries the new version on a copy of its data and refuses when a table is
// missing afterwards. #2920 dropped one, and only the live NERV said so. The same trial runs here, on a database with the
// tables that a base can have by now (test/fixtures/released-tables.sql, without rows).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { currentReader, rehearseUpgrade, type UpgradeReader } from '../src/upgrade-rehearsal.ts';
// @ts-expect-error a plain ES module tool without types
import { buildReleased, releasedSql, renewed } from '../tools/released-tables.mjs';

const supported = { skip: process.platform === 'win32' };
const RENEW = 'run `node tools/released-tables.mjs` and commit test/fixtures/released-tables.sql';

async function trial(reader?: UpgradeReader): Promise<string[]> {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-released-')));
  try {
    chmodSync(directory, 0o700);
    const database = join(directory, 'database.sqlite');
    buildReleased(database);
    chmodSync(database, 0o600);
    return (await rehearseUpgrade(directory, reader)).blockers;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
const after =
  (sql: string): UpgradeReader =>
  async (database, home) => {
    await currentReader(database, home);
    const db = new DatabaseSync(database);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  };

test('F-005-T39: this version passes the update’s trial on the tables released so far', supported, async () => {
  assert.deepEqual(await trial(), [], 'an update would refuse this version: keep the table, column or index');
});

test('F-005-T39: the trial refuses a version that drops a table, a column or an index', supported, async () => {
  // What F-276-T01 did when the Store opened, in #2920.
  const moved =
    'INSERT INTO outside_agent_runs(step, what, pr, since, beat) SELECT step, what, pr, since, beat FROM outside_agents ORDER BY since;' +
    'DROP TABLE outside_agents;';
  assert.deepEqual(await trial(after(moved)), ['Table outside_agents is missing after the reader ran.']);
  assert.ok(
    (await trial(after('ALTER TABLE queue_standing DROP COLUMN said;'))).includes(
      'Table queue_standing lost column said.',
    ),
  );
  assert.ok(
    (await trial(after('DROP INDEX idx_prompt_samples_time;'))).includes(
      'The index idx_prompt_samples_time is missing after the reader ran.',
    ),
  );
});

test('F-005-T39: the file holds every table and column that the Store makes', async () => {
  assert.equal(await renewed(releasedSql()), releasedSql(), `the file is behind: ${RENEW}`);
});
