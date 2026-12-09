/**
 * F-184-T07: one draft table in NERV's SQLite for every owner change that waits for a Commit. Operational state only,
 * never a source of truth: each kind commits through its existing PR path and drops on open PR.
 */
import type { DatabaseSync } from 'node:sqlite';

// F-184-T07: one table, one kind per change. The steps that build the other owner changes (queue moves, parked items,
// area edits, Timeline moves: F-160-T03, F-170-T13) add their kind here instead of a table of their own.
export const WORKSHOP_DRAFT_KINDS = ['positions', 'order'] as const;

export type WorkshopDraftKind = (typeof WORKSHOP_DRAFT_KINDS)[number];

const KIND_SET: ReadonlySet<string> = new Set(WORKSHOP_DRAFT_KINDS);

export const WORKSHOP_DRAFTS_SCHEMA = `CREATE TABLE IF NOT EXISTS workshop_drafts(
  kind TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated TEXT NOT NULL)`;

export interface StoredWorkshopDraft<T = unknown> {
  kind: WorkshopDraftKind;
  payload: T;
  updated: string;
}

export function assertDraftKind(kind: string): WorkshopDraftKind {
  if (!KIND_SET.has(kind)) {
    throw new Error(`Unknown draft kind "${kind}". Expected one of: ${WORKSHOP_DRAFT_KINDS.join(', ')}.`);
  }
  return kind as WorkshopDraftKind;
}

/**
 * One SQLite store holding at most one pending draft per WorkshopDraftKind.
 * Automatically migrates any pre-existing row from legacy `workshop_order_draft` or
 * `workshop_positions_draft` tables on first read/construction.
 */
export class WorkshopDraftStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(WORKSHOP_DRAFTS_SCHEMA);
    this.migrateLegacy();
  }

  /** Moves a draft left in the tables used before F-184-T07 into this one, once: the old tables are dropped in the
   * same transaction, so a draft committed or dropped later never comes back at the next start. */
  private migrateLegacy(): void {
    const tables = new Set(
      (
        this.db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('workshop_order_draft', 'workshop_positions_draft')",
          )
          .all() as { name: string }[]
      ).map((r) => r.name),
    );
    if (!tables.size) return;
    const insert = this.db.prepare('INSERT OR IGNORE INTO workshop_drafts(kind, payload, updated) VALUES(?, ?, ?)');
    this.db.exec('BEGIN');
    try {
      if (tables.has('workshop_order_draft')) {
        const row = this.db
          .prepare('SELECT refs, base, moved, updated FROM workshop_order_draft WHERE id = 1')
          .get() as { refs: string; base: string; moved: string; updated: string } | undefined;
        if (row)
          insert.run(
            'order',
            JSON.stringify({ refs: JSON.parse(row.refs), base: row.base, moved: JSON.parse(row.moved) }),
            row.updated,
          );
        this.db.exec('DROP TABLE workshop_order_draft');
      }
      if (tables.has('workshop_positions_draft')) {
        const row = this.db.prepare('SELECT request, updated FROM workshop_positions_draft WHERE id = 1').get() as
          { request: string; updated: string } | undefined;
        if (row) insert.run('positions', row.request, row.updated);
        this.db.exec('DROP TABLE workshop_positions_draft');
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  get<T = unknown>(kind: WorkshopDraftKind): StoredWorkshopDraft<T> | null {
    const k = assertDraftKind(kind);
    const row = this.db.prepare('SELECT payload, updated FROM workshop_drafts WHERE kind = ?').get(k) as
      { payload: string; updated: string } | undefined;
    return row ? { kind: k, payload: JSON.parse(row.payload) as T, updated: row.updated } : null;
  }

  save<T = unknown>(kind: WorkshopDraftKind, payload: T, now = new Date()): StoredWorkshopDraft<T> {
    const k = assertDraftKind(kind);
    const updated = now.toISOString();
    this.db
      .prepare(
        'INSERT INTO workshop_drafts(kind, payload, updated) VALUES(?, ?, ?) ' +
          'ON CONFLICT(kind) DO UPDATE SET payload = excluded.payload, updated = excluded.updated',
      )
      .run(k, JSON.stringify(payload), updated);
    return { kind: k, payload, updated };
  }

  drop(kind: WorkshopDraftKind): void {
    const k = assertDraftKind(kind);
    this.db.prepare('DELETE FROM workshop_drafts WHERE kind = ?').run(k);
  }
}
