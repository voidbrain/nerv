/**
 * F-256-T19 (owner, 2026-12-30: "can fake / think has run?"): what a keeper leaves with each reading, so that code can
 * look again whether it was made: the rows, files and commits it read. A reading without it counts for nothing.
 * Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';

export interface Proof {
  at: string;
  /** What was read, as the keeper that wrote it reads it again. */
  read: unknown;
}

export class KeeperProofs {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS keeper_proofs(project TEXT NOT NULL,kind TEXT NOT NULL,at TEXT NOT NULL,read TEXT NOT NULL,PRIMARY KEY(project,kind))',
    );
  }
  keep(project: string, kind: string, at: Date, read: unknown): void {
    this.db
      .prepare(
        'INSERT INTO keeper_proofs VALUES(?,?,?,?) ON CONFLICT(project,kind) DO UPDATE SET at=excluded.at,read=excluded.read',
      )
      .run(project, kind, at.toISOString(), JSON.stringify(read));
  }
  of(project: string, kind: string): Proof | null {
    const row = this.db.prepare('SELECT at,read FROM keeper_proofs WHERE project=? AND kind=?').get(project, kind) as
      { at: string; read: string } | undefined;
    return row ? { at: row.at, read: JSON.parse(row.read) as unknown } : null;
  }
}

export type LookState = 'ok' | 'found' | 'unread' | 'late' | 'stuck' | 'off' | 'unproven';
/** One look as a page shows it; only `ok` is green. */
export interface LookView {
  kind: string;
  state: LookState;
  /** When it was last made. */
  at: string | null;
  since: string | null;
  /** Why it could not be read, or what is wrong with the look itself. */
  why?: string;
  findings: { what: string; clears: string; since: string }[];
}
