import type { DatabaseSync } from 'node:sqlite';

/** What stands in a database after a restart: the runs at work were begun by a NERV that is gone. */
export const anotherProcess = (db: DatabaseSync): void =>
  db.exec("UPDATE schedule_runs SET reason='begun by an earlier one' WHERE state='pending' AND reason LIKE 'begun%'");
