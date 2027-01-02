/**
 * F-256-T12: the project keeper's free look, the pure parts and its table. A look gives each duty of a project
 * (src/keeper-duties.ts) one reading: what is wrong, each with what clears it, or why it could not be read. The store
 * keeps each finding with its since until a reading no longer has it, and says a project is green only when every
 * duty was read lately and found nothing. No model. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { looksAt, type FindingKind } from './keeper-duties.ts';
import { transaction } from './sqlite-transaction.ts';
import type { LiveIndexGapsView } from './workshop-gaps.ts';
import type { ProjectHealth } from './workshop-health.ts';

export interface Found {
  /** What tells this finding from another of its kind: a review, a pull request. */
  subject: string;
  what: string;
  clears: string;
  /** When it began, when the evidence says; else the first look that saw it. */
  since?: string;
}
/**
 * `held`: subjects that somebody has in hand now. They are not gone, and nobody else is asked to look at them. `over`:
 * what it is now is not known, but what was found before is gone (B-649).
 */
export type Reading = { found: Found[]; held?: readonly string[] } | { unread: string; over?: true };
export type ProjectReadings = Partial<Record<FindingKind, Reading>>;

const HOUR = 3_600_000;
/** The live index reads every project several times an hour: older than this, it says nothing about now. */
export const INDEX_OLD_MS = 2 * HOUR;
/** An open pull request nobody moved for this long is a finding. */
export const IDLE_PR_MS = 72 * HOUR;
/** A reading is good for this long; then its duty counts as unread. */
const GOOD_FOR_MS = { hourly: 3 * HOUR, nightly: 30 * HOUR };

export const MAIN_RED = 'CI on main is red.';
const ok: Reading = { found: [] };
const one = (subject: string, what: string, clears: string): Reading => ({ found: [{ subject, what, clears }] });

/** Why the live index says nothing about this project now, or null. */
export function indexOld(p: Pick<ProjectHealth, 'readAt'>, now: Date): string | null {
  if (!p.readAt) return 'The live index does not say when it last read this project.';
  return now.getTime() - Date.parse(p.readAt) > INDEX_OLD_MS
    ? `The live index last read this project at ${p.readAt}.`
    : null;
}

/** The kinds the live index answers, and the readings of them all when it could not be asked. */
const INDEX_KINDS = [
  'main-ci',
  'checks-off',
  'late-reviews',
  'coverage',
  'steps-not-closed',
  'security-alerts',
] as const satisfies readonly FindingKind[];
export const indexUnread = (why: string): ProjectReadings =>
  Object.fromEntries(INDEX_KINDS.map((k) => [k, { unread: why }]));

/** What the live index (`project_health`) says of a project. */
export function healthReadings(p: ProjectHealth, now: Date): ProjectReadings {
  const old = indexOld(p, now);
  if (old) return indexUnread(old);
  const silent = (what: string): Reading => ({ unread: `The live index does not know ${what}.` });
  const activity = (kind: string) => p.activities?.find((a) => a.kind === kind)?.state ?? 'unknown';
  const [ci, coverage, steps, alerts] = ['ci', 'coverage', 'backlog-freshness', 'security-alerts'].map(activity);
  const checks = { auditEnforced: 'the audit check', coverageEnforced: 'the coverage check' };
  const optIns = p.harnessOptIns;
  const said = optIns && optIns.auditEnforced !== 'absent' && optIns.coverageEnforced !== 'absent';
  const off = Object.entries({ ...checks, pinnedCiActions: 'the pins of the CI actions' }).filter(
    ([key]) => optIns?.[key as keyof typeof checks] === 'off',
  );
  // A project that measures no coverage has no such activity at all.
  const measured = !p.activities || p.activities.some((a) => a.kind === 'coverage');
  return {
    'main-ci':
      ci === 'unknown'
        ? silent("main's CI")
        : ci === 'fine'
          ? ok
          : one('ci', ci === 'never run' ? 'No CI run on main has ended.' : MAIN_RED, 'A green CI run on main.'),
    'checks-off': off.length
      ? {
          found: off.map(([key, name]) => ({
            subject: key,
            what: `Off: ${name}.`,
            clears: 'It is on in .harness.json.',
          })),
        }
      : said
        ? ok
        : silent('whether the checks are on'),
    'late-reviews': !p.reviews.length
      ? silent('the reviews of the project')
      : {
          found: p.reviews
            .filter((r) => r.overdue)
            .map((r) => ({
              subject: r.kind,
              what: `The ${r.kind} review is late${r.last ? `; the last one was on ${r.last}` : '; none was done yet'}.`,
              clears: 'Its dated result is on main.',
              ...(r.due ? { since: `${r.due}T00:00:00.000Z` } : {}),
            })),
        },
    coverage: !measured
      ? one('coverage', 'Test coverage is not measured.', 'A coverage table is on main.')
      : coverage === 'unknown'
        ? silent('the coverage')
        : coverage === 'fine'
          ? ok
          : one('coverage', 'The coverage table is missing or late.', 'A new coverage table is on main.'),
    // "due" is still inside the project's own limits.
    'steps-not-closed':
      steps === 'unknown'
        ? silent('which finished steps are open')
        : steps === 'overdue'
          ? one('steps', 'Finished steps are not closed.', 'The steps whose pull requests are merged are closed.')
          : ok,
    'security-alerts':
      alerts === 'unknown'
        ? silent('the security alerts')
        : alerts === 'fine'
          ? ok
          : one('alerts', 'Security alerts are open.', 'Each is repaired, or dismissed by the owner.'),
  };
}

const DONE_GAPS = ['Met prerequisite not recorded', 'Waits on work that is done'];

/** The steps that wait for something already done, as Coordinator's gap review names them. */
export function gapReading(view: LiveIndexGapsView, project: string): Reading {
  if (view.state === 'not-set-up') return { unread: 'The gap review is not set up.' };
  if (view.state === 'failed') return { unread: `The gap review was not read: ${view.reason}` };
  const skipped = view.notServed.find((n) => n.startsWith(`${project}:`));
  if (skipped) return { unread: `The gap review did not read it: ${skipped}` };
  return {
    found: view.gaps
      .filter((g) => DONE_GAPS.includes(g.kind) && g.where.startsWith(`${project}:`))
      .map((g) => ({ subject: g.where, what: `${g.kind}: ${g.evidence}.`, clears: g.proposal })),
  };
}

/** The open pull requests as GitHub lists them, those that moved longest ago first. */
export function idlePrReading(list: unknown, now: Date): Reading {
  if (!Array.isArray(list)) return { unread: 'GitHub answered something that is not a list of pull requests.' };
  const found: Found[] = [];
  for (const pr of list as { number?: unknown; updated_at?: unknown }[]) {
    const moved = Date.parse(String(pr?.updated_at));
    if (!Number.isSafeInteger(pr?.number) || Number.isNaN(moved))
      return { unread: 'GitHub sent a pull request without a number or a time.' };
    if (now.getTime() - moved < IDLE_PR_MS) continue;
    found.push({
      subject: `#${pr.number as number}`,
      what: `Pull request #${pr.number as number} has not moved for three days.`,
      clears: 'It is merged, closed or worked on.',
      since: new Date(moved).toISOString(),
    });
  }
  return { found };
}

/** What `npm run job:friction -- --check` said: 0 is nothing, 1 with its lines is what is over a limit. */
export function frictionReading(ran: { code: number | null; stdout: string; stderr: string }): Reading {
  const lines = ran.stdout.split('\n').filter((l) => l.startsWith('- '));
  if (ran.code === 0) return ok;
  if (ran.code !== 1 || !lines.length)
    return { unread: ran.stderr.trim().split('\n')[0]!.slice(0, 200) || 'The count of the coding jobs did not end.' };
  return {
    found: lines.map((l) => ({
      // Its numbers move every night: it is still the same finding.
      subject: l.slice(2).replace(/\d+/g, '#'),
      what: l.slice(2),
      clears: 'The next nightly count is inside the limit.',
    })),
  };
}

export interface KeeperFinding<K extends string = FindingKind> {
  project: string;
  kind: K;
  subject: string;
  what: string;
  clears: string;
  since: string;
}
export interface KeeperProject<K extends string = FindingKind> {
  project: string;
  /** Green only when every duty was read lately and found nothing. */
  state: 'green' | 'found' | 'unread';
  findings: KeeperFinding<K>[];
  unread: { kind: K; why: string; since: string | null }[];
}
interface StoredReading {
  project: string;
  kind: string;
  /** Why it could not be read; null when it was. */
  unread: string | null;
  /** Since when it has been read, or not. */
  since: string;
  at: string;
}

/** A finding as it stands: `held` while somebody has it in hand. */
export interface StandingFinding<K extends string = FindingKind> extends KeeperFinding<K> {
  held: boolean;
}

/**
 * F-256-T19: whose readings a store holds. The projects and what is no project (`base:NERV-01`) share the two tables, and
 * neither sees or clears the other's rows.
 */
export interface KeeperScope<K extends string> {
  /** The start of the names it holds; null: those that are projects, which have no colon. */
  prefix: string | null;
  looksAt(name: string): readonly { id: K; look: keyof typeof GOOD_FOR_MS }[];
}
const PROJECTS: KeeperScope<FindingKind> = { prefix: null, looksAt };

export class KeeperStore<K extends string = FindingKind> {
  private readonly db: DatabaseSync;
  private readonly scope: KeeperScope<K>;
  /** The SQL that leaves this store's own rows. */
  private readonly own: string;
  constructor(db: DatabaseSync, scope: KeeperScope<K> = PROJECTS as unknown as KeeperScope<K>) {
    this.db = db;
    this.scope = scope;
    if (scope.prefix !== null && !/^[a-z]+:$/.test(scope.prefix)) throw new Error('Invalid keeper scope.');
    this.own = scope.prefix === null ? "project NOT LIKE '%:%'" : `project LIKE '${scope.prefix}%'`;
    // B-444-T12: the look at the columns and the ALTER are one write, or two processes both add the column.
    transaction(db, () => {
      db.exec(`CREATE TABLE IF NOT EXISTS keeper_readings(project TEXT NOT NULL,kind TEXT NOT NULL,unread TEXT,since TEXT NOT NULL,at TEXT NOT NULL,main TEXT,PRIMARY KEY(project,kind));
   CREATE TABLE IF NOT EXISTS keeper_findings(project TEXT NOT NULL,kind TEXT NOT NULL,subject TEXT NOT NULL,what TEXT NOT NULL,clears TEXT NOT NULL,since TEXT NOT NULL,PRIMARY KEY(project,kind,subject));`);
      const columns = db.prepare('PRAGMA table_info(keeper_readings)').all() as { name: string }[];
      if (!columns.some((c) => c.name === 'main')) db.exec('ALTER TABLE keeper_readings ADD COLUMN main TEXT');
      if (!columns.some((c) => c.name === 'over'))
        db.exec('ALTER TABLE keeper_readings ADD COLUMN over INTEGER NOT NULL DEFAULT 0');
      if (!db.prepare("SELECT 1 FROM pragma_table_info('keeper_findings') WHERE name='held'").get())
        db.exec('ALTER TABLE keeper_findings ADD COLUMN held INTEGER NOT NULL DEFAULT 0');
    });
  }

  /**
   * Keeps what a look read, with the commit of main it read: what shows that it looked (F-256-T15). `fresh` are the findings not known before, `cleared` those that are gone: each told once.
   */
  keep(
    project: string,
    readings: Partial<Record<K, Reading>>,
    now: Date,
    main: string | null = null,
  ): { fresh: KeeperFinding<K>[]; cleared: KeeperFinding<K>[] } {
    return transaction(this.db, () => {
      const fresh: KeeperFinding<K>[] = [];
      const cleared: KeeperFinding<K>[] = [];
      const at = now.toISOString();
      const known = this.standing().filter((f) => f.project === project);
      for (const [key, reading] of Object.entries(readings) as [K, Reading][]) {
        const kind = key;
        const unread = 'unread' in reading ? reading.unread : null;
        this.db
          .prepare(
            'INSERT INTO keeper_readings(project,kind,unread,since,at,main,over) VALUES(?,?,?,?,?,?,?) ON CONFLICT(project,kind) DO UPDATE SET ' +
              'since=CASE WHEN (unread IS NULL)=(excluded.unread IS NULL) THEN since ELSE excluded.since END,' +
              'unread=excluded.unread,at=excluded.at,main=excluded.main,over=excluded.over',
          )
          .run(project, kind, unread, at, at, main, Number('unread' in reading && !!reading.over));
        // What cannot be read now may still be wrong: its findings stay.
        if ('unread' in reading && !reading.over) continue;
        const { found, held } = 'unread' in reading ? { found: [], held: [] } : reading;
        const before = known.filter((f) => f.kind === kind);
        for (const f of before)
          if (found.some((x) => x.subject === f.subject)) continue;
          else if (held?.includes(f.subject))
            this.db
              .prepare('UPDATE keeper_findings SET held=1 WHERE project=? AND kind=? AND subject=?')
              .run(project, kind, f.subject);
          else {
            this.db
              .prepare('DELETE FROM keeper_findings WHERE project=? AND kind=? AND subject=?')
              .run(project, kind, f.subject);
            cleared.push(f);
          }
        for (const { subject, what, clears, since } of found) {
          const old = before.find((f) => f.subject === subject);
          const finding = { project, kind, subject, what, clears, since: since ?? old?.since ?? at };
          this.db
            .prepare(
              'INSERT INTO keeper_findings(project,kind,subject,what,clears,since) VALUES(?,?,?,?,?,?) ON CONFLICT(project,kind,subject) DO UPDATE SET ' +
                'what=excluded.what,clears=excluded.clears,since=excluded.since,held=0',
            )
            .run(project, kind, subject, what, clears, finding.since);
          if (!old) fresh.push(finding);
        }
      }
      return { fresh, cleared };
    });
  }

  /** The projects of the solution: what is kept of another one goes. */
  only(projects: readonly string[]): void {
    transaction(this.db, () => {
      for (const table of ['keeper_readings', 'keeper_findings'])
        this.db
          .prepare(`DELETE FROM ${table} WHERE ${this.own} AND project NOT IN (SELECT value FROM json_each(?))`)
          .run(JSON.stringify(projects));
    });
  }

  /** The projects looked at before. */
  projects(): string[] {
    return (
      this.db.prepare(`SELECT DISTINCT project FROM keeper_readings WHERE ${this.own} ORDER BY project`).all() as {
        project: string;
      }[]
    ).map((r) => r.project);
  }

  /** When a duty of a project was last looked at. */
  lookedAt(project: string, kind: K): string | null {
    const row = this.db.prepare('SELECT at FROM keeper_readings WHERE project=? AND kind=?').get(project, kind) as
      { at: string } | undefined;
    return row?.at ?? null;
  }

  /** When a look last read a duty, or saw what it had found gone; null while the last look could not, or nobody looked. */
  readAt(project: string, kind: K): string | null {
    const row = this.db
      .prepare('SELECT at FROM keeper_readings WHERE project=? AND kind=? AND (unread IS NULL OR over=1)')
      .get(project, kind) as { at: string } | undefined;
    return row?.at ?? null;
  }

  /** Every finding, those that somebody has in hand too. */
  standing(): StandingFinding<K>[] {
    const rows = this.db
      .prepare(
        `SELECT project,kind,subject,what,clears,since,held FROM keeper_findings WHERE ${this.own} ORDER BY since,project,kind,subject`,
      )
      .all() as unknown as (KeeperFinding<K> & { held: number })[];
    return rows.map((f) => ({ ...f, held: f.held === 1 }));
  }

  /** Every project with what is wrong and what is not known. */
  view(now: Date): KeeperProject<K>[] {
    const readings = this.db.prepare('SELECT * FROM keeper_readings').all() as unknown as StoredReading[];
    const findings = this.standing().flatMap(({ held, ...f }) => (held ? [] : [f]));
    return this.projects().map((project) => {
      const unread: KeeperProject<K>['unread'] = [];
      for (const duty of this.scope.looksAt(project)) {
        const r = readings.find((x) => x.project === project && x.kind === duty.id);
        if (!r) unread.push({ kind: duty.id, why: 'Nobody looked yet.', since: null });
        else if (r.unread !== null) unread.push({ kind: duty.id, why: r.unread, since: r.since });
        else if (now.getTime() - Date.parse(r.at) > GOOD_FOR_MS[duty.look])
          unread.push({ kind: duty.id, why: `Nobody looked since ${r.at}.`, since: r.at });
      }
      const own = findings.filter((f) => f.project === project);
      return { project, state: own.length ? 'found' : unread.length ? 'unread' : 'green', findings: own, unread };
    });
  }
}
