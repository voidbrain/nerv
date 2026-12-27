/**
 * F-223: a lane's jobs as the store runs them: the owner's lane made from its steps, the starts the lane starter proposes
 * now, how each job ended, and one notice for a lane that stopped or finished (src/lanes.ts holds the lanes themselves).
 * Plain TypeScript.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { localDay } from './chronicle.ts';
import { ApiCreditSpend, SDK_MODELS } from './claude-sdk-runner.ts';
import type { CodingJobEnd } from './coding-job-runner.ts';
import { jobWorktreeGitEnv } from './coding-job.ts';
import { DEFAULT_API_CREDIT_CAPS, readConfig } from './config.ts';
import { repoJobs, type JobNeighbours } from './job-neighbours.ts';
import { laneCardArgs, laneNotice, stepSnapshot, type Lane, type Lanes, type LaneStart } from './lanes.ts';
import type { NoticeLevel } from './notice-level.ts';
import { addDaysToDayKey, localDayTimeToUtc } from './reminder-time.ts';
import { transaction } from './sqlite-transaction.ts';

export interface LaneInput {
  refs: string[];
  runner?: string;
  model: string;
  capUsd?: number;
  jobs?: number;
  until?: string;
}

export class LaneJobs {
  private readonly deps: {
    db: () => DatabaseSync;
    home: () => string | undefined;
    lanes: () => Lanes;
    /** What a start is compared with; absent where no coding job runs. */
    neighbours: () => JobNeighbours | undefined;
    jobsPerRepo: () => number;
    quiet: (now: Date) => boolean;
    mark: (deliveryId: string, level: NoticeLevel) => void;
  };
  constructor(deps: LaneJobs['deps']) {
    this.deps = deps;
  }
  private get home(): string | undefined {
    return this.deps.home();
  }

  /** F-223-T03: a lane job ended: a success needs completed, the agent's success and a commit on its branch. */
  ended(end: CodingJobEnd): void {
    if (!end.laneId || !end.stepId) return;
    const res = end.result;
    if (res?.status === 'not_started') {
      this.deps.lanes().refused(end.laneId, end.repoId, end.stepId, res.testResult.summary);
      this.deliverNotices();
      return;
    }
    let ok = !!res && res.status === 'completed' && res.testResult.passed;
    let why = end.error ?? res?.testResult.summary ?? 'no result';
    if (ok && res && end.startRef) {
      try {
        const n = execFileSync('git', ['rev-list', '--count', `${end.startRef}..HEAD`], {
          cwd: res.worktreePath,
          env: jobWorktreeGitEnv(res.worktreePath),
          encoding: 'utf8',
          stdio: 'pipe',
        }).trim();
        if (Number(n) === 0) [ok, why] = [false, 'no commit on its branch'];
      } catch {
        [ok, why] = [false, 'its commits could not be counted'];
      }
    }
    this.deps.lanes().ended(end.laneId, end.repoId, end.stepId, ok, why);
    this.deliverNotices();
  }
  /**
   * F-223-T10: one inbox message (and so Telegram) per lane that stopped or finished by itself, in the owner's language;
   * during the watch quiet hours it waits for the lane starter's first pass after they end.
   */
  private deliverNotices(now = new Date()): void {
    if (this.deps.quiet(now)) return;
    const language = this.home ? readConfig(this.home).language : 'en';
    for (const lane of this.deps.lanes().unnoticed())
      transaction(this.deps.db(), () => {
        if (!this.deps.lanes().claimNotice(lane.id)) return;
        const id = randomUUID();
        this.deps
          .db()
          .prepare(
            "INSERT INTO deliveries(id,reminder_id,kind,message,created,read_at) VALUES(?,NULL,'coding_job',?,?,NULL)",
          )
          .run(id, laneNotice(lane, language), now.toISOString());
        this.deps.mark(id, lane.state === 'done' ? 'info' : 'important');
      });
  }
  /**
   * F-223-T05: `nerv lane propose`: a pending lane, frozen with its steps' blob hashes on each repository's default
   * branch. Nothing runs until the owner approves its card in Telegram (F-223-T09).
   */
  async create(input: LaneInput, now = new Date()) {
    if (!this.home) throw new Error('Lanes need NERV home.');
    const config = readConfig(this.home);
    const repos = config.codingRepos ?? [];
    const parsed = input.refs.map((ref) => {
      const m = /^([^:\s]+):([A-Z]-\d{3}-T\d{2})$/.exec(ref);
      if (!m) throw new Error(`"${ref}" is not repo:STEP-ID.`);
      return { repo: m[1]!, step: m[2]! };
    });
    const today = localDay(now.toISOString(), config.timeZone);
    const dayEnd = (day: string) => localDayTimeToUtc(day, '23:59', config.timeZone);
    // B-569: in the last minute of the day its 23:59 is past.
    const until = input.until
      ? new Date(input.until)
      : dayEnd(today) > now
        ? dayEnd(today)
        : dayEnd(addDaysToDayKey(today, 1));
    if (Number.isNaN(until.getTime())) throw new Error('until must be a time.');
    const blobs = new Map<string, Record<string, string | null>>();
    for (const repo of new Set(parsed.map((r) => r.repo))) {
      const entry = repos.find((r) => r.id === repo);
      if (!entry) continue; // propose() names the repository that is not allowlisted
      const steps = parsed.filter((r) => r.repo === repo).map((r) => r.step);
      const snap = await stepSnapshot(entry.localPath, entry.defaultBranch, steps, this.home);
      for (const step of steps) blobs.set(`${repo}:${step}`, snap.blobs[step]!);
    }
    const sdk = (input.runner ?? 'claude-sdk') === 'claude-sdk';
    const model =
      sdk && input.model === 'sonnet' ? SDK_MODELS[0] : sdk && input.model === 'haiku' ? SDK_MODELS[1] : input.model;
    const lane = this.deps.lanes().propose(
      {
        refs: parsed.map((r) => ({ ...r, blobs: blobs.get(`${r.repo}:${r.step}`) ?? {} })),
        ...(input.runner !== undefined ? { runner: input.runner } : {}),
        model,
        ...(input.capUsd !== undefined ? { capUsd: input.capUsd } : {}),
        ...(input.jobs !== undefined ? { jobs: input.jobs } : {}),
        until,
      },
      { allowlist: repos.map((r) => r.id), dayUsd: (config.apiCredit ?? DEFAULT_API_CREDIT_CAPS).dayUsd },
      now,
    );
    return { lane, card: laneCardArgs(lane) };
  }
  /** F-223-T06: the starts the lane starter proposes now; a step the jobs of its repository hold back waits. */
  starts(): LaneStart[] {
    const starts = this.next((repo, step) =>
      this.deps.neighbours()
        ? !!this.deps.neighbours()!.wait(repo, { job: '', step }, true)
        : repoJobs(this.deps.db(), repo).length > 0,
    );
    this.deliverNotices();
    return starts;
  }
  private next(busy: (repo: string, step: string) => boolean): LaneStart[] {
    const receipt = this.deps.db().prepare('SELECT state FROM eva_jobs WHERE id=?');
    return this.deps.lanes().next(
      new Date(),
      busy,
      (jobId) => (receipt.get(`coding-${jobId}`) as { state: string } | undefined)?.state === 'running',
      this.deps.jobsPerRepo(),
      (lane, starting) => this.room(lane, starting),
    );
  }
  /** F-239-T02: whether a lane's cap and the day's have room for a whole job beside those that run (API credit only). */
  private room(lane: Lane, starting: number): boolean {
    if (lane.maxJobs !== null) return true;
    const config = this.home ? readConfig(this.home) : undefined;
    const caps = config?.apiCredit ?? DEFAULT_API_CREDIT_CAPS;
    const spend = new ApiCreditSpend(this.deps.db());
    const held = this.deps
      .db()
      .prepare('SELECT COUNT(*) AS n FROM api_credit_spend WHERE lane_id=? AND settled=0 AND holder IS NOT NULL')
      .get(lane.id) as { n: number };
    // A job that has just started has not reserved its money yet.
    const started = lane.refs.filter((r) => r.state === 'started').length;
    const coming = (Math.max(0, started - held.n) + starting) * caps.jobUsd;
    const today = localDay(new Date().toISOString(), config?.timeZone ?? 'UTC');
    return Math.min(lane.capUsd - spend.laneUsed(lane.id), caps.dayUsd - spend.spentOn(today)) - coming >= caps.jobUsd;
  }
  /** F-239-T02: reads what a start of `step` (repo:STEP-ID) is compared with, before `queueStartStep`. */
  async prepareStart(step: string): Promise<void> {
    const at = step.indexOf(':');
    await this.deps.neighbours()?.prepare(step.slice(0, at), step.slice(at + 1));
  }
  /** F-239-T02: the same for the lanes' next steps, before `starts`. */
  async prepareStarts(): Promise<void> {
    await Promise.all(this.next(() => false).map((s) => this.prepareStart(`${s.repoId}:${s.stepId}`)));
  }
}
