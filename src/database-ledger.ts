/**
 * F-174-T18: the ledger's side of the Database window (docs/decisions/coding-database-panel.md, section 3): which
 * database was opened or asked, from where, for how long and how many rows came. Never a statement or a row.
 */
import type { Ledger } from './ledger.ts';
import { OWNER_SOURCE } from './store.ts';

export interface DatabaseUse {
  /** The sortie of an earlier look at the same database, which this one joins. */
  sortieId?: string;
  kind: 'db.connect' | 'db.query' | 'db.write';
  label: string;
  device: string;
  ms: number;
  rows: number;
  ok: boolean;
  started?: true;
}

/** Writes one look down and answers its sortie. */
export function recordDatabaseUse(ledger: Ledger, { sortieId, kind, ...use }: DatabaseUse): string {
  const id = sortieId ?? ledger.openSortie(OWNER_SOURCE, `Database: ${use.label}`.slice(0, 200), 'trusted');
  ledger.note(id, kind, use);
  if (!sortieId) ledger.close(id, 'done');
  return id;
}
