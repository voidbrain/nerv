/**
 * F-191-T01: the stall ledger and its readers. Each stall the scan finds (src/stall-notices.ts) is kept in NERV's
 * SQLite with when it was first seen; once due it is said once, every stall due in one check in one inbox item (one
 * push, Telegram as fallback), and it is dropped when the scan no longer finds it, unless its source could not be read.
 * The readers: green PRs through gh, the Harness lander's lock (merge-when-green, F-141-T01: every lander, a
 * session's or NERV's, holds it), and the Land and Add to train cards waiting on the owner. Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type { DateLanguage } from './dates.ts';
import type { ForecastSettings } from './forecast.ts';
import type { LiveIndexGraphView } from './live-index.ts';
import type { CodingJobSummary } from './coding-job-output.ts';
import { gitCommandEnv } from './coding-job.ts';
import { parsePrState, PR_VIEW_FIELDS } from './pr-state.ts';
import {
  isDue,
  stallLine,
  stallMessage,
  type StallInput,
  type StallKind,
  type StallScan,
  type StallsView,
} from './stall-notices.ts';
import type { LiveIndexHealthView } from './workshop-health.ts';
import type { NightBatch } from './night-queues.ts';

export interface StallRow {
  key: string;
  kind: StallKind;
  repo: string | null;
  what: string[];
  night: boolean;
  /** When it began: the evidence's time, else when it was first seen. */
  since: string;
  /** When it was said, or null while not yet due. */
  raised: string | null;
}

export class StallLedger {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS stall_notices(key TEXT PRIMARY KEY, kind TEXT NOT NULL, repo TEXT, ' +
        'what TEXT NOT NULL, night INTEGER NOT NULL, since TEXT NOT NULL, raised TEXT)',
    );
  }

  /** Keeps the stalls found, drops those gone (unless their source was unread); a known since replaces first sight. */
  sync(scan: StallScan, now: Date): void {
    const found = new Set(scan.stalls.map((s) => s.key));
    for (const { key } of this.db.prepare('SELECT key FROM stall_notices').all() as { key: string }[])
      if (!found.has(key) && !scan.unread.some((p) => key === p || (p.endsWith(':') && key.startsWith(p))))
        this.db.prepare('DELETE FROM stall_notices WHERE key=?').run(key);
    for (const s of scan.stalls)
      this.db
        .prepare(
          'INSERT INTO stall_notices(key,kind,repo,what,night,since,raised) VALUES(?,?,?,?,?,?,NULL) ' +
            'ON CONFLICT(key) DO UPDATE SET what=excluded.what, since=COALESCE(?, since)',
        )
        .run(
          s.key,
          s.kind,
          s.repo ?? null,
          JSON.stringify(s.what),
          s.night ? 1 : 0,
          s.since ?? now.toISOString(),
          s.since ?? null,
        );
  }

  /** Every stall kept, oldest first: Your turn lists those said. */
  open(): StallRow[] {
    return (
      this.db.prepare('SELECT * FROM stall_notices ORDER BY since, key').all() as unknown as (Omit<
        StallRow,
        'what' | 'night'
      > & { what: string; night: number })[]
    ).map((r) => ({ ...r, what: JSON.parse(r.what) as string[], night: r.night === 1 }));
  }

  markRaised(keys: readonly string[], now: Date): void {
    for (const key of keys)
      this.db.prepare('UPDATE stall_notices SET raised=? WHERE key=? AND raised IS NULL').run(now.toISOString(), key);
  }
}

export interface StallCheck {
  ledger: StallLedger;
  scan: () => Promise<StallScan>;
  /** Writes one owner notice into the inbox; every channel delivers it from there. */
  notify: (message: string) => Promise<unknown>;
  /**
   * NERV's quiet hours (the watch's `quietHours`, as watch notices use them): a due stall is held, not dropped, and
   * said at the first check after they end if it still holds.
   */
  quiet?: (now: Date) => boolean;
  language: DateLanguage;
  timeZone: string;
  now?: Date;
}

/** One check: scan, keep, and say every stall now due in one notice; the keys said. A failed notice is tried again. */
export async function checkStalls(c: StallCheck): Promise<string[]> {
  const now = c.now ?? new Date();
  c.ledger.sync(await c.scan(), now);
  if (c.quiet?.(now)) return [];
  const due = c.ledger.open().filter((r) => r.raised === null && isDue(r.kind, r.since, now));
  if (!due.length) return [];
  const lines = due.map((r) =>
    stallLine(
      { key: r.key, kind: r.kind, since: r.since, what: r.what, ...(r.repo ? { repo: r.repo } : {}), night: r.night },
      c.language,
      { now, timeZone: c.timeZone },
    ),
  );
  await c.notify(stallMessage(lines, c.language));
  const keys = due.map((r) => r.key);
  c.ledger.markRaised(keys, now);
  return keys;
}

/** F-191-T16: the stalls said (held or not yet due ones are not), oldest first, each in a line, for Your turn. */
export function stallsView(
  ledger: StallLedger,
  language: DateLanguage,
  { now, timeZone }: { now: Date; timeZone: string },
): StallsView {
  return {
    stalls: ledger
      .open()
      .filter((r) => r.raised !== null)
      .map((r) => ({
        key: r.key,
        line: stallLine(
          {
            key: r.key,
            kind: r.kind,
            since: r.since,
            what: r.what,
            ...(r.repo ? { repo: r.repo } : {}),
            night: r.night,
          },
          language,
          { now, timeZone },
        ),
      })),
  };
}

const ghListAsync = async (args: string[]): Promise<string> =>
  (await promisify(execFile)('gh', args, { encoding: 'utf8', env: gitCommandEnv(), timeout: 20_000 })).stdout;

/** The repository's open green PRs that are not merge trains; throws when gh fails or answers something else. */
export async function greenPrs(
  repo: string,
  run: (args: string[]) => string | Promise<string> = ghListAsync,
): Promise<number[]> {
  const out = await run([
    'pr',
    'list',
    '--repo',
    `voidbrain/${repo}`,
    '--state',
    'open',
    '--json',
    `number,${PR_VIEW_FIELDS}`,
    '--limit',
    '100',
  ]);
  const list: unknown = JSON.parse(out);
  if (!Array.isArray(list)) throw new Error('gh answered something that is not a list of PRs');
  return list
    .filter((p: { number?: unknown; headRefName?: unknown }) => !String(p.headRefName ?? '').startsWith('train/'))
    .filter((p: { number: number }) => parsePrState(repo, p.number, p).status === 'green')
    .map((p: { number: number }) => p.number)
    .sort((a, b) => a - b);
}

/** Whether a lander holds the repository: its lock (either name) names a process that still runs. */
export function landerHeld(repo: string, dir: string, alive: (pid: number) => boolean): boolean {
  // The tool lowercases the repository in the lock's name.
  const name = repo.toLowerCase();
  return [`voidbrain@${name}.lock`, `voidbrain-${name}.lock`].some((name) => {
    try {
      const pid = (JSON.parse(readFileSync(join(dir, name), 'utf8')) as { pid?: unknown }).pid;
      return Number.isSafeInteger(pid) && (pid as number) > 0 && alive(pid as number);
    } catch {
      return false;
    }
  });
}

/** A process that runs (signal 0 checks without sending). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as { code?: string }).code === 'EPERM';
  }
}

/** "repo#pr" of each PR whose Land or Add to train card waits on the owner. */
export function landCards(db: DatabaseSync, now: Date): Set<string> {
  const rows = db.prepare('SELECT card FROM approvals WHERE decision IS NULL AND expires>?').all(now.toISOString()) as {
    card: string;
  }[];
  const out = new Set<string>();
  for (const { card } of rows) {
    let c: { tool?: unknown; args?: { repo?: unknown; pr?: unknown } };
    try {
      c = JSON.parse(card) as typeof c;
    } catch {
      continue;
    }
    if ((c.tool === 'github.land_pr' || c.tool === 'github.train_add') && typeof c.args?.repo === 'string')
      out.add(`${c.args.repo}#${String(c.args.pr)}`);
  }
  return out;
}

/** Where every lander of this user keeps its lock (the Harness tool's folder). */
export const landerLockDir = (): string =>
  join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'merge-when-green');

export interface StallSources {
  db: DatabaseSync;
  graph: () => Promise<LiveIndexGraphView>;
  jobs: () => Promise<CodingJobSummary[]>;
  health: () => Promise<LiveIndexHealthView>;
  queueAgents: () => readonly { since: string; ended: string | null }[];
  settings: () => Pick<ForecastSettings, 'runs'>;
  /** F-170-T15: the night queues and their confirmed batches. */
  nights: () => readonly NightBatch[];
  /** The repositories in the owner's coding allowlist. */
  allowlist: () => string[];
  green?: (repo: string) => Promise<number[]>;
  lockDir?: string;
  alive?: (pid: number) => boolean;
}

/** Everything one scan reads; a source that fails is unread (its notices stay), never an empty answer. */
export async function readStallInput(s: StallSources, now: Date, timeZone: string): Promise<StallInput> {
  const graph = await s.graph().catch(() => null);
  const jobs = await s.jobs().catch(() => null);
  const ready = graph?.state === 'ready' ? graph.graph : null;
  // Green PRs are read in the solution's repositories the owner lets NERV code in.
  const allowed = s.allowlist();
  const repos = ready ? ready.repos.map((r) => r.id).filter((r) => allowed.includes(r)) : [];
  const green = new Map<string, number[] | null>();
  for (const repo of repos) green.set(repo, await (s.green ?? ((r: string) => greenPrs(r)))(repo).catch(() => null));
  const dir = s.lockDir ?? landerLockDir();
  const landers = new Set(repos.filter((r) => landerHeld(r, dir, s.alive ?? processAlive)));
  try {
    // NERV's own landings waiting or running hold their repository too (src/lander.ts).
    for (const { repo } of s.db
      .prepare("SELECT DISTINCT repo FROM landings WHERE state IN ('waiting','running')")
      .all() as { repo: string }[])
      landers.add(repo);
  } catch {
    // No landings table yet: NERV has not landed anything.
  }
  const said = landCards(s.db, now);
  try {
    // A PR whose latest landing NERV reported not landed (src/lander.ts told the owner) is not said again.
    for (const { repo, pr } of s.db
      .prepare(
        "SELECT repo, pr FROM landings l WHERE state IN ('failed','not-ready') AND id=(SELECT max(id) FROM landings WHERE repo=l.repo AND pr=l.pr)",
      )
      .all() as { repo: string; pr: number }[])
      said.add(`${repo}#${pr}`);
  } catch {
    // No landings table yet.
  }
  const health = await s.health().catch(() => null);
  return {
    now,
    timeZone,
    // Without the jobs, an idle notice could be wrong: the graph counts as unread.
    nodes: ready && jobs ? ready.nodes : null,
    jobs: jobs ?? [],
    queueAgents: s.queueAgents(),
    green: ready ? green : null,
    landers,
    landCards: said,
    settings: s.settings(),
    nights: s.nights(),
    health: health?.state === 'ready' ? health.projects : null,
  };
}
