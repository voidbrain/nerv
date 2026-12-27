import type { DatabaseSync } from 'node:sqlite';
import type { Actor } from './actor.ts';
import {
  NOT_KEPT_REASON,
  outputPart,
  redactOutput,
  type CodingJobSummary,
  type OutputRead,
} from './coding-job-output.ts';
import { ACTIONS_PART, parseRunnerEvents, type JobAction, type JobActionsRead, type JobEvents } from './job-events.ts';
import { transaction } from './sqlite-transaction.ts';

/**
 * F-216-T06, F-216-T08: what NERV keeps of its coding jobs (docs/decisions/coding-jobs.md, "What NERV keeps of a job").
 * One row a run, written when it starts and completed when it ends; and, for the newest runs only, its actions and
 * output, written while it runs, so a stop loses a few seconds at most. Secrets are hidden before anything is written:
 * the actions and the output come hidden (`JobEvents`, `JobOutput`), the texts of a row are hidden here.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS coding_runs(
  run_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, repo_id TEXT NOT NULL, agent TEXT NOT NULL, model TEXT, billing TEXT,
  step_id TEXT, title TEXT, queue INTEGER, lane TEXT, actor TEXT, started TEXT NOT NULL, ended TEXT,
  state TEXT NOT NULL, result TEXT NOT NULL, interrupted INTEGER NOT NULL DEFAULT 0, older INTEGER NOT NULL DEFAULT 0,
  detail TEXT, tokens INTEGER, cost_usd REAL, tests_passed INTEGER, tests_failed INTEGER, files_changed INTEGER,
  lines_added INTEGER, lines_removed INTEGER,
  leftover TEXT, pushed INTEGER, head TEXT, pr INTEGER, pr_url TEXT, prompt TEXT);
CREATE INDEX IF NOT EXISTS coding_runs_started ON coding_runs(started, run_id);
CREATE INDEX IF NOT EXISTS coding_runs_job ON coding_runs(job_id);
CREATE TABLE IF NOT EXISTS coding_run_logs(
  run_id TEXT PRIMARY KEY, output TEXT NOT NULL, offset INTEGER NOT NULL, earlier INTEGER NOT NULL, bytes INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS coding_run_actions(
  run_id TEXT NOT NULL, seq INTEGER NOT NULL, change INTEGER NOT NULL, action TEXT NOT NULL, PRIMARY KEY(run_id, seq))`;

export const RUN_RESULTS = ['running', 'finished', 'no-changes', 'failed', 'stopped'] as const;
export type CodingRunResult = (typeof RUN_RESULTS)[number];

/** F-216-T15: a run's repository, commit and pushed state for resolving failure places. */
export interface CodingRunInfo {
  runId: string;
  worktreeJob: string;
  repoId: string;
  head?: string;
  pushed?: boolean;
  prUrl?: string;
}

/** A run as the history gives it. What NERV does not know is absent, never a zero. */
export interface CodingRun extends CodingJobSummary {
  result: CodingRunResult;
  title?: string;
  ended?: string | null;
  /** The tokens and the cost the agent reported; a cost of 0 beside tokens: it reported none (a subscription). */
  spend?: { tokens: number; costUsd: number };
  /** The counts of the last test report the job's actions hold. */
  tests?: { passed?: number; failed?: number };
  /** Files the job's branch changes against its base when the run ended. */
  filesChanged?: number;
  /** The lines of text those files gained and lost. */
  lines?: { added: number; removed: number };
  /** What the run came to: the agent's last words, or why it failed. */
  detail?: string;
  /** What NERV did with the work a failed run left uncommitted, with its branch and folder (B-383). */
  leftover?: string;
  /** Whether the job's branch was at its origin when the run ended, or got there later for its PR. */
  pushed?: boolean;
  /** The service stopped while it ran. */
  interrupted?: true;
  /** From before NERV kept a history: its tests, files, tokens and cost were not kept. */
  older?: true;
  queue?: number;
  batch?: number;
  lane?: string;
  prUrl?: string;
  prState?: 'open' | 'merged' | 'closed';
  /** When NERV saw the PR merged or closed. */
  prEnded?: string;
}

export interface CodingRunsQuery {
  /** One run by its id. */
  run?: string;
  q?: string;
  project?: string;
  agent?: string;
  result?: CodingRunResult;
  /** `queue`: started by a queue; `hand`: by neither a queue nor a lane. */
  by?: 'queue' | 'hand';
  queue?: number;
  /** Started at or after, and before. */
  since?: string;
  until?: string;
  limit?: number;
  /** The `next` of the page before. */
  before?: string;
}
export interface CodingRunsPage {
  runs: CodingRun[];
  /** Where the next page starts; absent on the last one. */
  next?: string;
  /** On the first page: how many runs the questions find and how many of them run, and every run's projects and agents. */
  of?: { total: number; running: number; projects: string[]; agents: string[] };
  /** F-216-T11, on the first page: the projects where a job can start. */
  startIn?: string[];
}

export interface CodingRunEnd {
  state: Exclude<CodingJobSummary['state'], 'running'>;
  result: Exclude<CodingRunResult, 'running'>;
  detail?: string;
  /** What NERV did with the work a failed run left. */
  leftover?: string;
  tokens?: number;
  costUsd?: number;
  tests?: { testsPassed?: number; testsFailed?: number };
  filesChanged?: number;
  lines?: { added: number; removed: number };
  pushed?: boolean;
  head?: string;
}

/**
 * The actions and output of a run take at most 256 KB and 64 K characters (JobEvents, JobOutput): 200 runs at their
 * most would be about 64 MB, so all of them together have a cap too. A row is under 5 KB: 10,000 are under 50 MB at their
 * most, about 5 MB as they are.
 */
const LIMITS = { logs: 200, logDays: 90, logBytes: 32 * 1024 * 1024, runs: 10_000, runDays: 730 };
const DAY = 24 * 3600_000;
const TITLE = 300;
const DETAIL = 600;
const PAGE = 50;
/** The longest prompt kept to try a job again: `POST /api/actions` takes 8 KB. */
const PROMPT_BYTES = 7 * 1024;
/** One page or list in bytes: within a frame between the processes (64 KB), with room for its envelope. */
const PAGE_BYTES = 56 * 1024;

interface Row {
  run_id: string;
  job_id: string;
  repo_id: string;
  agent: string;
  model: string | null;
  billing: 'api-credit' | null;
  step_id: string | null;
  title: string | null;
  queue: number | null;
  lane: string | null;
  actor: string | null;
  started: string;
  ended: string | null;
  state: CodingJobSummary['state'];
  result: CodingRunResult;
  interrupted: number;
  older: number;
  detail: string | null;
  leftover: string | null;
  pushed: number | null;
  tokens: number | null;
  cost_usd: number | null;
  tests_passed: number | null;
  tests_failed: number | null;
  files_changed: number | null;
  lines_added: number | null;
  lines_removed: number | null;
  pr: number | null;
  pr_url: string | null;
  prompt: string | null;
}

const text = (s: string, max: number) => redactOutput(s).slice(0, max);
/**
 * What `keepWork` (coding-job.ts) says after the reason of a failure, in a receipt, which holds both as one text: one of
 * its three sentences, or what a cut left. A path that itself holds such an end is cut there.
 */
const LEFTOVER =
  /\s*(No uncommitted work was left \([^]*?(?:\)\.|$)|The work in progress is committed as "[^]*?(?:; nothing was pushed\.|$)|The work in progress could not be committed \([^]*?(?:, worktree [^]*?\.(?=\s|$)|$))/;
const kept = (s: string | null | undefined) => (s && text(s, DETAIL)) || null;
/** A receipt's text: what the run came to and, if it failed, what NERV did with the work it left. */
function parted(state: string, words: string | null | undefined): [detail: string | null, leftover: string | null] {
  const left = state === 'failed' ? LEFTOVER.exec(words ?? '') : null;
  return [kept(left ? words!.replace(left[0], '').trim() : words), kept(left?.[1])];
}
/** A receipt's detail, cut at 600 characters before NERV hid anything in it: a token cut there does not look like one. */
const receiptText = (s: string | null) => (s && s.length >= DETAIL ? s.replace(/\s*\S+$/, '') : s);
/** A prompt that holds a secret, or is too long to send again, is not kept: the job cannot be tried again. */
const safePrompt = (s: string) => Buffer.byteLength(JSON.stringify(s)) <= PROMPT_BYTES && redactOutput(s) === s;
const cursorOf = (r: { started: string; jobId: string }) => `${r.started}~${r.jobId}`;
/** The newest run of a job. */
const NEWEST = 'FROM coding_runs WHERE job_id = ? ORDER BY started DESC, run_id DESC LIMIT 1';
const CURSOR = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)~([a-z0-9][a-z0-9-]{0,80})$/;

export class CodingJobHistory {
  private readonly db: DatabaseSync;
  private readonly limits: typeof LIMITS;
  constructor(db: DatabaseSync, limits: typeof LIMITS = LIMITS) {
    this.db = db;
    this.limits = limits;
    db.exec(SCHEMA);
    // B-623: a table made before the prompt was kept; without the column no new run is written.
    const columns = db.prepare('PRAGMA table_info(coding_runs)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'prompt')) db.exec('ALTER TABLE coding_runs ADD COLUMN prompt TEXT');
    this.addOlder();
  }

  /** A run starts: its row, with the PR its job already has. */
  begin(run: CodingJobSummary, extra: { title?: string; queue?: number; lane?: string; prompt?: string } = {}): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO coding_runs(run_id, job_id, repo_id, agent, model, billing, step_id, title, queue, lane, ' +
          'actor, started, state, result, prompt, pr, pr_url) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ' +
          `(SELECT pr ${NEWEST}), (SELECT pr_url ${NEWEST}))`,
      )
      .run(
        run.jobId,
        run.worktreeJob,
        run.repoId,
        run.agent,
        run.model,
        run.billing ?? null,
        run.stepId,
        extra.title === undefined ? null : text(extra.title, TITLE),
        extra.queue ?? null,
        extra.lane ?? null,
        run.actor ? JSON.stringify(run.actor) : null,
        run.started,
        'running',
        'running',
        extra.prompt && safePrompt(extra.prompt) ? extra.prompt : null,
        run.worktreeJob,
        run.worktreeJob,
      );
  }

  end(runId: string, end: CodingRunEnd, now = new Date()): void {
    this.db
      .prepare(
        'UPDATE coding_runs SET state = ?, result = ?, ended = ?, detail = ?, leftover = ?, tokens = ?, cost_usd = ?, tests_passed = ?, ' +
          'tests_failed = ?, files_changed = ?, lines_added = ?, lines_removed = ?, pushed = ?, head = ? WHERE run_id = ?',
      )
      .run(
        end.state,
        end.result,
        now.toISOString(),
        kept(end.detail),
        kept(end.leftover),
        // A runner that reports no tokens or cost says 0.
        end.tokens || null,
        end.costUsd || null,
        end.tests?.testsPassed ?? null,
        end.tests?.testsFailed ?? null,
        end.filesChanged ?? null,
        end.lines?.added ?? null,
        end.lines?.removed ?? null,
        end.pushed === undefined ? null : Number(end.pushed),
        end.head ?? null,
        runId,
      );
    this.prune(now);
  }

  /** The commit the newest ended run of this job left on its branch, if one did. */
  headOf(jobId: string): string | undefined {
    const row = this.db
      .prepare('SELECT head FROM coding_runs WHERE job_id = ? AND head IS NOT NULL ORDER BY started DESC LIMIT 1')
      .get(jobId) as { head: string } | undefined;
    return row?.head;
  }

  /** F-216-T15: a run's repository, commit and pushed state, by run id or newest run of a job id. */
  runInfo(id: string): CodingRunInfo | undefined {
    const row = this.db
      .prepare(
        'SELECT run_id, job_id, repo_id, head, pushed, pr_url FROM coding_runs WHERE run_id = ? OR job_id = ? ' +
          'ORDER BY CASE WHEN run_id = ? THEN 0 ELSE 1 END, started DESC, run_id DESC LIMIT 1',
      )
      .get(id, id, id) as
      | {
          run_id: string;
          job_id: string;
          repo_id: string;
          head: string | null;
          pushed: number | null;
          pr_url: string | null;
        }
      | undefined;
    return (
      row && {
        runId: row.run_id,
        worktreeJob: row.job_id,
        repoId: row.repo_id,
        ...(row.head ? { head: row.head } : {}),
        ...(row.pushed === null ? {} : { pushed: !!row.pushed }),
        ...(row.pr_url ? { prUrl: row.pr_url } : {}),
      }
    );
  }

  /** B-614: what a run was told, if NERV could keep it. */
  promptOf(runId: string): string | undefined {
    return this.row(runId)?.prompt ?? undefined;
  }

  /** F-216-T11: the first run of a job: what it was started with is what it is asked again, or tried again, with. */
  firstOf(jobId: string): (CodingRun & { prompt: string | null }) | undefined {
    const row = this.row(jobId);
    return row && { ...this.toRun(row), prompt: row.prompt };
  }

  /** F-216-T11: whether NERV saw the job's PR merged. */
  merged(jobId: string): boolean {
    const urls = this.db
      .prepare('SELECT DISTINCT pr_url FROM coding_runs WHERE job_id = ? AND pr_url IS NOT NULL')
      .all(jobId);
    return urls.some((r) => this.prState(String(r.pr_url)).prState === 'merged');
  }

  /** F-216-T09: gives the older runs their step's title, once; what `titleOf` does not know stays without one. */
  nameOlder(titleOf: (repoId: string, stepId: string) => string | undefined): void {
    const steps = this.db
      .prepare(
        'SELECT DISTINCT repo_id, step_id FROM coding_runs WHERE older = 1 AND title IS NULL AND step_id IS NOT NULL',
      )
      .all() as { repo_id: string; step_id: string }[];
    const put = this.db.prepare(
      'UPDATE coding_runs SET title = ? WHERE older = 1 AND title IS NULL AND repo_id = ? AND step_id = ?',
    );
    transaction(this.db, () => {
      for (const s of steps) {
        const title = titleOf(s.repo_id, s.step_id);
        if (title) put.run(text(title, TITLE), s.repo_id, s.step_id);
      }
    });
  }

  /** The PR NERV opened on a job's branch: the newest run's, and that of the runs before that had none. */
  prOpened(jobId: string, pr: number, prUrl: string): void {
    this.db
      .prepare(
        `UPDATE coding_runs SET pr = ?, pr_url = ?, pushed = 1 WHERE job_id = ? AND (pr IS NULL OR run_id = (SELECT run_id ${NEWEST}))`,
      )
      .run(pr, prUrl, jobId, jobId);
  }

  /** Writes a run's actions and output as they grow: `flush` writes what changed since the last one. */
  log(runId: string, events: JobEvents, output: () => { text: string; offset: number }): { flush: () => void } {
    let cursor = 0;
    let written = -1;
    return {
      flush: () => {
        const out = output();
        let part = events.changesSince(cursor);
        if (!part.actions.length && out.offset === written) return;
        transaction(this.db, () => {
          const put = this.db.prepare('INSERT OR REPLACE INTO coding_run_actions VALUES(?, ?, ?, ?)');
          for (; part.actions.length; part = events.changesSince(part.cursor)) {
            part.actions.forEach((a, i) => put.run(runId, a.seq, part.changes[i]!, JSON.stringify(a)));
            if (!part.more) break;
          }
          this.db.prepare('DELETE FROM coding_run_actions WHERE run_id = ? AND seq <= ?').run(runId, part.earlier);
          this.db
            .prepare(
              'INSERT OR REPLACE INTO coding_run_logs SELECT ?, ?, ?, ?, ? + coalesce(sum(length(CAST(action AS BLOB))), 0) ' +
                'FROM coding_run_actions WHERE run_id = ?',
            )
            .run(runId, out.text, out.offset, part.earlier, Buffer.byteLength(out.text), runId);
        });
        cursor = part.cursor;
        written = out.offset;
      },
    };
  }

  /** The kept actions of a run that this service does not run, read as `JobEvents.since`; undefined: no such run. */
  actions(runId: string, after: number): JobActionsRead | undefined {
    const run = this.row(runId);
    if (!run) return undefined;
    const log = this.db.prepare('SELECT earlier FROM coding_run_logs WHERE run_id = ?').get(runId) as
      { earlier: number } | undefined;
    const { reason } = parseRunnerEvents(run.agent, []);
    if (reason || !log)
      return { actions: [], cursor: after, earlier: 0, more: false, reason: reason ?? NOT_KEPT_REASON };
    const rows = this.db
      .prepare('SELECT change, action FROM coding_run_actions WHERE run_id = ? AND change > ? ORDER BY change')
      .all(runId, after) as { change: number; action: string }[];
    let bytes = 0;
    const part = rows.filter((r, i) => (bytes += Buffer.byteLength(r.action)) <= ACTIONS_PART || i === 0);
    return {
      actions: part.map((r) => JSON.parse(r.action) as JobAction),
      cursor: part.at(-1)?.change ?? after,
      earlier: log.earlier,
      more: part.length < rows.length,
    };
  }

  /** The kept output of a run that this service does not run, read as `JobOutput.read`; undefined: no such run. */
  output(runId: string, after: number): OutputRead | undefined {
    if (!this.row(runId)) return undefined;
    const log = (this.db.prepare('SELECT output, offset FROM coding_run_logs WHERE run_id = ?').get(runId) as
      { output: string; offset: number } | undefined) ?? { output: '', offset: 0 };
    const start = log.offset - log.output.length;
    return outputPart({
      text: log.output.slice(Math.max(0, after - start)),
      offset: log.offset,
      truncated: after < start,
      done: true,
    });
  }

  /** The newest runs, for the list of jobs: without what they came to, so that twenty fit in one answer. */
  newest(limit: number): CodingRun[] {
    const rows = this.db
      .prepare('SELECT * FROM coding_runs ORDER BY started DESC, run_id DESC LIMIT ?')
      .all(limit) as unknown as Row[];
    return rows.map((r) => this.toRun({ ...r, detail: null, leftover: null }));
  }

  /** F-216-T08: a page of runs, newest first. */
  page(query: CodingRunsQuery): CodingRunsPage {
    const where: string[] = [];
    const values: (string | number)[] = [];
    const add = (sql: string, ...v: (string | number)[]) => {
      where.push(sql);
      values.push(...v);
    };
    if (query.q) {
      const like = `%${query.q.replace(/[\\%_]/g, '\\$&')}%`;
      const columns = ['run_id', 'repo_id', 'step_id', 'title', 'detail', 'leftover', 'pr'];
      add(`(${columns.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})`, ...columns.map(() => like));
    }
    if (query.run) add('run_id = ?', query.run);
    if (query.project) add('repo_id = ?', query.project);
    if (query.agent) add('agent = ?', query.agent);
    if (query.result) add('result = ?', query.result);
    if (query.by === 'queue') add('queue IS NOT NULL');
    if (query.by === 'hand') add('queue IS NULL AND lane IS NULL');
    if (query.queue !== undefined) add('queue = ?', query.queue);
    if (query.since) add('started >= ?', query.since);
    if (query.until) add('started < ?', query.until);
    const matching = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const of = query.before === undefined ? this.counts(matching, values) : undefined;
    const from = query.before === undefined ? null : CURSOR.exec(query.before);
    if (from) add('(started, run_id) < (?, ?)', from[1]!, from[2]!);
    const limit = Math.min(query.limit ?? PAGE, PAGE);
    const rows = this.db
      .prepare(
        `SELECT * FROM coding_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started DESC, run_id DESC LIMIT ?`,
      )
      .all(...values, limit + 1) as unknown as Row[];
    let bytes = 0;
    const runs = rows
      .slice(0, limit)
      .map((r) => this.toRun(r))
      .filter((r) => (bytes += Buffer.byteLength(JSON.stringify(r)) + 1) <= PAGE_BYTES);
    return { runs, ...(runs.length < rows.length ? { next: cursorOf(runs.at(-1)!) } : {}), ...(of ? { of } : {}) };
  }

  private counts(matching: string, values: (string | number)[]): CodingRunsPage['of'] {
    const { total, running } = this.db
      .prepare(
        `SELECT count(*) AS total, count(CASE WHEN state = 'running' THEN 1 END) AS running FROM coding_runs ${matching}`,
      )
      .get(...values) as { total: number; running: number };
    const every = (column: 'repo_id' | 'agent') =>
      this.db
        .prepare(`SELECT DISTINCT ${column} AS v FROM coding_runs ORDER BY v LIMIT 50`)
        .all()
        .map((r) => String(r.v));
    return { total, running, projects: every('repo_id'), agents: every('agent') };
  }

  /**
   * After `EvaJobs.recover`: a run still marked running whose receipt has ended was cut off, or its end was not written.
   * A run's end is written before its receipt ends, so this finds no live one.
   */
  settle(): void {
    if (!this.has('eva_jobs')) return;
    const rows = this.db
      .prepare(
        "SELECT r.run_id, e.state, e.ended, e.detail FROM coding_runs r JOIN eva_jobs e ON e.id = 'coding-' || r.run_id " +
          "WHERE r.state = 'running' AND e.state != 'running'",
      )
      .all() as { run_id: string; state: string; ended: string | null; detail: string | null }[];
    for (const r of rows) {
      const came = fromReceipt(r.state);
      this.db
        .prepare(
          'UPDATE coding_runs SET state = ?, result = ?, interrupted = ?, ended = ?, detail = ?, leftover = ? WHERE run_id = ?',
        )
        .run(
          came.state,
          came.result,
          came.interrupted,
          r.ended,
          ...parted(came.state, receiptText(r.detail)),
          r.run_id,
        );
    }
  }

  private row(runId: string): Row | undefined {
    return this.db.prepare('SELECT * FROM coding_runs WHERE run_id = ?').get(runId) as Row | undefined;
  }

  private has(table: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  }

  private toRun(r: Row): CodingRun {
    return {
      jobId: r.run_id,
      worktreeJob: r.job_id,
      repoId: r.repo_id,
      agent: r.agent,
      model: r.model,
      ...(r.billing ? { billing: r.billing } : {}),
      stepId: r.step_id,
      ...(r.title ? { title: r.title } : {}),
      started: r.started,
      ...(r.ended ? { ended: r.ended } : {}),
      state: r.state,
      ...(r.actor ? { actor: JSON.parse(r.actor) as Actor } : {}),
      result: r.result,
      ...(r.interrupted ? { interrupted: true as const } : {}),
      ...(r.older ? { older: true as const } : {}),
      ...(r.queue === null ? {} : { queue: r.queue, ...this.batchOf(r.run_id) }),
      ...(r.lane ? { lane: r.lane } : {}),
      ...(r.detail ? { detail: r.detail } : {}),
      ...(r.leftover ? { leftover: r.leftover } : {}),
      ...(r.pushed === null ? {} : { pushed: !!r.pushed }),
      ...(r.tokens === null && r.cost_usd === null
        ? {}
        : { spend: { tokens: r.tokens ?? 0, costUsd: r.cost_usd ?? 0 } }),
      ...(r.tests_passed === null && r.tests_failed === null
        ? {}
        : {
            tests: {
              ...(r.tests_passed === null ? {} : { passed: r.tests_passed }),
              ...(r.tests_failed === null ? {} : { failed: r.tests_failed }),
            },
          }),
      ...(r.files_changed === null ? {} : { filesChanged: r.files_changed }),
      ...(r.lines_added === null || r.lines_removed === null
        ? {}
        : { lines: { added: r.lines_added, removed: r.lines_removed } }),
      ...(r.pr === null ? {} : { pr: r.pr }),
      ...(r.pr_url ? { prUrl: r.pr_url, ...this.prState(r.pr_url) } : {}),
    };
  }

  private batchOf(runId: string): { batch?: number } {
    if (!this.has('queue_jobs')) return {};
    const row = this.db.prepare('SELECT batch FROM queue_jobs WHERE job_id = ?').get(runId) as
      { batch: number } | undefined;
    return row ? { batch: row.batch } : {};
  }

  /** How the PR stands, and since when if it ended, from the thread NERV's PR poller keeps. */
  private prState(url: string): Pick<CodingRun, 'prState' | 'prEnded'> {
    const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(url);
    if (!m || !this.has('threads')) return {};
    const row = this.db
      .prepare(
        "SELECT coalesce(json_extract(labels, '$.state'), 'open') AS state, (SELECT max(m.created) FROM thread_messages m " +
          "WHERE m.thread_id = threads.id AND m.kind = 'event') AS at FROM threads WHERE subject = ?",
      )
      .get(`${m[1]}#${m[2]}`) as { state: 'open' | 'merged' | 'closed'; at: string | null } | undefined;
    if (!row) return {};
    return { prState: row.state, ...(row.state !== 'open' && row.at ? { prEnded: row.at } : {}) };
  }

  /**
   * The runs of a database, or of a NERV version, without this history: read once from their receipts, with their queue
   * and its step's PR. The receipts stay as they are.
   */
  private addOlder(): void {
    if (!this.has('eva_jobs')) return;
    const since = new Date(Date.now() - this.limits.runDays * DAY).toISOString();
    const rows = this.db
      .prepare(
        "SELECT substr(e.id, 8) AS run, e.lock_key, e.hash, e.state, e.started, e.ended, e.detail FROM eva_jobs e WHERE e.id LIKE 'coding-%' " +
          "AND e.lock_key LIKE 'coding:%' AND e.started > ? AND NOT EXISTS (SELECT 1 FROM coding_runs r WHERE r.run_id = substr(e.id, 8)) " +
          'ORDER BY e.started DESC LIMIT ?',
      )
      .all(since, this.limits.runs) as {
      run: string;
      lock_key: string;
      hash: string;
      state: string;
      started: string;
      ended: string | null;
      detail: string | null;
    }[];
    if (!rows.length) return;
    const queued =
      this.has('queue_jobs') && this.has('queue_steps')
        ? this.db.prepare(
            'SELECT j.queue, s.pr FROM queue_jobs j LEFT JOIN queue_steps s ON s.queue = j.queue AND s.batch = j.batch AND s.step = j.step WHERE j.job_id = ?',
          )
        : undefined;
    transaction(this.db, () => {
      const put = this.db.prepare(
        'INSERT OR IGNORE INTO coding_runs(run_id, job_id, repo_id, agent, model, step_id, queue, started, ended, state, ' +
          'result, interrupted, older, detail, leftover, pr) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)',
      );
      for (const r of rows) {
        // A job's id is its step's (or `job`) and eight characters; a later run of it adds a suffix.
        const id = /^(?:([a-z]-\d{3}(?:-t\d{2})?)|job)-[0-9a-f]{8}/.exec(r.run);
        const colon = r.hash.indexOf(':');
        const came = fromReceipt(r.state);
        const queue = queued?.get(r.run) as { queue: number; pr: number | null } | undefined;
        put.run(
          r.run,
          id?.[0] ?? r.run,
          r.lock_key.slice('coding:'.length),
          colon < 0 ? r.hash : r.hash.slice(0, colon),
          (colon >= 0 && r.hash.slice(colon + 1)) || null,
          id?.[1]?.toUpperCase() ?? null,
          queue?.queue ?? null,
          r.started,
          r.ended,
          came.state,
          came.result,
          came.interrupted,
          ...parted(came.state, receiptText(r.detail)),
          queue?.pr ?? null,
        );
      }
    });
  }

  /** Removes what is over the limits, the oldest first; never what a running job still writes. */
  private prune(now: Date): void {
    const { logs, logDays, logBytes, runs, runDays } = this.limits;
    const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM coding_runs WHERE state != 'running' AND started < ?").run(ago(runDays));
      this.db
        .prepare(
          "DELETE FROM coding_runs WHERE state != 'running' AND run_id IN (SELECT run_id FROM coding_runs ORDER BY started DESC, run_id DESC LIMIT -1 OFFSET ?)",
        )
        .run(runs);
      this.db.exec('DELETE FROM coding_run_logs WHERE run_id NOT IN (SELECT run_id FROM coding_runs)');
      const kept = this.db
        .prepare(
          "SELECT l.run_id, l.bytes, r.started FROM coding_run_logs l JOIN coding_runs r ON r.run_id = l.run_id WHERE r.state != 'running' ORDER BY r.started DESC, r.run_id DESC",
        )
        .all() as { run_id: string; bytes: number; started: string }[];
      const drop = this.db.prepare('DELETE FROM coding_run_logs WHERE run_id = ?');
      let bytes = 0;
      kept.forEach((l, i) => {
        bytes += l.bytes;
        if (i >= logs || bytes > logBytes || l.started < ago(logDays)) drop.run(l.run_id);
      });
      this.db.exec('DELETE FROM coding_run_actions WHERE run_id NOT IN (SELECT run_id FROM coding_run_logs)');
      this.db.exec(
        "UPDATE coding_runs SET prompt = NULL WHERE prompt IS NOT NULL AND state != 'running' AND run_id NOT IN (SELECT run_id FROM coding_run_logs)",
      );
    });
  }
}

/** What a receipt's state says of a run; an uncertain one, also once reconciled, was cut off. */
function fromReceipt(state: string): {
  state: CodingJobSummary['state'];
  result: CodingRunResult;
  interrupted: 0 | 1;
} {
  switch (state) {
    case 'running':
      return { state, result: 'running', interrupted: 0 };
    case 'completed':
      return { state, result: 'finished', interrupted: 0 };
    case 'cancelled':
      return { state, result: 'stopped', interrupted: 0 };
    case 'uncertain':
    case 'reconciled':
      return { state: 'cancelled', result: 'stopped', interrupted: 1 };
    case 'not_started':
      return { state, result: 'failed', interrupted: 0 };
    default:
      return { state: 'failed', result: 'failed', interrupted: 0 };
  }
}

/** The questions of `GET /api/coding/runs`; throws, in words, on what it does not know. */
export function codingRunsQuery(params: URLSearchParams): CodingRunsQuery {
  const query: CodingRunsQuery = {};
  const bad = (key: string, want: string): never => {
    throw new Error(`${key} must be ${want}.`);
  };
  const whole = (key: string, value: string, min: number, max: number) => {
    const n = /^\d{1,4}$/.test(value) ? Number(value) : NaN;
    return n >= min && n <= max ? n : bad(key, `a whole number from ${min} to ${max}`);
  };
  const time = (key: string, value: string) => {
    const at = /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? Date.parse(value) : NaN;
    return Number.isNaN(at) ? bad(key, 'a time in UTC, as 2026-12-22T10:00:00Z') : new Date(at).toISOString();
  };
  for (const [key, value] of params) {
    if (!value) continue;
    if (value.length > 200) bad(key, 'at most 200 characters');
    if (key === 'q' || key === 'run' || key === 'project' || key === 'agent') query[key] = value;
    else if (key === 'result') query.result = RUN_RESULTS.find((r) => r === value) ?? bad(key, RUN_RESULTS.join(', '));
    else if (key === 'by') query.by = value === 'queue' || value === 'hand' ? value : bad(key, 'queue or hand');
    else if (key === 'queue') query.queue = whole(key, value, 0, 99);
    else if (key === 'limit') query.limit = whole(key, value, 1, PAGE);
    else if (key === 'since' || key === 'until') query[key] = time(key, value);
    else if (key === 'before') query.before = CURSOR.test(value) ? value : bad(key, 'the next of a page');
    else bad(key, 'left out: it is not known here');
  }
  return query;
}
