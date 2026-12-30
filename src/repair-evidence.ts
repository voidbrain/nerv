/**
 * F-256-T13: what NERV read for each repair, kept until its job starts: the text, the mark around it, whether the repair
 * can touch a weakness, and that somebody has it in hand; and the packages that no newer version repairs, each a
 * question for the owner once. Plain TypeScript.
 */
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { OutcomeRow } from './keeper-outcome.ts';

/**
 * What NERV read for a repair: what the job is told, why it could not be read, who has it in hand, or a question that only
 * the owner answers. `delicate`: it can touch a weakness. `without`: packages that no newer version repairs.
 */
export type RepairRead =
  | { text: string; delicate?: boolean; without?: readonly string[] }
  | { unread: string }
  | { held: string }
  | { owner: string; without?: readonly string[] };

interface Kept {
  at: string;
  text: string | null;
  /** Made for this job: what comes from outside cannot know it. */
  mark: string;
  delicate: number;
  held: string | null;
}

export class RepairEvidence {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS keeper_evidence(repair INTEGER PRIMARY KEY,step TEXT NOT NULL,at TEXT NOT NULL,text TEXT,mark TEXT NOT NULL,delicate INTEGER NOT NULL,held TEXT);
   CREATE TABLE IF NOT EXISTS keeper_asks(project TEXT NOT NULL,name TEXT NOT NULL,at TEXT NOT NULL,told TEXT,PRIMARY KEY(project,name));`);
  }

  of(repair: number, step?: string): Kept | undefined {
    return this.db
      .prepare('SELECT * FROM keeper_evidence WHERE repair=? AND step=coalesce(?,step)')
      .get(repair, step ?? null) as Kept | undefined;
  }
  keep(repair: number, step: string, said: Exclude<RepairRead, { owner: string }>, now: Date): void {
    const [text, delicate] = 'text' in said ? [said.text, said.delicate] : [null, false];
    const mark = `-----${randomBytes(8).toString('hex')}-----`;
    const held = 'held' in said ? said.held : null;
    this.db
      .prepare('INSERT OR REPLACE INTO keeper_evidence VALUES(?,?,?,?,?,?,?)')
      .run(repair, step, now.toISOString(), text, mark, Number(delicate ?? false), held);
  }
  /** The repair is in a queue and what it is told stays; only who has it in hand moves. */
  hold(repair: number, why: string | null): void {
    this.db.prepare('UPDATE keeper_evidence SET held=? WHERE repair=?').run(why, repair);
  }

  /** Keeps each package once; `told`: another question names them. Whether one of them is new. */
  ask(project: string, names: readonly string[], now: Date, told: boolean): boolean {
    const add = this.db.prepare('INSERT OR IGNORE INTO keeper_asks VALUES(?,?,?,?)');
    const at = now.toISOString();
    return names.map((name) => Number(add.run(project, name, at, told ? at : null).changes)).some((n) => n > 0);
  }
  /** The packages the owner has not heard of, as questions of the day's message. */
  asks(): OutcomeRow[] {
    const rows = this.db
      .prepare('SELECT project,name,at FROM keeper_asks WHERE told IS NULL ORDER BY at,project,name')
      .all() as { project: string; name: string; at: string }[];
    return rows.map(({ project, name, at }) => ({
      project,
      kind: 'security-alerts',
      subject: name,
      what: '',
      outcome: 'owner',
      at,
      repair: null,
      why: `${project}: no newer version repairs the package ${name}. What should happen with it?`,
      proof: 'risk',
      author: null,
      reader: null,
      told: null,
      cleared: null,
    }));
  }
  told(rows: readonly OutcomeRow[], now: Date): void {
    const mark = this.db.prepare('UPDATE keeper_asks SET told=? WHERE project=? AND name=? AND at=?');
    for (const o of rows) if (o.repair === null) mark.run(now.toISOString(), o.project, o.subject, o.at);
  }
}
