// F-005-T39: test/fixtures/released-tables.sql holds every table, column, index and trigger that a base can have by now,
// without a row. test/released-tables.test.ts runs the update's own trial on it: a change that drops one of them is red
// in CI, not on the live NERV. After a change that adds a table or a column: `node tools/released-tables.mjs`.
// `--from DATABASE` starts from that database's tables instead, for those made only when first used. It reads names and
// columns, never a row. Nothing may leave the file: the tool refuses, as the update would.
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export const RELEASED = fileURLToPath(new URL('../test/fixtures/released-tables.sql', import.meta.url));
const HEAD = '-- Written by tools/released-tables.mjs (F-005-T39); no rows. Never take a line out: an update may drop nothing.\n';

/** @param {string} [path] */
export const releasedSql = (path = RELEASED) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');

/**
 * What the database is made of, as SQL that builds it again. A search index makes its own inner tables.
 * @param {DatabaseSync} db
 */
export function tablesSql(db) {
  const all = /** @type {{ type: string; name: string; sql: string }[]} */ (
    db
      .prepare(
        "SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND substr(name,1,7)<>'sqlite_' " +
          "ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name",
      )
      .all()
  );
  const search = all.filter((o) => /^CREATE VIRTUAL TABLE/i.test(o.sql)).map((o) => o.name);
  const inner = (/** @type {string} */ name) =>
    search.some((s) => ['_data', '_idx', '_content', '_docsize', '_config'].some((end) => name === s + end));
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
  return [HEAD, ...all.filter((o) => !inner(o.name)).map((o) => `${o.sql};\n`), `PRAGMA user_version=${version};\n`].join('');
}

/**
 * A database file at `path` made from that SQL.
 * @param {string} path
 * @param {string} [sql]
 */
export function buildReleased(path, sql = releasedSql()) {
  const db = new DatabaseSync(path);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

/**
 * The names of tables, columns, indexes and triggers in that SQL.
 * @param {string} sql
 */
export function namesIn(sql) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(sql);
    const objects = /** @type {{ type: string; name: string }[]} */ (
      db.prepare("SELECT type,name FROM sqlite_master WHERE substr(name,1,7)<>'sqlite_' ORDER BY type,name").all()
    );
    return objects.flatMap((o) => [
      `${o.type} ${o.name}`,
      ...(o.type === 'table'
        ? db.prepare('SELECT name FROM pragma_table_info(?)').all(o.name).map((c) => `column ${o.name}.${c.name}`)
        : []),
    ]);
  } finally {
    db.close();
  }
}

/**
 * The file as it should be now: its tables, opened once by this checkout's Store.
 * @param {string} sql
 */
export async function renewed(sql) {
  const { currentReader } = await import('../src/upgrade-rehearsal.ts');
  const home = mkdtempSync(join(tmpdir(), 'nerv-released-tables-'));
  const path = join(home, 'nerv.sqlite');
  try {
    buildReleased(path, sql);
    await currentReader(path, home);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return tablesSql(db);
    } finally {
      db.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** @param {string} database */
function schemaOf(database) {
  const db = new DatabaseSync(resolve(database), { readOnly: true });
  try {
    // A base with root-bound trust is at 6 and asks for its configuration; the tables are the same.
    return tablesSql(db).replace(/PRAGMA user_version=6;/, 'PRAGMA user_version=5;');
  } finally {
    db.close();
  }
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const [option, from, ...more] = process.argv.slice(2);
  if (more.length || (option !== undefined && (option !== '--from' || !from))) {
    console.error('Usage: node tools/released-tables.mjs [--from DATABASE]');
    process.exit(64);
  }
  const before = releasedSql();
  const base = from ? schemaOf(from) : before;
  const after = await renewed(base);
  const kept = new Set(namesIn(after));
  const gone = [...new Set([...namesIn(before), ...namesIn(base)])].filter((name) => !kept.has(name));
  if (gone.length) {
    console.error(`Not written: an update would refuse this, since it loses ${gone.join(', ')}.`);
    process.exit(1);
  }
  writeFileSync(RELEASED, after);
  console.log(after === before ? 'Nothing new.' : `Written: ${RELEASED}`);
}
