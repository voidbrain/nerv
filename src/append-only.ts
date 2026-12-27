import type { DatabaseSync } from 'node:sqlite';

/**
 * F-137-T03: runs `work` without the guards that make these tables append-only, and puts them back, inside the caller's
 * transaction. For the nightly prune, and for a standby base that takes over what its main pruned; the guards refuse
 * every other writer. Events are only ever rewritten: the guard against deleting one stays.
 */
export function withoutGuards(db: DatabaseSync, tables: readonly string[], work: () => void): void {
  const guards = db
    .prepare(
      "SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name IN (SELECT value FROM json_each(?)) AND name IN (tbl_name||'_no_update',tbl_name||'_no_delete') AND name<>'events_no_delete'",
    )
    .all(JSON.stringify(tables)) as { name: string; sql: string }[];
  for (const g of guards) db.exec(`DROP TRIGGER "${g.name}"`);
  work();
  for (const g of guards) db.exec(g.sql);
}
