import type { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { codingJobArgs } from './coding-job-start.ts';
import { besideJobsGitEnv, freshDefaultRef, NO_CODING_ON_WINDOWS } from './coding-job.ts';
import { isLocalModel } from './coding-agents.ts';
import { recordOf } from './job-rules.ts';
import { laneFloor, SDK_MODELS } from './claude-sdk-runner.ts';

/**
 * F-223-T03: a lane (docs/decisions/lane-approval.md). One owner approval covers a frozen, ordered list of claude-sdk
 * coding-job starts over one or several repositories, up to `codingJobsPerRepo` in each at a time, on one model, inside
 * a dollar cap and an expiry. F-223-T07: a lane may instead run opencode jobs on one local model, with no dollar meter, capped by
 * a job count and its expiry. Only the lane starter's own `coding.start_job` proposals are covered; each is still its own ledger
 * action, granted with "covered by lane <id>". Anything that does not match gives the owner's usual per-job card.
 */

export type LaneState = 'pending' | 'active' | 'stopped' | 'done' | 'rejected';
export type RefState = 'pending' | 'started' | 'succeeded' | 'failed' | 'carded';

export interface LaneRef {
  repo: string;
  step: string;
  /** Git blob hashes of the step's task file and record at proposal (null: the file did not exist). */
  blobs: Record<string, string | null>;
  state: RefState;
  /** The commit the job's worktree starts at (checked against `blobs`). */
  startRef?: string;
  /** When the gate covered it. */
  claimed?: string;
  jobId?: string;
  note?: string;
}

/** F-223-T07: `claude-sdk` is capped in dollars; `opencode` (a local model, no dollar meter) by a job count. */
export type LaneRunner = 'claude-sdk' | 'opencode';

export interface Lane {
  id: string;
  refs: LaneRef[];
  runner: LaneRunner;
  model: string;
  /** The dollar cap of a claude-sdk lane; 0 for a local lane. */
  capUsd: number;
  /** F-223-T07: the most jobs a local lane starts; null for a claude-sdk lane. */
  maxJobs: number | null;
  /** The latest end the proposal asked for. */
  until: string;
  /** Set at approval: `until`, at most 24 h after the approval. */
  expires: string | null;
  state: LaneState;
  stopReason: string | null;
  /** Failed jobs in a row (two stop the lane). */
  failures: number;
  created: string;
  /** Its one approval card was asked for. */
  card: boolean;
  decided: string | null;
}

/** Most steps in one lane. */
export const LANE_MAX_REFS = 30;
/** Longest a lane lives after the owner approves it. */
export const LANE_MAX_MS = 24 * 3_600_000;
/** A covered start that has no job after this long was lost (the service stopped between the grant and the start). */
const CLAIM_MS = 10 * 60_000;
/** Failed jobs in a row that stop a lane (owner 2026-12-14, answer 3). */
export const LANE_MAX_FAILURES = 2;

const STEP = /^[A-Z]-\d{3}-T\d{2}$/;
const REPO = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** The step's task file and its record's two files: what the owner approved, by blob hash. */
export function stepPaths(step: string): string[] {
  const parent = step.slice(0, 5);
  return [`docs/work/tasks/${step}.json`, `docs/work/records/${parent}.json`, `docs/work/records/${parent}.md`];
}

/** The service's process waits on these git calls: a stalled fetch must not hold it. */
const GIT_TIMEOUT_MS = 30_000;

/**
 * Fetches `origin/<default>` once and reads the step files' blob hashes at that one commit. B-436-T02: asynchronous
 * child processes, so a lane start's fetch never holds the nervous event loop.
 */
export async function stepSnapshot(
  repoPath: string,
  defaultBranch: string,
  steps: readonly string[],
  dataDir?: string,
): Promise<{ commit: string; blobs: Record<string, Record<string, string | null>> }> {
  const ref = await freshDefaultRef(repoPath, defaultBranch, GIT_TIMEOUT_MS, dataDir);
  const git = async (...a: string[]) =>
    (
      await promisify(execFile)('git', ['-C', repoPath, ...a], {
        encoding: 'utf8',
        env: besideJobsGitEnv(repoPath),
        timeout: GIT_TIMEOUT_MS,
      })
    ).stdout.trim();
  const commit = await git('rev-parse', '--verify', `${ref}^{commit}`);
  const blobs: Record<string, Record<string, string | null>> = {};
  for (const step of steps) {
    const paths = stepPaths(step);
    const found = new Map<string, string>();
    for (const line of (await git('ls-tree', commit, '--', ...paths)).split('\n').filter(Boolean)) {
      const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
      if (m) found.set(m[2]!, m[1]!);
    }
    blobs[step] = Object.fromEntries(paths.map((p) => [p, found.get(p) ?? null]));
  }
  return { commit, blobs };
}

interface Row {
  id: string;
  refs: string;
  runner: LaneRunner;
  model: string;
  cap_usd: number;
  max_jobs: number | null;
  until: string;
  expires: string | null;
  state: LaneState;
  stop_reason: string | null;
  failures: number;
  created: string;
  card: number;
  decided: string | null;
}

const toLane = (r: Row): Lane => ({
  id: r.id,
  refs: JSON.parse(r.refs) as LaneRef[],
  runner: r.runner,
  model: r.model,
  capUsd: r.cap_usd,
  maxJobs: r.max_jobs,
  until: r.until,
  expires: r.expires,
  state: r.state,
  stopReason: r.stop_reason,
  failures: r.failures,
  created: r.created,
  card: r.card === 1,
  decided: r.decided,
});

/** What the gate asks of a lane for one proposal. */
export interface LaneCoverInput {
  laneId: string;
  tool: string;
  args: Record<string, unknown>;
  trust: 'trusted' | 'tainted';
  /** The ballot left only Pattern Blue's own "the owner decides": no veto, Casper approved. */
  plainBlue: boolean;
  /** The commit the store resolved and the step files' blob hashes at it. */
  snapshot?: { commit: string; blobs: Record<string, string | null> };
  /** The lane's spend so far (settled plus held reservations), all days. */
  laneUsedUsd: number;
  /** F-239-T02: how many jobs may run in one repository at once (absent: 1). */
  perRepo?: number;
  /** The day cap left and the per-job cap. */
  dayLeftUsd: number;
  jobUsd: number;
}

export type LaneCover = { covered: true; reason: string } | { covered: false; reason: string };

/** The next start the lane starter proposes for one repository of an active lane. */
export interface LaneStart {
  laneId: string;
  repoId: string;
  stepId: string;
  runner: LaneRunner;
  model: string;
}

/** Jobs a lane has started (its refs past pending, except a step that came back as a card). */
const startedCount = (lane: Lane) => lane.refs.filter((r) => r.state !== 'pending' && r.state !== 'carded').length;

export class Lanes {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS lanes(id TEXT PRIMARY KEY, refs TEXT NOT NULL, runner TEXT NOT NULL,
      model TEXT NOT NULL, cap_usd REAL NOT NULL, until TEXT NOT NULL, expires TEXT, state TEXT NOT NULL,
      stop_reason TEXT, failures INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL, card INTEGER NOT NULL DEFAULT 0,
      decided TEXT, max_jobs INTEGER, noticed INTEGER NOT NULL DEFAULT 0)`);
    const columns = (db.prepare('PRAGMA table_info(lanes)').all() as { name: string }[]).map((c) => c.name);
    // F-223-T07, additive: a lanes table made before local lanes gains the job count.
    if (!columns.includes('max_jobs')) db.exec('ALTER TABLE lanes ADD COLUMN max_jobs INTEGER');
    // F-223-T10, additive: a lane that ended before stop notices is not announced now.
    if (!columns.includes('noticed')) {
      db.exec('ALTER TABLE lanes ADD COLUMN noticed INTEGER NOT NULL DEFAULT 0');
      db.exec("UPDATE lanes SET noticed=1 WHERE state IN ('stopped','done','rejected')");
    }
  }

  get(id: string): Lane | undefined {
    const row = this.db.prepare('SELECT * FROM lanes WHERE id=?').get(id) as Row | undefined;
    return row && toLane(row);
  }

  list(limit = 20): Lane[] {
    return (this.db.prepare('SELECT * FROM lanes ORDER BY created DESC LIMIT ?').all(limit) as unknown as Row[]).map(
      toLane,
    );
  }

  /** F-223-T08: the steps (repo:STEP-ID) a lane still holds: one the owner can approve now, or an active one. */
  held(now = new Date()): string[] {
    const rows = this.db
      .prepare("SELECT * FROM lanes WHERE state='active' OR (state='pending' AND until>?)")
      .all(now.toISOString()) as unknown as Row[];
    return rows
      .flatMap((r) => toLane(r).refs)
      .filter((r) => r.state === 'pending' || r.state === 'started')
      .map((r) => `${r.repo}:${r.step}`);
  }

  /**
   * Writes the lane back. A lane another process stopped or rejected meanwhile (`nerv lane revoke`) stays so: its state
   * and reason are never overwritten here.
   */
  private save(lane: Lane): void {
    this.db
      .prepare(
        `UPDATE lanes SET refs=?, expires=?,
           state=CASE WHEN state IN ('stopped','rejected') THEN state ELSE ? END,
           stop_reason=CASE WHEN state IN ('stopped','rejected') THEN stop_reason ELSE ? END,
           failures=?, card=?, decided=? WHERE id=?`,
      )
      .run(
        JSON.stringify(lane.refs),
        lane.expires,
        lane.state,
        lane.stopReason,
        lane.failures,
        lane.card ? 1 : 0,
        lane.decided,
        lane.id,
      );
  }

  /**
   * A pending lane: nothing runs until the owner approves its card in Telegram (F-223-T09). The refs are frozen
   * here with their blob hashes; `allowlist` and `dayUsd` are the owner's config.
   */
  propose(
    input: {
      refs: readonly { repo: string; step: string; blobs: Record<string, string | null> }[];
      runner?: string;
      model: string;
      capUsd?: number;
      /** F-223-T07: the job count of a local lane. */
      jobs?: number;
      until: Date;
    },
    limits: { allowlist: readonly string[]; dayUsd: number },
    now = new Date(),
  ): Lane {
    const refs = input.refs;
    const runner = input.runner ?? 'claude-sdk';
    if (runner !== 'claude-sdk' && runner !== 'opencode')
      throw new Error(
        `A lane runs claude-sdk jobs only (capped in dollars) or opencode jobs on a local model (capped by a job count), not ${runner}.`,
      );
    if (!refs.length) throw new Error('A lane needs at least one step (repo:STEP-ID).');
    if (refs.length > LANE_MAX_REFS) throw new Error(`A lane holds at most ${LANE_MAX_REFS} steps.`);
    const seen = new Set<string>();
    for (const r of refs) {
      if (!REPO.test(r.repo) || !STEP.test(r.step)) throw new Error(`"${r.repo}:${r.step}" is not repo:STEP-ID.`);
      if (!limits.allowlist.includes(r.repo))
        throw new Error(`Repository "${r.repo}" is not in codingRepos in config.json.`);
      if (seen.has(`${r.repo}:${r.step}`)) throw new Error(`${r.repo}:${r.step} is listed twice.`);
      seen.add(`${r.repo}:${r.step}`);
      if (!r.blobs[stepPaths(r.step)[0]!])
        throw new Error(`${r.repo}:${r.step} has no task file on its default branch.`);
    }
    let capUsd = 0;
    let maxJobs: number | null = null;
    if (runner === 'claude-sdk') {
      if (!(SDK_MODELS as readonly string[]).includes(input.model))
        throw new Error(`A lane runs on ${SDK_MODELS.join(' or ')}.`);
      if (input.jobs !== undefined)
        throw new Error('A claude-sdk lane is capped in dollars (--cap-usd), not by a job count.');
      capUsd = input.capUsd ?? Number.NaN;
      if (!Number.isFinite(capUsd) || capUsd <= 0) throw new Error('A lane needs a dollar cap above zero (--cap-usd).');
      if (capUsd > limits.dayUsd)
        throw new Error(`A lane's cap is at most the day cap ($${limits.dayUsd.toFixed(2)}).`);
    } else {
      if (!isLocalModel(input.model)) throw new Error('An opencode lane needs a local model name (--model).');
      if (input.capUsd !== undefined)
        throw new Error('An opencode lane has no dollar meter: give it a job count (--jobs), not --cap-usd.');
      if (input.jobs === undefined) throw new Error('An opencode lane needs a job count (--jobs).');
      if (!Number.isInteger(input.jobs) || input.jobs < 1 || input.jobs > refs.length)
        throw new Error(`A lane's job count is a whole number from 1 to ${refs.length} (its steps).`);
      maxJobs = input.jobs;
    }
    if (!(input.until.getTime() > now.getTime())) throw new Error('The lane would end before it starts.');
    const lane: Lane = {
      id: `lane-${randomUUID().slice(0, 8)}`,
      refs: refs.map((r) => ({ repo: r.repo, step: r.step, blobs: { ...r.blobs }, state: 'pending' })),
      runner,
      model: input.model,
      capUsd: Math.round(capUsd * 100) / 100,
      maxJobs,
      until: input.until.toISOString(),
      expires: null,
      state: 'pending',
      stopReason: null,
      failures: 0,
      created: now.toISOString(),
      card: false,
      decided: null,
    };
    this.db
      .prepare(
        `INSERT INTO lanes(id, refs, runner, model, cap_usd, max_jobs, until, state, failures, created, card)
         VALUES(?,?,?,?,?,?,?,'pending',0,?,0)`,
      )
      .run(
        lane.id,
        JSON.stringify(lane.refs),
        lane.runner,
        lane.model,
        lane.capUsd,
        lane.maxJobs,
        lane.until,
        lane.created,
      );
    return lane;
  }

  /** The lane's one approval card; a second card for the same lane is refused. */
  claimCard(id: string): Lane {
    const lane = this.get(id);
    if (!lane) throw new Error(`No lane ${id}.`);
    if (lane.state !== 'pending') throw new Error(`Lane ${id} is ${lane.state}.`);
    if (lane.card) throw new Error(`Lane ${id} already has its approval card.`);
    lane.card = true;
    this.save(lane);
    return lane;
  }

  /** B-536-T02: its approved card never ran (NERV stopped): the lane still waits, and may ask for a card again. */
  releaseCard(id: string): void {
    this.db.prepare("UPDATE lanes SET card=0 WHERE id=? AND state='pending'").run(id);
  }

  /** The owner approved the lane's card: it is active until `until`, at most 24 h from now. */
  approve(id: string, now = new Date()): Lane {
    const lane = this.get(id);
    if (!lane) throw new Error(`No lane ${id}.`);
    if (lane.state !== 'pending') throw new Error(`Lane ${id} is ${lane.state}; only a pending lane is approved.`);
    if (Date.parse(lane.until) <= now.getTime()) {
      Object.assign(lane, { state: 'stopped', stopReason: 'it expired before it was approved', decided: iso(now) });
      this.save(lane);
      throw new Error(`Lane ${id} expired before it was approved.`);
    }
    lane.state = 'active';
    lane.decided = iso(now);
    lane.expires = new Date(Math.min(Date.parse(lane.until), now.getTime() + LANE_MAX_MS)).toISOString();
    this.save(lane);
    return lane;
  }

  reject(id: string, now = new Date(), stopReason = 'the owner rejected it'): void {
    const lane = this.get(id);
    if (lane?.state !== 'pending') return;
    Object.assign(lane, { state: 'rejected', stopReason, decided: iso(now) });
    this.save(lane);
  }

  /** Stops new starts at once; a running job finishes. */
  revoke(id: string): Lane {
    if (!this.get(id)) throw new Error(`No lane ${id}.`);
    // One statement: a revoke from another process never rewrites the lane's refs.
    this.db
      // The owner stopped it: no notice tells them so (F-223-T10).
      .prepare(
        "UPDATE lanes SET state='stopped', stop_reason=?, noticed=1 WHERE id=? AND state IN ('pending','active')",
      )
      .run('revoked by the owner', id);
    return this.get(id)!;
  }

  /**
   * F-223-T10: approved lanes that stopped or finished by themselves and whose notice is not sent yet (a lane the owner
   * revoked or never approved has none).
   */
  unnoticed(): Lane[] {
    return (
      this.db
        .prepare("SELECT * FROM lanes WHERE noticed=0 AND state IN ('stopped','done') AND expires IS NOT NULL")
        .all() as unknown as Row[]
    ).map(toLane);
  }

  /** Takes the lane's one notice: false when it was already taken. */
  claimNotice(id: string): boolean {
    return Number(this.db.prepare('UPDATE lanes SET noticed=1 WHERE id=? AND noticed=0').run(id).changes) > 0;
  }

  /** A covered start that could not begin because another job held its repository: the step waits for its turn. */
  unclaim(laneId: string, repo: string, step: string): void {
    const lane = this.get(laneId);
    const ref = lane?.refs.find((r) => r.repo === repo && r.step === step && r.state === 'started' && !r.jobId);
    if (!lane || !ref) return;
    ref.state = 'pending';
    delete ref.startRef;
    delete ref.claimed;
    this.save(lane);
  }

  private stop(lane: Lane, reason: string): void {
    lane.state = 'stopped';
    lane.stopReason = reason;
    this.save(lane);
  }

  /** An active lane whose expiry passed, or whose job count is reached, stops. Returns whether it is still active. */
  private live(lane: Lane, now: Date): boolean {
    if (lane.state !== 'active') return false;
    if (lane.expires && Date.parse(lane.expires) <= now.getTime()) {
      this.stop(lane, 'it expired');
      return false;
    }
    if (lane.maxJobs !== null && startedCount(lane) >= lane.maxJobs && lane.refs.some((r) => r.state === 'pending')) {
      this.stop(lane, `its job count (${lane.maxJobs}) is reached`);
      return false;
    }
    return true;
  }

  /**
   * F-223-T06: the next start of each repository of each active lane. Expired lanes stop here; a lane whose every ref has
   * started is done. `busy`: the jobs of the repository hold that step back. F-239-T02: beside jobs of its own in the
   * repository a lane starts one more while there are fewer than `perRepo`, none is of the step's record, and its money
   * has room for a whole job after the `starting` ones (`room`): one with only what is left would stop at its cap, and the lane with it.
   */
  next(
    now = new Date(),
    busy: (repo: string, step: string) => boolean = () => false,
    running: (jobId: string) => boolean = () => true,
    perRepo = 1,
    room: (lane: Lane, starting: number) => boolean = () => true,
  ): LaneStart[] {
    this.recover(now, running);
    const starts: LaneStart[] = [];
    for (const lane of (this.db.prepare("SELECT * FROM lanes WHERE state='active'").all() as unknown as Row[]).map(
      toLane,
    )) {
      if (!this.live(lane, now)) continue;
      if (lane.refs.every((r) => r.state !== 'pending')) {
        if (lane.refs.every((r) => r.state !== 'started')) {
          lane.state = 'done';
          this.save(lane);
        }
        continue;
      }
      for (const repo of [...new Set(lane.refs.map((r) => r.repo))]) {
        const ref = lane.refs.find((r) => r.repo === repo && r.state === 'pending');
        if (!ref || besideOwn(lane, ref, perRepo) || busy(repo, ref.step)) continue;
        const starting = starts.filter((s) => s.laneId === lane.id).length;
        if (lane.refs.every((r) => r.repo !== repo || r.state !== 'started') || room(lane, starting))
          starts.push({ laneId: lane.id, repoId: repo, stepId: ref.step, runner: lane.runner, model: lane.model });
      }
    }
    return starts;
  }

  /**
   * The gate's question, inside the ledger's transaction: does this lane cover this proposal? A cover marks the ref
   * started. A miss on the lane's own next ref stops the lane (that step comes back as the owner's card); any other
   * miss leaves the lane as it was.
   */
  cover(input: LaneCoverInput, now = new Date()): LaneCover {
    const miss = (reason: string): LaneCover => ({
      covered: false,
      reason: `Not covered by lane ${input.laneId}: ${reason}`,
    });
    const lane = this.get(input.laneId);
    if (!lane) return miss('no such lane.');
    if (input.tool !== 'coding.start_job') return miss(`a lane covers only coding.start_job, not ${input.tool}.`);
    if (!this.live(lane, now))
      return miss(`the lane is ${lane.state}${lane.stopReason ? ` (${lane.stopReason})` : ''}.`);
    const repo = String(input.args.repoId ?? '');
    const step = String(input.args.stepId ?? '');
    const ref = lane.refs.find((r) => r.repo === repo && r.step === step);
    if (!ref) return miss(`${repo}:${step} is not one of its steps.`);
    const next = lane.refs.find((r) => r.repo === repo && r.state === 'pending');
    if (ref !== next) return miss(`${repo}:${step} is not the lane's next step in ${repo}.`);
    if (besideOwn(lane, ref, input.perRepo ?? 1)) return miss(`a job of the lane is still running in ${repo}.`);
    // From here the miss is about the lane's own next step: the lane stops and the step comes back as a card.
    const stopWith = (reason: string): LaneCover => {
      ref.state = 'carded';
      ref.note = reason;
      this.stop(lane, `${repo}:${step}: ${reason}`);
      return miss(reason);
    };
    if (input.trust !== 'trusted') return stopWith('the start came from a tainted conversation.');
    if (!input.plainBlue) return stopWith('a seat did not approve it (Casper or a veto).');
    if (input.args.agent !== lane.runner)
      return stopWith(`the runner is ${String(input.args.agent)}, not ${lane.runner}.`);
    if (input.args.model !== lane.model)
      return stopWith(`the model is ${String(input.args.model)}, not ${lane.model}.`);
    const canonical = codingJobArgs({ repoId: repo, stepId: step, agent: lane.runner, model: lane.model });
    if (input.args.prompt !== canonical.prompt) return stopWith("the prompt is not the step's own.");
    const snap = input.snapshot;
    if (!snap || input.args.startRef !== snap.commit) return stopWith('the start commit was not checked.');
    for (const [path, blob] of Object.entries(ref.blobs))
      if ((snap.blobs[path] ?? null) !== blob) return stopWith(`${path} changed since the owner approved the lane.`);
    // A local lane has no dollar meter: its job count (checked in live()) and expiry cap it.
    const laneLeft = lane.capUsd - input.laneUsedUsd;
    const budget = Math.min(input.jobUsd, laneLeft, input.dayLeftUsd);
    if (lane.runner === 'claude-sdk' && budget < laneFloor(input.jobUsd)) {
      ref.note = 'cap reached';
      this.stop(
        lane,
        `its cap is reached ($${input.laneUsedUsd.toFixed(2)} of $${lane.capUsd.toFixed(2)}, $${Math.max(0, input.dayLeftUsd).toFixed(2)} left today)`,
      );
      return miss('its cap is reached.');
    }
    ref.state = 'started';
    ref.startRef = snap.commit;
    ref.claimed = now.toISOString();
    this.save(lane);
    return { covered: true, reason: `covered by lane ${lane.id}` };
  }

  /**
   * A ref still started whose job no longer runs (the service stopped mid-job, so its end was never counted), or that
   * never got a job within CLAIM_MS, ended as a failure: its repository goes on, and the failure counts.
   */
  private recover(now: Date, running: (jobId: string) => boolean): void {
    for (const lane of (
      this.db.prepare('SELECT * FROM lanes WHERE refs LIKE \'%"started"%\'').all() as unknown as Row[]
    ).map(toLane))
      for (const ref of lane.refs.filter((r) => r.state === 'started'))
        if (ref.jobId ? !running(ref.jobId) : now.getTime() - Date.parse(ref.claimed ?? lane.created) > CLAIM_MS)
          this.ended(lane.id, ref.repo, ref.step, false, 'interrupted: its job is no longer running');
  }

  /** The job a covered start began. */
  bindJob(laneId: string, repo: string, step: string, jobId: string): void {
    const lane = this.get(laneId);
    const ref = lane?.refs.find((r) => r.repo === repo && r.step === step && r.state === 'started');
    if (!lane || !ref) return;
    ref.jobId = jobId;
    this.save(lane);
  }

  /**
   * B-387-T03: the runner refused a lane job (not_started: the day or lane cap, or B-556 a Windows base). It never ran, so
   * it is no failure: its step goes back to pending and the lane stops for that reason.
   */
  refused(laneId: string, repo: string, step: string, why: string): Lane | undefined {
    const lane = this.get(laneId);
    const ref = lane?.refs.find((r) => r.repo === repo && r.step === step && r.state === 'started');
    if (!lane || !ref) return lane;
    const windows = why === NO_CODING_ON_WINDOWS;
    ref.state = 'pending';
    ref.note = windows ? 'not on Windows' : 'cap reached';
    delete ref.jobId;
    delete ref.startRef;
    delete ref.claimed;
    // A fixed reason: the runner's own summary repeats "reached its cap" and has no Italian (the job's line keeps it).
    if (lane.state === 'active')
      this.stop(lane, windows ? WINDOWS_REASON : 'its cap is reached (the runner refused the job)');
    else this.save(lane);
    return lane;
  }

  /**
   * A lane job ended. `ok`: completed, the agent reported success, and its branch has a commit. Two failures in a row
   * stop the lane; a success resets the count.
   */
  ended(laneId: string, repo: string, step: string, ok: boolean, why: string): Lane | undefined {
    const lane = this.get(laneId);
    const ref = lane?.refs.find((r) => r.repo === repo && r.step === step && r.state === 'started');
    if (!lane || !ref) return lane;
    ref.state = ok ? 'succeeded' : 'failed';
    if (!ok) ref.note = why.slice(0, 200);
    lane.failures = ok ? 0 : lane.failures + 1;
    if (lane.failures >= LANE_MAX_FAILURES && (lane.state === 'active' || lane.state === 'done')) {
      const failed = lane.refs.filter((r) => r.state === 'failed').slice(-LANE_MAX_FAILURES);
      lane.state = 'stopped';
      lane.stopReason = `two failed jobs in a row (${failed.map((r) => `${r.repo}:${r.step}`).join(', ')})`;
    } else if (lane.state === 'active' && lane.refs.every((r) => r.state !== 'pending' && r.state !== 'started'))
      lane.state = 'done';
    this.save(lane);
    return lane;
  }
}

/** F-239-T02: whether the lane's own running jobs in the step's repository leave no place for it. */
const besideOwn = (lane: Lane, ref: Lane['refs'][number], perRepo: number): boolean => {
  const own = lane.refs.filter((r) => r.repo === ref.repo && r.state === 'started');
  return own.length >= perRepo || own.some((r) => recordOf(r.step) === recordOf(ref.step));
};

const iso = (d: Date) => d.toISOString();

/** The lane.approve card's arguments: what the owner sees and approves. */
export function laneCardArgs(lane: Lane): Record<string, unknown> {
  const steps = lane.refs.map((r) => `${r.repo}:${r.step}`);
  return lane.runner === 'claude-sdk'
    ? { laneId: lane.id, steps, model: lane.model, capUsd: lane.capUsd, until: lane.until }
    : { laneId: lane.id, steps, runner: lane.runner, model: lane.model, jobs: lane.maxJobs, until: lane.until };
}

/** One line per lane for `nerv lane list` and the inbox. */
export function laneLine(lane: Lane, spentUsd: number): string {
  const started = lane.refs.filter((r) => r.state !== 'pending').length;
  const refs = lane.refs.map((r) => `${r.repo}:${r.step} ${r.state}${r.note ? ` (${r.note})` : ''}`).join('; ');
  return (
    `${lane.id} ${lane.state}${lane.stopReason ? ` (${lane.stopReason})` : ''} · ${started} of ${lane.refs.length} started · ` +
    (lane.maxJobs !== null
      ? `at most ${lane.maxJobs} jobs · ${lane.runner}`
      : `$${spentUsd.toFixed(2)} of $${lane.capUsd.toFixed(2)}`) +
    ` · ${lane.model} · until ${lane.expires ?? lane.until}\n  ${refs}`
  );
}

const WINDOWS_REASON = NO_CODING_ON_WINDOWS.replace('setup: ', '');

/** The reasons a lane stops by itself (`live()`, `ended()`, `cover()`, `refused()`), in Italian; any other reason stays as it is. */
const ITALIAN_REASONS: [RegExp, string][] = [
  [/^it expired$/, 'è scaduta'],
  [/^its job count \((\d+)\) is reached$/, 'ha raggiunto il numero di job ($1)'],
  [/^two failed jobs in a row \((.*)\)$/, 'due job falliti di fila ($1)'],
  [/^its cap is reached \((\S+) of (\S+), (\S+) left today\)$/, 'ha raggiunto il tetto ($1 di $2, $3 rimasti oggi)'],
  [new RegExp(`^${WINDOWS_REASON}$`), 'i job di codice girano su basi macOS e Linux, non Windows'],
  [/^its cap is reached \(the runner refused the job\)$/, 'ha raggiunto il tetto (il runner ha rifiutato il job)'],
];

/**
 * F-223-T10: the owner's notice for a lane that stopped or finished by itself, naming the steps it did not reach
 * (owner 2026-12-14, "1 yes": a job count below the step count leaves steps that never run).
 */
export function laneNotice(lane: Lane, language: 'en' | 'it'): string {
  const unreached = lane.refs
    .filter((r) => r.state === 'pending' || r.state === 'carded')
    .map((r) => `${r.repo}:${r.step}`);
  const it = language === 'it';
  if (lane.state === 'done')
    return it
      ? `La lane ${lane.id} è finita: ogni passo è partito e terminato.`
      : `Lane ${lane.id} is done: every step has started and ended.`;
  // A reason from cover() ends with its own full stop.
  const reason = (lane.stopReason ?? '').replace(/\.$/, '');
  const why = it ? ITALIAN_REASONS.reduce((r, [re, to]) => r.replace(re, to), reason) : reason;
  const rest = unreached.length
    ? it
      ? ` Passi non raggiunti: ${unreached.join(', ')}. Ripartono solo con una nuova lane o con la loro card.`
      : ` Not reached: ${unreached.join(', ')}. They run only in a new lane or with their own card.`
    : '';
  return it ? `La lane ${lane.id} si è fermata: ${why}.${rest}` : `Lane ${lane.id} stopped: ${why}.${rest}`;
}
