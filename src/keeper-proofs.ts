/**
 * F-256-T19 (owner, 2026-12-30: "can fake / think has run?"): what a keeper leaves with each reading, so that code can
 * look again whether it was made: the rows, files and commits it read. A reading without it counts for nothing.
 * Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { KeeperStore } from './keeper.ts';
import { KEEPER_CHECK, Schedules, type ScheduleRun } from './schedules.ts';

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

const HOUR = 3_600_000;
/** A look under way for longer hangs. */
const STUCK_MS = HOUR / 4;
/** Without a look for longer, the last one says nothing about now. */
const LATE_MS = 3 * HOUR;

/** The hourly schedule of a keeper of NERV's own, which the owner can pause, and what a page may say of its looks. */
export class HourlyLook {
  private readonly schedules: Schedules;
  private readonly own: { id: `nerv:${string}`; name: string; minute: number };
  private readonly timeZone: () => string;
  constructor(db: DatabaseSync, own: HourlyLook['own'], timeZone: () => string) {
    this.schedules = new Schedules(db);
    this.own = own;
    this.timeZone = timeZone;
  }
  private pending(): ScheduleRun[] {
    return this.schedules.runs().filter((r) => r.scheduleId === this.own.id && r.state === 'pending');
  }
  /** Looks when the hour is due. A look that fails is a failed run, said in the log. */
  async when(now: Date, look: () => Promise<void>): Promise<void> {
    const { id, name, minute } = this.own;
    const job = { kind: 'check', check: KEEPER_CHECK } as const;
    this.schedules.keepOwn(id, { name, job, when: { hourly: { minute } }, timeZone: this.timeZone() }, now);
    const due = this.pending();
    if (!due.length) return;
    let state: 'done' | 'failed' = 'done';
    try {
      await look();
    } catch (e) {
      state = 'failed';
      console.error(`${name}: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200)}`);
    }
    for (const run of due) this.schedules.finishRun(run.scheduleId, run.slot, state);
  }
  /** Each look of what a store holds; `proven`: whether what it read at that time can be read again. */
  views<K extends string>(
    store: KeeperStore<K>,
    kinds: readonly K[],
    proven: (name: string, kind: K, at: string) => boolean,
    now: Date,
  ): { name: string; looks: LookView[] }[] {
    const on = this.schedules.list().find((s) => s.id === this.own.id)?.state === 'on';
    const hangs = this.pending().find((r) => now.getTime() - Date.parse(r.created) > STUCK_MS);
    return store.view(now).map(({ project: name, findings, unread }) => ({
      name,
      looks: kinds.map((kind) => {
        const at = store.lookedAt(name, kind);
        const found = findings.filter((f) => f.kind === kind);
        const not = unread.find((u) => u.kind === kind);
        const say = (state: LookState, since: string | null, why?: string): LookView => ({
          kind,
          state,
          at,
          since,
          ...(why ? { why } : {}),
          findings: found.map(({ what, clears, since }) => ({ what, clears, since })),
        });
        if (!on) return say('off', at, 'Its schedule is paused.');
        if (hangs) return say('stuck', hangs.created, 'Its look began and has not ended.');
        if (!at || now.getTime() - Date.parse(at) > LATE_MS) return say('late', at, not?.why);
        if (not) return say('unread', not.since, not.why);
        if (!proven(name, kind, at))
          return say('unproven', at, 'What it read is not there any more, so nobody can check it.');
        return found.length ? say('found', found[0]!.since) : say('ok', null);
      }),
    }));
  }
}
