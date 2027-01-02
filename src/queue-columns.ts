/** The columns the queue tables (src/queue-grants.ts) gained since their first release, each additive. Plain TypeScript. */
import type { DatabaseSync } from 'node:sqlite';

const COLUMNS: Record<string, readonly string[]> = {
  // F-221-T01: a job's end cause, a limit's reset and the Stuck message's mark; F-164-T93: a queue Stop;
  // F-268-T14: the Save whose job limit it counts towards, when it started on a switch's card.
  queue_jobs: ['cause TEXT', 'reset_at TEXT', 'notified TEXT', 'stopped TEXT', 'grant_id TEXT', 'counts_for TEXT'],
  // F-185-T34: the queue grant a batch was started under; F-221-T02: the round's card was a switch offer; F-185-T48: the
  // round follows others whose card was too small for the batch.
  queue_grants: ['cover TEXT', 'switch_to TEXT', 'first_round INTEGER'],
  queue_standing: ['steps INTEGER', 'base TEXT', 'told TEXT'],
};

export function addQueueColumns(db: DatabaseSync): void {
  for (const [table, columns] of Object.entries(COLUMNS)) {
    const have = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    for (const c of columns) if (!have.includes(c.split(' ')[0]!)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${c}`);
  }
}
