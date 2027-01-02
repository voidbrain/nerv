/**
 * F-191-T01: the stall ledger and its readers. Each stall the scan finds (src/stall-notices.ts) is kept in NERV's
 * SQLite with when it was first seen; once due it is said once, every stall due in one check in one inbox item (one
 * push, Telegram as fallback), and it is dropped when the scan no longer finds it, unless its source could not be read.
 * The readers: green PRs through gh, the Harness lander's lock (merge-when-green, F-141-T01: every lander, a
 * session's or NERV's, holds it), and the Land and Add to train cards waiting on the owner. Plain TypeScript.
 */
import type { RoleTimes } from './role-times.ts';
import type { NoticeLevel } from './notice-levels.ts';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import type { DateLanguage } from './dates.ts';
import type { ForecastSettings } from './forecast.ts';
import type { LiveIndexGraphView } from './live-index.ts';
import { wentOn, type CodingJobSummary } from './coding-job-output.ts';
import { gitCommandEnv } from './coding-job.ts';
import { githubLimit, refusedForLimit } from './github-limit.ts';
import { parsePrState, PR_VIEW_FIELDS } from './pr-state.ts';
import {
  isDue,
  movedLine,
  movedMessage,
  MOVES_AGAIN,
  stallLines,
  stallMessage,
  STALL_NOTICES_SCHEMA,
  type StallInput,
  type StallKind,
  type StallScan,
  type StallsView,
} from './stall-notices.ts';
import { whyFailed } from './why-failed.ts';
import type { LiveIndexHealthView } from './workshop-health.ts';
import type { QueueHealth } from './queue-idle.ts';
import { countGh } from './github-spend.ts';

export interface StallRow {
  key: string;
  kind: StallKind;
  repo: string | null;
  what: string[];
  night: boolean;
  /** When it began: the evidence's time, else when it was first seen. */
  since: string;
  /** When it was last said, or null while not yet due. */
  raised: string | null;
  /** B-441-T02: an idle queue's causes now, and those already said in this spell. */
  causes: string[];
  said: string[];
}

/**
 * B-454-T02 (owner 2026-12-18, 'aoba is spamming'): in the day, the first due stall waits this long for others to fall
 * due, and all go out in one message; a said stall that clears and comes back inside it is not said again. An idle,
 * queue or update stall (MOVES_AGAIN: "stuck when supposed to work is inacceptable", B-441-T02) is said at once and
 * takes the held ones with it.
 */
export const STALL_BATCH_MINUTES = 30;
const BATCH_MS = STALL_BATCH_MINUTES * 60_000;

/**
 * B-441-T02: an idle queue's causes now and those said follow its two words in `what`: the table is replicated between
 * bases on different versions, so it gets no new column.
 */
const whatJson = (what: readonly string[], causes: readonly string[] = [], said: readonly string[] = []): string =>
  JSON.stringify(causes.length ? [...what, causes.join(' '), said.join(' ')] : what);

/**
 * B-441-T02: a stall is said when it was not yet, or when an idle queue has a cause not said in its spell and its last
 * notice is a batch window old, so a cause that flips quickly is not a notice each time.
 */
const unsaid = (r: StallRow, now: Date) =>
  r.raised === null || (now.getTime() - Date.parse(r.raised) >= BATCH_MS && r.causes.some((c) => !r.said.includes(c)));

export class StallLedger {
  private readonly db: DatabaseSync;
  /** B-454-T02: when the first held due stall was seen; in memory, as the window is short. */
  heldSince: number | null = null;
  /** B-454-T02: a check ran in quiet hours since stalls were last said; the first day check after them says at once. */
  quietSeen = false;
  /** B-454-T02: said stalls that cleared, with when they were said, kept for the window. */
  private readonly saidGone = new Map<string, { raised: number; said: string[] }>();
  /** B-441-T19: the last stall notice that a moving-again notice answered, by stall; in memory. */
  private readonly answered = new Map<string, string | null>();
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(STALL_NOTICES_SCHEMA);
  }

  /**
   * Keeps the stalls found, drops those gone (unless their source was unread); a known since replaces first sight.
   * B-441-T02: the dropped stalls that had been said, for the moving-again notice.
   */
  sync(scan: StallScan, now: Date): StallRow[] {
    const found = new Set(scan.stalls.map((s) => s.key));
    const before = this.open();
    const gone = before.filter(
      ({ key }) => !found.has(key) && !scan.unread.some((p) => key === p || (p.endsWith(':') && key.startsWith(p))),
    );
    for (const { key, raised, said } of gone) {
      this.db.prepare('DELETE FROM stall_notices WHERE key=?').run(key);
      if (raised !== null) this.saidGone.set(key, { raised: Date.parse(raised), said });
    }
    for (const s of scan.stalls) {
      const old = before.find((r) => r.key === s.key);
      this.db
        .prepare(
          'INSERT INTO stall_notices(key,kind,repo,what,night,since,raised) VALUES(?,?,?,?,?,?,NULL) ' +
            'ON CONFLICT(key) DO UPDATE SET what=excluded.what, since=COALESCE(?, since)',
        )
        .run(
          s.key,
          s.kind,
          s.repo ?? null,
          // A row said before its causes were kept: the ones it has now count as said.
          whatJson(s.what, s.causes, old?.said.length ? old.said : old?.raised ? s.causes : []),
          s.night ? 1 : 0,
          s.since ?? now.toISOString(),
          s.since ?? null,
        );
    }
    for (const [key, { raised, said }] of this.saidGone) {
      if (now.getTime() - raised >= BATCH_MS) this.saidGone.delete(key);
      else if (found.has(key)) {
        // Back inside the window: kept as said, not said again unless its cause is new.
        this.raise(
          this.open().find((r) => r.key === key)!,
          new Date(raised),
          said,
        );
        this.saidGone.delete(key);
      }
    }
    return gone.filter((r) => r.raised !== null);
  }

  /** B-441-T19: whether this said stall's end is still to be told; one stall notice gets one moving-again notice. */
  tellsMoving({ key, raised }: StallRow): boolean {
    if (this.answered.get(key) === raised) return false;
    this.answered.set(key, raised);
    return true;
  }

  /** F-185-T51: the queue a job runs for, if any; a run that went on after a usage limit is its first job's. */
  queueOf({ jobId, worktreeJob }: Job): number | undefined {
    return (
      this.db.prepare('SELECT queue FROM queue_jobs WHERE job_id = ?').get(wentOn(jobId) ? worktreeJob : jobId) as
        { queue: number } | undefined
    )?.queue;
  }

  /** F-185-T66: whether an agent was started by hand on the queue after `since`. */
  startedByHand(queue: number, since: string): boolean {
    try {
      return !!this.db.prepare('SELECT 1 FROM queue_agents WHERE queue = ? AND since > ? LIMIT 1').get(queue, since);
    } catch {
      return false; // no queues kept in this database
    }
  }

  /** Every stall kept, oldest first: Your turn lists those said. */
  open(): StallRow[] {
    return (
      this.db.prepare('SELECT * FROM stall_notices ORDER BY since, key').all() as unknown as (Omit<
        StallRow,
        'what' | 'night' | 'causes' | 'said'
      > & { what: string; night: number })[]
    ).map((r) => {
      const what = JSON.parse(r.what) as string[];
      const [causes, said] = r.key.startsWith('idle:queue:') ? what.splice(2) : [];
      const words = (s?: string) => (s ? s.split(' ') : []);
      return { ...r, what, night: r.night === 1, causes: words(causes), said: words(said) };
    });
  }

  markRaised(keys: readonly string[], now: Date): void {
    for (const r of this.open()) if (keys.includes(r.key)) this.raise(r, now, [...new Set([...r.said, ...r.causes])]);
  }

  private raise(r: StallRow, at: Date, said: string[]): void {
    this.db
      .prepare('UPDATE stall_notices SET raised=?, what=? WHERE key=?')
      .run(at.toISOString(), whatJson(r.what, r.causes, said), r.key);
  }
}

type Job = Pick<CodingJobSummary, 'jobId' | 'worktreeJob' | 'title' | 'started' | 'state'>;

export interface StallCheck {
  ledger: StallLedger;
  scan: () => Promise<StallScan>;
  /** Writes one owner notice into the inbox; every channel delivers it from there. */
  notify: (message: string, level: NoticeLevel) => Promise<unknown>;
  /** B-454-T03: writes one notice into the inbox only: never pushed, never sent to Telegram. */
  record?: (message: string) => Promise<unknown>;
  /**
   * NERV's quiet hours (the watch's `quietHours`, as watch notices use them): a due stall is held, not dropped, and
   * said at the first check after they end if it still holds.
   */
  quiet?: (now: Date) => boolean;
  /**
   * B-441-T02: a night queue with a confirmed batch runs now (the owner let it work tonight): quiet hours do not hold its
   * idle or queue stall, nor the moving-again notice.
   */
  nightCovers?: (now: Date) => boolean;
  /** B-441-T02: a queue's stuck card (B-435-T04) names why nothing runs: no idle stall beside it. */
  stuckCard?: () => boolean;
  /** F-185-T51: the jobs, to tell an idle stall moving again only when one started, and to name it. */
  jobs?: () => Job[] | Promise<Job[]>;
  /**
   * B-454-T03: the repositories a queue works on; other repositories' overdue procedures go to Your turn and the inbox
   * (`record`), never pushed. An empty set (no queue has open steps) filters nothing, as when it is not given.
   */
  queueRepos?: () => ReadonlySet<string>;
  language: DateLanguage;
  timeZone: string;
  now?: Date;
}

const asStall = ({ key, kind, since, what, repo, night }: StallRow) => ({
  key,
  kind,
  since,
  what,
  night,
  ...(repo ? { repo } : {}),
});

/**
 * One check: scan, keep, and say every stall now due in one notice; the keys said. A failed notice is tried again.
 * B-441-T02: a said idle or queue stall that clears is told once in its own notice (not while held by quiet hours).
 */
export async function checkStalls(c: StallCheck): Promise<string[]> {
  const now = c.now ?? new Date();
  const scan = await c.scan();
  const stuck = c.stuckCard?.() ?? false;
  const gone = c.ledger.sync(stuck ? { ...scan, stalls: scan.stalls.filter((s) => s.kind !== 'idle') } : scan, now);
  const quiet = c.quiet?.(now) ?? false;
  const covered = quiet && (c.nightCovers?.(now) ?? false);
  const speaks = (kind: StallKind) => !quiet || (covered && MOVES_AGAIN.has(kind));
  if (quiet) c.ledger.quietSeen = true;
  // A stall cleared by the stuck card is not moving: the card says why.
  // F-185-T51: an idle stall is told moving again only when a job started after it began, a queue's only when one of its
  // own did, and the line names that job; a wait that is only no longer seen says nothing. Without a job source the
  // stall is told as before, unnamed.
  const jobs = c.jobs && gone.some((r) => r.kind === 'idle') ? await c.jobs() : [];
  const started = (r: StallRow): { title?: Job['title'] } | null | undefined => {
    if (r.kind !== 'idle' || !c.jobs) return undefined;
    const queue = r.key.startsWith('idle:queue:') ? Number(r.key.slice('idle:queue:'.length)) : null;
    const after = jobs.filter((j) => j.state !== 'not_started' && Date.parse(j.started) > Date.parse(r.since));
    const own = after.find((j) => queue === null || c.ledger.queueOf(j) === queue);
    // F-185-T66: a start by hand (nerv queue N start) ends a queue's wait as a start by itself does, unnamed.
    return own ?? (queue !== null && c.ledger.startedByHand(queue, r.since) ? {} : null);
  };
  const moved = gone
    .filter(
      (r) =>
        MOVES_AGAIN.has(r.kind) &&
        speaks(r.kind) &&
        !(stuck && r.kind === 'idle') &&
        started(r) !== null &&
        c.ledger.tellsMoving(r),
    )
    .map((r) => ({ r, title: started(r)?.title }));
  if (moved.length)
    await c
      .notify(
        movedMessage(
          moved.map(({ r, title }) => movedLine(r, c.language, { now, timeZone: c.timeZone }, title && `“${title}”`)),
          c.language,
        ),
        'info',
      )
      .catch(() => console.error('Stall moving-again notice failed.'));
  const due = c.ledger.open().filter((r) => unsaid(r, now) && speaks(r.kind) && isDue(r.kind, r.since, now));
  // B-454-T03: an overdue procedure of a repository no queue works on goes to Your turn and the inbox, never pushed.
  const works = c.queueRepos?.();
  const pushed = due.filter((r) => r.kind !== 'overdue' || !works?.size || (r.repo !== null && works.has(r.repo)));
  const kept = due.filter((r) => !pushed.includes(r));
  const say = (rows: typeof due) =>
    stallMessage(
      stallLines(rows.map(asStall), c.language, { now, timeZone: c.timeZone }).map((l) => l.line),
      c.language,
      rows.every((r) => r.kind === 'overdue'),
    );
  if (kept.length) {
    await c.record?.(say(kept));
    c.ledger.markRaised(
      kept.map((r) => r.key),
      now,
    );
  }
  if (!pushed.length) {
    c.ledger.heldSince = null;
    if (!quiet) c.ledger.quietSeen = false;
    return [];
  }
  // B-454-T02: only in the day; in quiet hours the night cover lets through MOVES_AGAIN stalls only, said at once. The
  // first check after quiet hours says what they held at once. Inbox-only notices (B-454-T03) are not held: they push
  // nothing.
  if (!(c.ledger.quietSeen && !quiet) && !pushed.some((r) => MOVES_AGAIN.has(r.kind))) {
    c.ledger.heldSince ??= now.getTime();
    if (now.getTime() - c.ledger.heldSince < BATCH_MS) return [];
  }
  // F-249-T02: work standing still is important, waiting PRs and overdue procedures are info: one message per level, each
  // kept as said once it is written, so a failure of the second never repeats the first.
  const keys: string[] = [];
  for (const level of ['important', 'info'] as const) {
    const rows = pushed.filter((r) => MOVES_AGAIN.has(r.kind) === (level === 'important'));
    if (!rows.length) continue;
    await c.notify(say(rows), level);
    c.ledger.markRaised(
      rows.map((r) => r.key),
      now,
    );
    keys.push(...rows.map((r) => r.key));
  }
  c.ledger.heldSince = null;
  if (!quiet) c.ledger.quietSeen = false;
  return keys;
}

/** F-191-T16: the stalls said (held or not yet due ones are not), oldest first, each in a line, for Your turn. */
export function stallsView(
  ledger: StallLedger,
  language: DateLanguage,
  { now, timeZone }: { now: Date; timeZone: string },
): StallsView {
  return {
    stalls: stallLines(
      ledger
        .open()
        .filter((r) => r.raised !== null)
        .map(asStall),
      language,
      { now, timeZone },
    ),
  };
}

const ghListAsync = async (args: string[]): Promise<string> => {
  countGh('stall watch', args);
  return (await promisify(execFile)('gh', args, { encoding: 'utf8', env: gitCommandEnv(), timeout: 20_000 })).stdout;
};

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
  /** F-256-T15: the last run of each role. */
  roles?: () => Promise<RoleTimes>;
  db: DatabaseSync;
  graph: () => Promise<LiveIndexGraphView>;
  jobs: () => Promise<CodingJobSummary[]>;
  health: () => Promise<LiveIndexHealthView>;
  queueAgents: () => readonly { since: string; ended: string | null }[];
  /** B-441-T01: each queue's health from the supervisor's last pass. */
  queueHealth?: () => readonly QueueHealth[];
  /** B-441-T10: the last self-update's status (src/updater-status.ts). */
  updater?: () => StallInput['updater'];
  settings: () => Pick<ForecastSettings, 'nights' | 'runs'>;
  /** The repositories in the owner's coding allowlist. */
  allowlist: () => string[];
  green?: (repo: string) => Promise<number[]>;
  /** B-653: whether GitHub's hourly limit has room for this look (`githubLimit` when `green` is not given). */
  spare?: () => Promise<boolean>;
  lockDir?: string;
  alive?: (pid: number) => boolean;
  /** F-256-T55: a reading that fails is said here, by its name (the error output when none is given). */
  log?: (line: string) => void;
}

/** Everything one scan reads; a source that fails is unread (its notices stay), never an empty answer. */
export async function readStallInput(s: StallSources, now: Date, timeZone: string): Promise<StallInput> {
  // F-256-T55: an unread source is named, so a silent gap is never a mystery.
  const unread = (what: string) => (e: unknown) => {
    (s.log ?? console.error)(`Stall watch: could not read ${what}: ${whyFailed(e)}`);
    return null;
  };
  const graph = await s.graph().catch(unread('the graph'));
  const jobs = await s.jobs().catch(unread('the jobs'));
  const ready = graph?.state === 'ready' ? graph.graph : null;
  // Green PRs are read in the solution's repositories the owner lets NERV code in.
  const allowed = s.allowlist();
  const repos = ready ? ready.repos.map((r) => r.id).filter((r) => allowed.includes(r)) : [];
  const green = new Map<string, number[] | null>();
  const readGreen = s.green ?? greenPrs;
  // B-653: a background look; while the limit is short, or once it is refused, the rest stays unread.
  let room = await (s.spare ?? (s.green ? async () => true : () => githubLimit.spare()))();
  if (!room && repos.length) unread('the green pull requests')("GitHub's hourly limit is nearly used up");
  for (const repo of repos)
    green.set(
      repo,
      room
        ? await readGreen(repo).catch((e) => {
            if (refusedForLimit(e)) {
              githubLimit.refuse();
              room = false;
            }
            return unread(`the green pull requests of ${repo}`)(e);
          })
        : null,
    );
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
  const health = await s.health().catch(unread('the health of the projects'));
  const roles = (await s.roles?.().catch(unread('the last runs of the roles'))) ?? (s.roles ? null : undefined);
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
    health: health?.state === 'ready' ? health.projects : null,
    queues: s.queueHealth?.() ?? [],
    updater: s.updater?.() ?? null,
    ...(roles === undefined ? {} : { roles }),
  };
}
