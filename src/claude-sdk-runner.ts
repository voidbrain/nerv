import type { DatabaseSync } from 'node:sqlite';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { query as sdkQuery, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { QUEUE_MCP, scrubAgentEnv, type QueueMcpServer } from './coding-agents.ts';
import { CodingAgentError } from './coding-agent-error.ts';
import { NO_CODING_ON_WINDOWS, type CodingJobAgentRunner } from './coding-job.ts';
import { JOB_TOOLS } from './job-tools.ts';
import { gitCommandEnv, toolDirs } from './tool-path.ts';
import { redactOutput, SplitSecrets } from './coding-job-output.ts';
import {
  jobSystemRules,
  jobCommandVerdict,
  jobGitEnv,
  jobHookOutput,
  jobReadHookOutput,
  jobSandbox,
  READ_TOOLS,
} from './job-commands.ts';
import { readSeatKey, seatKeyPath, writeSeatKey, type ApiCreditCaps } from './config.ts';
import { answerLimit, type CreditDay, type CreditGrant } from './api-credit-proxy.ts';
import { SDK_MODELS } from './cloud-models.ts';
import { queueName } from './queue-runs.ts';
import { localDay } from './chronicle.ts';
import { addDaysToDayKey, localDayTimeToUtc } from './reminder-time.ts';

/**
 * F-213-T02: a coding job on the Claude Agent SDK, billed to the owner's Console API credit (the credit does not cover
 * the Claude Code CLI, it does cover the Agent SDK; found 2026-12-13). The key stays in NERV's process: the job reaches
 * the API through the API-credit proxy with a token of its own (src/api-credit-proxy.ts). A per-job and a per-day cost
 * cap stop the job, with the reason in words.
 */

export { SDK_MODELS } from './cloud-models.ts';

export type SdkQuery = (params: { prompt: string; options: Options }) => AsyncIterable<SDKMessage>;

const KEY_ID = 'api-credit';

export function writeApiCreditKey(home: string, key: string): void {
  const clean = key.trim();
  if (clean.length < 20 || /\s/.test(clean)) throw new Error('That does not look like an API key: nothing was saved.');
  writeSeatKey(home, KEY_ID, clean);
}

export function readApiCreditKey(home: string): string | undefined {
  return readSeatKey(home, KEY_ID);
}

/** Whether the key is set, never any part of it. */
export function apiCreditKeySet(home: string): boolean {
  return existsSync(seatKeyPath(home, KEY_ID));
}
export function apiCreditKeyStatus(home: string): string {
  return `API-credit key: ${apiCreditKeySet(home) ? 'set' : 'not set'}`;
}

/**
 * Each API-credit job's cost by the owner's local day, for the day cap: one row per job. A job reserves its budget when
 * it starts (`settled` 0, `holder` its process) and settles to the proxy's count of its real usage when it ends: on a
 * result, and without one (a cancel, a timeout, an error) once the requests still in flight are counted, every reply
 * whole (B-387). If they do not end in time, or a reply was cut, the reservation stays unsettled (or the count, if
 * more), with the count beside it in `counted_usd` (B-383). The cap counts every row in full; only the reservations of jobs still running are reported as held, and a
 * reservation left by a process that is gone counts as spent.
 */
export class ApiCreditSpend {
  private readonly db: DatabaseSync;
  private readonly alive: (pid: number) => boolean;
  constructor(db: DatabaseSync, alive: (pid: number) => boolean = pidAlive) {
    this.db = db;
    this.alive = alive;
    db.exec('CREATE TABLE IF NOT EXISTS api_credit_spend(day TEXT NOT NULL, usd REAL NOT NULL)');
    // B-383: rows from before these columns have neither: their counted cost was never recorded. B-387: rows from
    // before `holder` are held by no running job, so they count as spent. F-223-T03: a lane job's row names its lane,
    // so the lane's cap counts it. B-426: rows from before `at` have no time (`at`, UTC ISO when the row was written),
    // so a day's spend before it cannot be set against a cap change.
    const columns = (db.prepare('PRAGMA table_info(api_credit_spend)').all() as { name: string }[]).map((c) => c.name);
    for (const [name, type] of [
      ['counted_usd', 'REAL'],
      ['settled', 'INTEGER'],
      ['holder', 'INTEGER'],
      ['lane_id', 'TEXT'],
      ['at', 'TEXT'],
      // F-213-T06: a queue job's row names its queue, so the queue's total cap counts it.
      ['queue_id', 'INTEGER'],
    ])
      if (!columns.includes(name))
        try {
          db.exec(`ALTER TABLE api_credit_spend ADD COLUMN ${name} ${type}`);
        } catch (e) {
          // The CLI and the service may open the database together: the other one added it first.
          if (!/duplicate column/.test(String(e))) throw e;
        }
  }
  /** B-603: `fn` reads and writes with no other process in between, so two never both take what is left. */
  atomically<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw e;
    }
  }
  /** B-387: a running job's reservation, held by this process until it settles; a lane job's names its lane. */
  reserve(day: string, usd: number, laneId?: string, queue?: number): number {
    return Number(
      this.db
        .prepare(
          'INSERT INTO api_credit_spend(day, usd, settled, holder, lane_id, at, queue_id) VALUES(?, ?, 0, ?, ?, ?, ?)',
        )
        .run(day, usd, process.pid, laneId ?? null, new Date().toISOString(), queue ?? null).lastInsertRowid,
    );
  }
  /** F-213-T06: a queue's spend over all days, counted as a lane's is; with `since` (ISO), only its current run's. */
  queueUsed(queue: number, since = ''): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM api_credit_spend WHERE queue_id = ? AND at >= ?')
      .get(queue, since) as { usd: number };
    return round(Number(row.usd));
  }
  /** The job's cost is known: the row becomes it. */
  settle(id: number, usd: number): void {
    this.db
      .prepare('UPDATE api_credit_spend SET usd = ?, counted_usd = ?, settled = 1, holder = NULL WHERE rowid = ?')
      .run(usd, usd, id);
  }
  /** B-383: the count is not complete: the reservation stays for the day cap (or the count, if more), the count beside it.
   *  B-603: `atMostUsd` when the most it can have cost is known. */
  leaveUnsettled(id: number, countedUsd: number, atMostUsd?: number): void {
    this.db
      .prepare(
        'UPDATE api_credit_spend SET usd = COALESCE(?, MAX(usd, ?)), counted_usd = ?, settled = 0, holder = NULL WHERE rowid = ?',
      )
      .run(atMostUsd ?? null, countedUsd, countedUsd, id);
  }
  /** F-223-T03: a lane's spend over all days: settled cost plus held reservations, each counted in full. */
  laneUsed(laneId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM api_credit_spend WHERE lane_id = ?')
      .get(laneId) as { usd: number };
    return round(Number(row.usd));
  }
  /**
   * B-387: the day's spend in two parts: `held`, the reservations of jobs still running; `settled`, every other row in
   * full (settled costs, reservations left unsettled, and those of a process that is gone, whose usage is unknown).
   * B-603: `day` is today. An unsettled row of another day counts too while its requests may still run (JOB_ENDED_MS).
   * `but`: the asking job's own row.
   */
  usedOn(day: string, but = -1): { settled: number; held: number } {
    const rows = this.db
      .prepare('SELECT holder, usd FROM api_credit_spend WHERE (day = ? OR (settled = 0 AND at > ?)) AND rowid <> ?')
      .all(day, new Date(Date.now() - JOB_ENDED_MS).toISOString(), but) as {
      holder: number | null;
      usd: number;
    }[];
    let settled = 0;
    let held = 0;
    for (const r of rows)
      if (r.holder !== null && this.alive(Number(r.holder))) held += Number(r.usd);
      else settled += Number(r.usd);
    return { settled: round(settled), held: round(held) };
  }
  /** B-439-T05: recorded spend written after `asOf` (UTC ISO); every row without one (rows before `at` count then too). */
  spentSince(asOf?: string): number {
    const row = (
      asOf
        ? this.db.prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM api_credit_spend WHERE at > ?').get(asOf)
        : this.db.prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM api_credit_spend').get()
    ) as { usd: number };
    return round(Number(row.usd));
  }
  /** What counts against the day cap: every row of the day. */
  spentOn(day: string): number {
    const { settled, held } = this.usedOn(day);
    return round(settled + held);
  }
}

/** No request of a job runs this long after its reservation: a job ends after 30 minutes (CODING_JOB_TIMEOUT_MS). */
const JOB_ENDED_MS = 60 * 60_000;

const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** F-268-T05: when the day's credit has room for a whole job: null when it has now, else the next local midnight. */
export function creditBackAt(spend: ApiCreditSpend, caps: ApiCreditCaps, now: Date, timeZone: string): string | null {
  const today = localDay(now.toISOString(), timeZone);
  if (round(caps.dayUsd - spend.spentOn(today)) >= caps.jobUsd) return null;
  return localDayTimeToUtc(addDaysToDayKey(today, 1), '00:00', timeZone).toISOString();
}

function pidAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: the process exists under another user. A pid reused by another process keeps its row held, not settled:
    // the cap counts it either way.
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** F-223-T03: the least budget worth starting a lane job with: min(jobUsd, $0.50). */
export const laneFloor = (jobUsd: number) => Math.min(jobUsd, 0.5);

/** The API-credit proxy as the runner uses it (tests pass a fake). */
export interface ApiCredit {
  key: () => string | undefined;
  grant: (budgetUsd: number, day?: CreditDay) => Promise<CreditGrant>;
}

export interface ClaudeSdkRunnerOptions {
  credit: ApiCredit;
  model?: string;
  caps: ApiCreditCaps;
  spend: ApiCreditSpend;
  /** The owner's local day, YYYY-MM-DD. */
  today: () => string;
  timeoutMs: number;
  /** F-223-T03: a lane job: its reservation names the lane and its budget stays inside the lane's cap. */
  lane?: { id: string; capUsd: number };
  /** F-213-T06: a queue job whose queue has a total dollar cap: its runs together stay inside it. */
  queue?: { id: number; capUsd: number; since?: string };
  env?: NodeJS.ProcessEnv;
  /** B-437-T01: a queue job's MCP server (`nerv mcp-queue --queue N`), as the claude runner gets it: only it, only its tools. */
  queueMcp?: QueueMcpServer;
  /** Tests pass a fake SDK. */
  query?: SdkQuery;
}

/** How long a job that ended without a result waits for its last requests to be counted. */
const IDLE_WAIT_MS = 15_000;

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Hides every run of 12 or more characters copied from the key, with or without its prefix. */
export function hideKey(text: string, key: string): string {
  const windows = new Set<string>();
  for (let i = 0; i + 12 <= key.length; i++) windows.add(key.slice(i, i + 12));
  let out = '';
  let at = 0;
  while (at < text.length) {
    if (!windows.has(text.slice(at, at + 12))) {
      out += text[at++];
      continue;
    }
    let end = at + 12;
    while (end < text.length && key.includes(text.slice(at, end + 1))) end++;
    out += '[redacted]';
    at = end;
  }
  return out;
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);

/** The real path of `path`'s nearest existing ancestor and the rest of it: a symbolic link cannot lead elsewhere. */
function realish(path: string): string {
  let head = path;
  let rest = '';
  while (!existsSync(head) && dirname(head) !== head) {
    rest = rest ? `${head.slice(dirname(head).length + 1)}/${rest}` : head.slice(dirname(head).length + 1);
    head = dirname(head);
  }
  return resolve(realpathSync(head), rest);
}

/** An edit tool's file is inside the worktree, links resolved. */
function insideWorktree(worktree: string, input: Record<string, unknown>): boolean {
  const file = input.file_path ?? input.notebook_path;
  if (typeof file !== 'string' || !file) return false;
  try {
    const rel = relative(realish(resolve(worktree)), realish(resolve(worktree, file)));
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}
const tail = (s: string, n = 600) => (s.length > n ? '…' + s.slice(-n) : s);

export function createClaudeSdkRunner(
  options: ClaudeSdkRunnerOptions,
  platform: NodeJS.Platform = process.platform,
): CodingJobAgentRunner {
  const model = options.model ?? SDK_MODELS[0];
  if (!(SDK_MODELS as readonly string[]).includes(model))
    throw new Error(`A claude-sdk job runs on Sonnet or Haiku: ${SDK_MODELS.join(' or ')}.`);
  // B-556: as the other agents (src/coding-agents.ts), whose commands have no sandbox there; a test's stand-in runs none.
  const windows = platform === 'win32' && !options.query ? NO_CODING_ON_WINDOWS : undefined;
  const query = options.query ?? (sdkQuery as SdkQuery);
  /** The day cap and the lane cap: a refusal in words, or what is left of each. */
  const room = (): { refused: string; day?: true } | { day: string; left: number; laneLeft: number } => {
    const day = options.today();
    const used = options.spend.usedOn(day);
    const left = round(options.caps.dayUsd - used.settled - used.held);
    if (left <= 0)
      return {
        day: true,
        refused:
          `Not started: the daily API-credit cap of ${usd(options.caps.dayUsd)} is reached ` +
          `(${usd(used.settled)} spent today, ${usd(used.held)} held by running jobs).`,
      };
    const lane = options.lane;
    const laneUsed = lane ? options.spend.laneUsed(lane.id) : 0;
    const laneLeft = lane ? round(lane.capUsd - laneUsed) : Infinity;
    // F-223-T03: a lane job starts only with at least the floor left in its lane.
    if (lane && laneLeft < laneFloor(options.caps.jobUsd))
      return {
        refused: `Not started: lane ${lane.id} reached its cap of ${usd(lane.capUsd)} (${usd(laneUsed)} used).`,
      };
    // F-213-T06: the same floor for a queue with a total cap; a running step keeps the budget it was given.
    const q = options.queue;
    const queueUsed = q ? options.spend.queueUsed(q.id, q.since) : 0;
    const queueLeft = q ? round(q.capUsd - queueUsed) : Infinity;
    if (q && queueLeft < laneFloor(options.caps.jobUsd))
      return {
        refused: `Not started: ${queueName(q.id)} reached its cap of ${usd(q.capUsd)} (${usd(queueUsed)} used).`,
      };
    return { day, left, laneLeft: Math.min(laneLeft, queueLeft) };
  };
  const run: CodingJobAgentRunner = async (worktree, prompt, signal, onOutput, onMessage) => {
    if (windows) throw new Error(windows);
    const key = options.credit.key();
    if (!key) throw new Error('setup: no API-credit key: run nerv job key (it asks for the key without showing it)');
    const lane = options.lane;
    // Asked again here: a job started meanwhile may have taken what was left since refusal() was asked. Reserved before
    // the run, so a job started meanwhile sees it; settled to the cost when the result arrives.
    const start = options.spend.atomically(() => {
      const r = room();
      if ('refused' in r) return r;
      const budget = Math.min(options.caps.jobUsd, r.left, r.laneLeft);
      const id = options.spend.reserve(r.day, budget, lane?.id, options.queue?.id);
      return { day: r.day, budget, id, short: r.left <= r.laneLeft ? ('day' as const) : ('cap' as const) };
    });
    if ('refused' in start)
      return {
        notStarted: true,
        testPassed: false,
        testSummary: start.refused,
        tokens: 0,
        costUsd: 0,
        ...(start.day ? { cut: 'day' } : {}),
      };
    const { budget } = start;
    /** F-268-T05: what keeps the budget under the job's own cap: the day's credit, or a lane's or queue's cap. */
    let { short } = start;
    /** Why the day had no room for the last request it refused. */
    let dayFull: string | undefined;
    /** The job's row, and what the job had spent when it began: a job over midnight has one for each day. */
    let row = { id: start.id, day: start.day, spentUsd: 0, countedUsd: 0 };
    let total = budget;
    let ended = false;
    const settle = (costUsd: number) => {
      ended = true;
      options.spend.settle(row.id, round(costUsd - row.countedUsd));
    };
    const leaveUnsettled = (costUsd: number) => {
      ended = true;
      options.spend.leaveUnsettled(row.id, round(costUsd - row.countedUsd));
    };
    /** What the job had spent when its new day began, until that day is saved. */
    let midnight: { spentUsd: number; countedUsd: number } | undefined;
    /** B-603: what a request costs counts on the day it ends, so after midnight the rest of the budget moves to today. */
    const onDay: CreditDay = ({ spentUsd, countedUsd, heldUsd, needUsd }) => {
      const today = options.today();
      if (ended || today === row.day) return { budgetUsd: total };
      const at = (midnight ??= { spentUsd, countedUsd });
      const moved = options.spend.atomically(() => {
        const used = options.spend.usedOn(today, row.id);
        const left = round(options.caps.dayUsd - used.settled - used.held);
        const least = spentUsd - at.spentUsd + heldUsd + needUsd;
        if (needUsd && left < least)
          return {
            refused:
              `it may cost up to ${usd(needUsd)}, and the daily API-credit cap of ${usd(options.caps.dayUsd)} has no ` +
              `room for it (${usd(used.settled)} spent today, ${usd(used.held)} held by other running jobs).`,
          };
        const hold = round(Math.max(least, Math.min(total - at.spentUsd, left)));
        const [spent, counted] = [round(at.spentUsd - row.spentUsd), round(at.countedUsd - row.countedUsd)];
        if (spent > counted) options.spend.leaveUnsettled(row.id, counted, spent);
        else options.spend.settle(row.id, counted);
        if (left < total - at.spentUsd) short = 'day';
        return { hold, id: options.spend.reserve(today, hold, lane?.id, options.queue?.id) };
      });
      if (moved.refused !== undefined) return { refused: (dayFull = moved.refused) };
      // Only once it is saved: a failed commit (a full disk) leaves the old row, and the next request tries again.
      row = { id: moved.id, day: today, ...at };
      total = at.spentUsd + moved.hold;
      midnight = undefined;
      return { budgetUsd: total };
    };
    let grant: CreditGrant;
    try {
      grant = await options.credit.grant(budget, onDay);
    } catch (err) {
      settle(0);
      throw err;
    }
    // The key and the job's token are hidden from everything the job shows, whatever the agent prints.
    const hide = (text: string) => redactOutput(hideKey(hideKey(text, key), grant.token));
    const split = new SplitSecrets();
    const abortController = new AbortController();
    let stopped: string | null = null;
    const stop = (why: string) => {
      stopped ??= why;
      abortController.abort();
    };
    const timer = setTimeout(() => stop(`timed out after ${options.timeoutMs} ms`), options.timeoutMs);
    const onAbort = () => stop('cancelled');
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    const env = options.env ?? process.env;
    /** No request more; whether those still running were counted in time. */
    const lastRequests = () => {
      grant.revoke();
      return Promise.race([
        grant.idle().then(() => true),
        new Promise<false>((done) => setTimeout(() => done(false), IDLE_WAIT_MS).unref()),
      ]);
    };
    /** B-603: the job ended because a request did not fit in what was left. */
    const stoppedByRefusal = () => {
      const { tokens, costUsd, refused } = grant.usage();
      if (!refused) return undefined;
      return {
        testPassed: false,
        testSummary: `Stopped: a request was not sent, because ${refused.why}`,
        tokens,
        costUsd,
        // B-582: only the job's own limit, as below. A request that cannot be priced or saved is neither's.
        ...(refused.byJob
          ? total === options.caps.jobUsd
            ? { reachedLimit: true as const }
            : { cut: short }
          : refused.why === dayFull
            ? { cut: 'day' as const }
            : {}),
      };
    };
    /**
     * B-387 on B-383's ledger: a run with no result settles to what the proxy counted once its requests still in flight
     * are counted, and its summary says so; if they do not end in time, or a reply was cut before its end (its output is
     * not counted), the reservation stays unsettled (`unsettledUsd`, B-383).
     */
    const endWithoutResult = async () => {
      const idle = await lastRequests();
      const { tokens, costUsd, cut } = grant.usage();
      // B-387 review: a reply cut mid-stream counted its input, not the output it streamed: the count is no cost.
      if (idle && !cut) {
        settle(costUsd);
        return {
          tokens,
          costUsd,
          note: `. API credit: ${usd(costUsd)} counted by the proxy; the reservation settled to it`,
        };
      }
      leaveUnsettled(costUsd);
      return { tokens, costUsd, note: '', unsettledUsd: Math.max(budget, costUsd) };
    };
    try {
      let result: Extract<SDKMessage, { type: 'result' }> | undefined;
      for await (const message of query({
        prompt,
        options: {
          cwd: worktree,
          model,
          // Only what the agent needs to find its tools, the proxy's address and the job's token; never the key, never
          // NERV's own secrets. The scrub makes the CLI strip the token from the environment of its Bash, hooks and MCP
          // servers, and runs it in the default mode whatever is asked. No telemetry or other calls past the proxy.
          env: {
            ...scrubAgentEnv(gitCommandEnv(env, toolDirs(env.HOME))),
            // B-392: the job's git writes its objects in a folder of its own.
            ...jobGitEnv(worktree),
            ANTHROPIC_BASE_URL: grant.baseUrl,
            ANTHROPIC_API_KEY: grant.token,
            CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
            CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(answerLimit(model, budget)),
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          },
          // The boundary: read, edit and run commands in the worktree; no web, no subagents.
          tools: [...JOB_TOOLS],
          ...(options.queueMcp ? { mcpServers: { [QUEUE_MCP]: { type: 'stdio' as const, ...options.queueMcp } } } : {}),
          // B-614: as `claude -p`: no other server is started, whoever names it. JOB_TOOLS has no EnterWorktree.
          strictMcpConfig: true,
          permissionMode: 'default',
          // As `claude -p --permission-mode acceptEdits`: edits inside the worktree run; a call the owner's allow rules
          // do not already allow is denied. B-375: a Bash call is decided by the job command list alone, in the hook
          // below, before any allow rule; here it gets the same answer.
          canUseTool: async (toolName, input) => {
            if (EDIT_TOOLS.has(toolName) && insideWorktree(worktree, input))
              return { behavior: 'allow', updatedInput: input };
            if (options.queueMcp && toolName.startsWith(`mcp__${QUEUE_MCP}__`))
              return { behavior: 'allow', updatedInput: input };
            if (toolName === 'Bash') {
              const v = jobCommandVerdict(String(input.command ?? ''), worktree);
              if (v.ok) return { behavior: 'allow', updatedInput: input };
              return { behavior: 'deny', message: v.why };
            }
            return { behavior: 'deny', message: `${toolName} is not allowed in a NERV job.` };
          },
          hooks: {
            PreToolUse: [
              {
                matcher: 'Bash',
                onFailure: 'block',
                hooks: [
                  async (input) =>
                    jobHookOutput(
                      ((input as { tool_input?: { command?: unknown } }).tool_input ?? {}).command,
                      worktree,
                    ),
                ],
              },
              {
                // B-377: Read, Glob and Grep stay inside the worktree, whatever allow rules exist.
                matcher: READ_TOOLS.join('|'),
                onFailure: 'block',
                hooks: [
                  async (input) => {
                    const i = input as { tool_name?: unknown; tool_input?: unknown };
                    return jobReadHookOutput(i.tool_name, i.tool_input, worktree);
                  },
                ],
              },
            ],
          },
          // B-375: the code a command runs (tests and scripts the agent wrote) is confined as well.
          sandbox: jobSandbox(worktree, env),
          // B-385: no settings file: neither the repository's hooks, MCP servers and allow rules nor the owner's own
          // (their hooks ran in the job session and one failed it). The rules a job needs are the options above.
          settingSources: [],
          systemPrompt: { type: 'preset', preset: 'claude_code', append: jobSystemRules(worktree) },
          maxBudgetUsd: budget,
          abortController,
        },
      })) {
        onMessage?.(message);
        if (message.type === 'assistant')
          for (const block of message.message.content)
            if (block.type === 'text') {
              // Read with or without a listener: the end result repeats the last message (F-216-T22).
              const shown = split.next(block.text);
              onOutput?.(hide(shown) + '\n');
            }
        if (message.type === 'result') result = message;
      }
      if (stopped) throw new Error(stopped);
      if (!result) {
        const { note, ...spend } = await endWithoutResult();
        return { testPassed: false, testSummary: `claude-sdk ended without a result${note}.`, ...spend };
      }
      const idle = await lastRequests();
      // The proxy's count of what the API reported, not the SDK's estimate.
      const { tokens, costUsd, cut } = grant.usage();
      // B-408: a reply cut earlier in the job (and retried by the SDK) counted its input, not the output it streamed:
      // the reservation stays (or the count, if more), the count beside it, as without a result.
      if (cut || !idle) leaveUnsettled(costUsd);
      else settle(costUsd);
      const refusal = result.is_error ? stoppedByRefusal() : undefined;
      if (refusal) return refusal;
      if (result.subtype === 'error_max_budget_usd')
        return {
          testPassed: false,
          testSummary: `Stopped: the job reached its API-credit cap of ${usd(budget)} (spent ${usd(costUsd)}).`,
          tokens,
          costUsd,
          // B-582: only the job's own limit; a budget cut by the day, a lane or a queue says nothing about the job.
          ...(budget === options.caps.jobUsd ? { reachedLimit: true } : { cut: short }),
        };
      const text =
        result.subtype === 'success' ? result.result : `claude-sdk ${result.subtype}: ${result.errors.join('; ')}`;
      const report = hide(split.final(text));
      return { testPassed: !result.is_error, testSummary: tail(report), report, tokens, costUsd };
    } catch (err) {
      // B-383: what the proxy counted travels with the failure, so the job's detail shows it.
      const { note, ...spend } = await endWithoutResult();
      const refusal = stopped ? undefined : stoppedByRefusal();
      if (refusal) return { ...refusal, ...spend };
      if (stopped) throw new CodingAgentError(`claude-sdk ${stopped}${note}`, spend);
      throw new CodingAgentError(
        hide(`claude-sdk could not run: ${err instanceof Error ? err.message : String(err)}`) + note,
        spend,
      );
    } finally {
      grant.revoke();
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  };
  // B-387-T02: asked before the job's worktree is made, so a refused job leaves none.
  run.refusal = () => {
    if (windows) return windows;
    const r = room();
    return 'refused' in r ? r.refused : undefined;
  };
  run.outOfDayCredit = () => {
    const r = room();
    return 'refused' in r && r.day === true;
  };
  return run;
}
