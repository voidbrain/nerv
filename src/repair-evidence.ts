/**
 * F-256-T13: what NERV read for each repair, kept until its job starts: the text, the mark around it, whether the repair
 * can touch a weakness, and that somebody has it in hand; and the packages that no newer version repairs, each a
 * question for the owner once. Plain TypeScript.
 */
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { OutcomeRow } from './keeper-outcome.ts';

/** B-651-T03: a package that an open pull request of Dependabot updates. */
export interface OtherPr {
  number: number;
  name: string;
}
/** Why a repair is in Dependabot's hands. */
export const dependabotHas = (prs: readonly OtherPr[]) =>
  `Dependabot has it: ${prs.map((p) => `${p.name} in #${p.number}`).join(', ')}.`;

/**
 * What NERV read for a repair: what the job is told, why it could not be read, who has it in hand, or a question that only
 * the owner answers. `delicate`: it can touch a weakness. `without`: packages that no newer version repairs. `prs`:
 * what Dependabot has for the packages of the alerts; absent when nobody looked.
 */
export type RepairRead =
  | { text: string; delicate?: boolean; without?: readonly string[]; prs?: readonly OtherPr[] }
  | { unread: string }
  | { held: string; without?: readonly string[]; prs?: readonly OtherPr[] }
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
  /** B-651-T03: keeps each pull request of Dependabot once; one that is gone before the owner heard of it is not asked. */
  askPrs(project: string, prs: readonly OtherPr[], now: Date): void {
    const names = [...new Set(prs.map((p) => `#${p.number}`))];
    this.db
      .prepare(
        "DELETE FROM keeper_asks WHERE project=? AND name LIKE '#%' AND told IS NULL AND name NOT IN (SELECT value FROM json_each(?))",
      )
      .run(project, JSON.stringify(names));
    this.ask(project, names, now, false);
  }
  /** The packages the owner has not heard of, as questions of the day's message. */
  asks(): OutcomeRow[] {
    const rows = this.db
      .prepare(
        `SELECT project,name,at FROM keeper_asks a WHERE told IS NULL AND (name NOT LIKE '#%' OR EXISTS
          (SELECT 1 FROM keeper_outcomes o WHERE o.project=a.project AND o.kind='security-alerts' AND o.cleared IS NULL))
          ORDER BY at,project,name`,
      )
      .all() as { project: string; name: string; at: string }[];
    // One question for all the pull requests of all projects: the day's message says the same words once.
    const prs = rows.filter((r) => r.name.startsWith('#')).map((r) => `${r.project}${r.name}`);
    const merge = `Dependabot has open pull requests for packages that need a newer version: ${prs.join(', ')}. Shall they be merged?`;
    return rows.map(({ project, name, at }) => ({
      project,
      kind: 'security-alerts',
      subject: name,
      what: '',
      outcome: 'owner',
      at,
      repair: null,
      why: name.startsWith('#')
        ? merge
        : `${project}: no newer version repairs the package ${name}. What should happen with it?`,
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
