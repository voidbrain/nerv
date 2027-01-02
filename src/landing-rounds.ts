/**
 * F-192-T06: what the lander role did, as NERV keeps it. A round looks at one project's open pull requests, asks the
 * lander for those that may land and writes why each other one may not. A round, or a lander, that began and has no end
 * inside its limit is stuck: what began is written before the work and what ended after it, so nothing can say that it
 * ran without having done so. A pull request that failed is the project keeper's to repair (F-192-T05).
 * Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Found } from './keeper.ts';

/** The PRs of one train: what tools/merge-when-green.mjs takes without --train. */
export const TRAIN_SIZE = 5;

/** A round reads a few answers of GitHub, each with a limit of its own. */
export const ROUND_LIMIT_MS = 10 * 60_000;
/** A round is due every five minutes: with none for this long, the role does not run. */
const LATE_MS = 60 * 60_000;
/** How long whoever opened a pull request that failed has to repair it before the keeper does. */
const MAKER_MS = 24 * 60 * 60_000;

const TABLES = `
CREATE TABLE IF NOT EXISTS landing_rounds(repo TEXT PRIMARY KEY, started TEXT NOT NULL, ended TEXT, error TEXT, unread TEXT, prs TEXT NOT NULL DEFAULT '[]', said TEXT);
CREATE TABLE IF NOT EXISTS landing_repairs(repo TEXT NOT NULL, pr INTEGER NOT NULL, head TEXT NOT NULL, asked TEXT NOT NULL, job INTEGER NOT NULL, owner TEXT, told TEXT, why TEXT NOT NULL, PRIMARY KEY(repo, pr));
CREATE TABLE IF NOT EXISTS landing_runs(repo TEXT PRIMARY KEY, pid INTEGER, born TEXT, prs TEXT NOT NULL, started TEXT NOT NULL, due TEXT NOT NULL, ended TEXT);
CREATE TABLE IF NOT EXISTS landing_told(id INTEGER PRIMARY KEY CHECK(id = 1), at TEXT NOT NULL);`;

/** The word of one that a lander is at. */
export const LANDS_NOW = 'a lander lands it now';

/** One open pull request after a round. */
export interface LandingWord {
  pr: number;
  /** It may land: the lander has it, or takes it when its turn comes. */
  lands: boolean;
  why: string;
}
/** With when it began to be ready, or not to be. */
export type KeptWord = LandingWord & { since: string };

export interface LandingProject {
  repo: string;
  state: 'done' | 'running' | 'stuck' | 'late' | 'unread';
  /** When the last round that ended did. */
  last: string | null;
  /** When `prs` was last written; null when a round before that was kept wrote it. */
  said: string | null;
  /** When what is stuck began; null when nothing is. */
  since: string | null;
  /** Since when no round could read it; null once one did. */
  unread: string | null;
  /** What is wrong, in words; null when nothing is. */
  why: string | null;
  prs: KeptWord[];
  /** The pull requests that failed and that the project keeper has repaired. */
  back: { pr: number; why: string; since: string }[];
  /** Merged as NERV was told, but the main branch does not hold the commit. */
  unproved: number[];
  /** The newest landings, each with its commit; `proved` once the main branch was seen to hold it. */
  landed: { pr: number; commit: string; at: string; proved: boolean }[];
}

export class LandingRounds {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(TABLES);
    // `unread` came three hours after the first table. `said` (F-185-T48) is when `prs` was last written: a round that
    // never ends renews `started` and says nothing new.
    const has = db
      .prepare('PRAGMA table_info(landing_rounds)')
      .all()
      .map((c) => c.name);
    for (const column of ['unread', 'said'])
      if (!has.includes(column)) db.exec(`ALTER TABLE landing_rounds ADD COLUMN ${column} TEXT`);
  }

  begin(repo: string, now = new Date()): void {
    this.db
      .prepare(
        'INSERT INTO landing_rounds(repo,started) VALUES(?,?) ON CONFLICT(repo) DO UPDATE SET started=excluded.started, ended=NULL, error=NULL',
      )
      .run(repo, now.toISOString());
  }

  /** The end of a round: what it said of every open pull request (null: the old words stay), and what it could not read. */
  end(repo: string, result: { prs?: LandingWord[] | null; error?: string | null }, now = new Date()): void {
    const [words, error] = [result.prs ?? null, result.error?.slice(0, 300) ?? null];
    const row = this.db.prepare('SELECT prs FROM landing_rounds WHERE repo=?').get(repo) as { prs: string } | undefined;
    const before = JSON.parse(row?.prs ?? '[]') as KeptWord[];
    const since = (w: LandingWord) =>
      before.find((b) => b.pr === w.pr && b.lands === w.lands)?.since ?? now.toISOString();
    const prs = words && JSON.stringify(words.map((w): KeptWord => ({ ...w, since: since(w) })));
    this.db
      .prepare(
        'UPDATE landing_rounds SET ended=?, error=?, unread=CASE WHEN ? IS NULL THEN NULL ELSE coalesce(unread,?) END, prs=coalesce(?,prs), said=CASE WHEN ? THEN ? ELSE said END WHERE repo=?',
      )
      .run(now.toISOString(), error, error, now.toISOString(), prs, prs === null ? 0 : 1, now.toISOString(), repo);
  }

  /** At NERV's start: a round without an end was cut short by its stop. It did not end well, and it does not hang. */
  interrupted(now = new Date()): void {
    this.db
      .prepare('UPDATE landing_rounds SET ended=?, error=? WHERE ended IS NULL')
      .run(now.toISOString(), 'NERV stopped during its round; it looks again now.');
  }

  /** The projects the lander looks at: what is kept of another one goes. */
  only(repos: readonly string[]): void {
    this.db
      .prepare('DELETE FROM landing_rounds WHERE repo NOT IN (SELECT value FROM json_each(?))')
      .run(JSON.stringify(repos));
  }

  /**
   * F-192-T05: a pull request that failed or conflicts goes to the project keeper, whose repair the queues take
   * (src/keeper-repair.ts): at once when a coding job of NERV made it (`job`), else after the day its maker has for it.
   * The column `owner` holds since when it is the keeper's.
   */
  sendBack(
    repo: string,
    pr: number,
    head: string,
    why: string,
    job: boolean,
    now = new Date(),
  ): { to: 'keeper' | 'maker'; fresh: boolean } {
    const at = now.toISOString();
    const known = this.db.prepare('SELECT asked,owner FROM landing_repairs WHERE repo=? AND pr=?').get(repo, pr) as
      { asked: string; owner: string | null } | undefined;
    const over = !!known && now.getTime() - Date.parse(known.asked) >= MAKER_MS;
    const since = known?.owner ?? (job || over ? at : null);
    this.db
      .prepare(
        'INSERT INTO landing_repairs(repo,pr,head,asked,job,owner,why) VALUES(?,?,?,?,?,?,?) ON CONFLICT(repo,pr) DO UPDATE SET head=excluded.head,owner=excluded.owner,why=excluded.why',
      )
      .run(repo, pr, head, known?.asked ?? at, Number(job), since, why);
    return { to: since ? 'keeper' : 'maker', fresh: !known || (!!since && !known.owner) };
  }

  /** It is right again: green with no conflict, on another commit when the landing itself had sent this one back. */
  fixed(repo: string, pr: number, head: string): void {
    this.db
      .prepare("DELETE FROM landing_repairs WHERE repo=? AND pr=? AND (head<>? OR why NOT LIKE 'did not land%')")
      .run(repo, pr, head);
  }

  /** Those of the owner's list to tell now, each once: one notice a day, so what comes after it waits for the next. */
  owed<T extends { repo: string; pr: number }>(red: readonly T[], now = new Date()): T[] {
    const last = this.db.prepare('SELECT at FROM landing_told WHERE id=1').get() as { at: string } | undefined;
    if (last && now.getTime() - Date.parse(last.at) < MAKER_MS) return [];
    const mark = this.db.prepare('UPDATE landing_repairs SET told=? WHERE repo=? AND pr=? AND told IS NULL');
    const due = red.filter((r) => Number(mark.run(now.toISOString(), r.repo, r.pr).changes) === 1);
    if (due.length)
      this.db
        .prepare('INSERT INTO landing_told(id,at) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET at=excluded.at')
        .run(now.toISOString());
    return due;
  }

  /** Whether the owner himself asked for one of these landings, by the newest request of each. */
  askedByOwner(repo: string, prs: readonly number[]): boolean {
    return prs.some(
      (pr) =>
        (
          this.db
            .prepare('SELECT asked_by AS by FROM landings WHERE repo=? AND pr=? ORDER BY id DESC LIMIT 1')
            .get(repo, pr) as { by: string } | undefined
        )?.by === 'owner',
    );
  }

  /** A pull request that is merged or closed is nobody's any more. */
  open(repo: string, prs: readonly number[]): void {
    this.db
      .prepare('DELETE FROM landing_repairs WHERE repo=? AND pr NOT IN (SELECT value FROM json_each(?))')
      .run(repo, JSON.stringify(prs));
  }

  runBegan(
    repo: string,
    run: { pid: number | null; born: string | null; prs: number[]; limitMs: number },
    now = new Date(),
  ) {
    this.db
      .prepare(
        'INSERT INTO landing_runs(repo,pid,born,prs,started,due,ended) VALUES(?,?,?,?,?,?,NULL) ON CONFLICT(repo) DO UPDATE SET pid=excluded.pid,born=excluded.born,prs=excluded.prs,started=excluded.started,due=excluded.due,ended=NULL',
      )
      .run(
        repo,
        run.pid,
        run.born,
        JSON.stringify(run.prs),
        now.toISOString(),
        new Date(now.getTime() + run.limitMs).toISOString(),
      );
  }

  runEnded(repo: string, now = new Date()): void {
    this.db.prepare('UPDATE landing_runs SET ended=? WHERE repo=? AND ended IS NULL').run(now.toISOString(), repo);
  }

  /** The landers that began and have no end yet. */
  openRuns(): { repo: string; pid: number | null; born: string | null; prs: number[]; started: string; due: string }[] {
    const rows = this.db.prepare('SELECT repo,pid,born,prs,started,due FROM landing_runs WHERE ended IS NULL').all();
    return (
      rows as { repo: string; pid: number | null; born: string | null; prs: string; started: string; due: string }[]
    ).map((r) => ({ ...r, prs: JSON.parse(r.prs) as number[] }));
  }

  /**
   * Whether the main branch holds what each landing left, asked until it does. The pull requests whose commit could not
   * be asked about are returned and asked again next round; the others are still proved.
   */
  async prove(repo: string, holds: (sha: string) => Promise<boolean>): Promise<number[]> {
    const open = this.db
      .prepare(
        "SELECT id, pr, merged_as AS sha FROM landings WHERE repo=? AND merged_as IS NOT NULL AND proof IS NOT 'held'",
      )
      .all(repo) as { id: number; pr: number; sha: string }[];
    const unasked: number[] = [];
    for (const { id, pr, sha } of open) {
      const held = await holds(sha).catch(() => null);
      if (held === null) unasked.push(pr);
      else this.db.prepare('UPDATE landings SET proof=? WHERE id=?').run(held ? 'held' : 'missing', id);
    }
    return unasked;
  }

  /** Every project, with what its last round said and what is stuck, late or not proved. */
  view(now = new Date()): LandingProject[] {
    // The lander makes its table when it is first asked for: before that nothing was landed.
    if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='landings'").get()) return [];
    const rounds = this.db
      .prepare('SELECT repo,started,ended,error,unread,prs,said FROM landing_rounds ORDER BY repo')
      .all() as {
      repo: string;
      started: string;
      ended: string | null;
      error: string | null;
      unread: string | null;
      prs: string;
      said: string | null;
    }[];
    const past = (at: string, ms: number) => now.getTime() - Date.parse(at) > ms;
    const list = (prs: number[]) => prs.map((n) => `#${n}`).join(', ');
    const runs = this.openRuns();
    return rounds.map((r) => {
      const run = runs.find((x) => x.repo === r.repo);
      const stuckRun = run && past(run.due, 0) ? run : undefined;
      const stuck = stuckRun
        ? `The lander for ${list(stuckRun.prs)} began at ${stuckRun.started} and did not end by ${stuckRun.due}.`
        : !r.ended && past(r.started, ROUND_LIMIT_MS)
          ? `The round that began at ${r.started} did not end.`
          : null;
      const late = r.ended && past(r.ended, LATE_MS) ? `No round since ${r.ended}.` : null;
      const landings = this.db
        .prepare(
          "SELECT pr, merged_as AS commit_, proof, updated FROM landings WHERE repo=? AND state='merged' AND merged_as IS NOT NULL ORDER BY id DESC",
        )
        .all(r.repo) as { pr: number; commit_: string; proof: string | null; updated: string }[];
      return {
        repo: r.repo,
        state: stuck ? 'stuck' : late ? 'late' : r.error ? 'unread' : r.ended ? 'done' : 'running',
        last: r.ended,
        said: r.said,
        since: stuck ? (stuckRun?.started ?? r.started) : null,
        unread: r.unread,
        why: stuck ?? r.error ?? late,
        prs: JSON.parse(r.prs) as KeptWord[],
        back: this.db
          .prepare('SELECT pr, why, owner AS since FROM landing_repairs WHERE repo=? AND owner IS NOT NULL ORDER BY pr')
          .all(r.repo) as unknown as LandingProject['back'],
        unproved: landings.filter((l) => l.proof === 'missing').map((l) => l.pr),
        landed: landings
          .filter((l) => l.proof !== 'missing')
          .slice(0, 5)
          .map((l) => ({ pr: l.pr, commit: l.commit_, at: l.updated, proved: l.proof === 'held' })),
      };
    });
  }
}

/** What the project keeper finds wrong with the lander itself, in a project. What it is landing now is no finding. */
export function landingFindings(p: LandingProject | undefined, now = new Date()): Found[] {
  if (!p) return [];
  return [
    ...(p.state === 'stuck' || p.state === 'late'
      ? [{ subject: 'landing', what: `Landing does not go on. ${p.why}`, clears: 'A round of the lander ends.' }]
      : []),
    ...p.prs
      .filter((w) => w.lands && w.why !== LANDS_NOW && now.getTime() - Date.parse(w.since) > LATE_MS)
      .map((w) => ({
        subject: `ready #${w.pr}`,
        what: `Pull request #${w.pr} may land and has not for over an hour: ${w.why}.`,
        clears: 'It is merged.',
        since: w.since,
      })),
    ...p.unproved.map((pr) => ({
      subject: `proof #${pr}`,
      what: `Pull request #${pr} was said to have landed, but the main branch does not hold its commit.`,
      clears: 'The main branch holds the commit.',
    })),
  ];
}

/** `nerv landing`: each project in lines. */
export function landingText(projects: readonly LandingProject[]): string {
  if (!projects.length) return 'The lander has not looked at any project yet.';
  return projects
    .map((p) =>
      [
        `${p.repo}: ${p.state}${p.why ? ` (${p.why})` : ''}; last round ${p.last ?? 'none'}`,
        ...p.prs.map((w) => `  #${w.pr} ${w.lands ? 'may land' : 'waits'}: ${w.why}`),
        ...p.back.map((o) => `  #${o.pr} is the project keeper's to repair since ${o.since}: ${o.why}`),
        ...p.unproved.map((pr) => `  #${pr} was said to have landed, but the main branch does not hold it`),
        ...p.landed.map(
          (l) => `  #${l.pr} landed as ${l.commit.slice(0, 9)}, ${l.at}${l.proved ? '' : ' (main was not asked yet)'}`,
        ),
      ].join('\n'),
    )
    .join('\n');
}
