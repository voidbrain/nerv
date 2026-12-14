import type { DatabaseSync } from 'node:sqlite';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { query as sdkQuery, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { scrubAgentEnv } from './coding-agents.ts';
import { gitCommandEnv, toolDirs, type CodingJobAgentRunner } from './coding-job.ts';
import { redactOutput } from './coding-job-output.ts';
import { JOB_RULES, jobCommandVerdict, jobHookOutput, jobSandbox } from './job-commands.ts';
import { readSeatKey, seatKeyPath, writeSeatKey, type ApiCreditCaps } from './config.ts';
import type { CreditGrant } from './api-credit-proxy.ts';

/**
 * F-213-T02: a coding job on the Claude Agent SDK, billed to the owner's Console API credit (the credit does not cover
 * the Claude Code CLI, it does cover the Agent SDK; found 2026-12-13). The key stays in NERV's process: the job reaches
 * the API through the API-credit proxy with a token of its own (src/api-credit-proxy.ts). A per-job and a per-day cost
 * cap stop the job, with the reason in words.
 */

/** The models a job on the API credit may use: Sonnet for most steps, Haiku for mechanical ones. */
export const SDK_MODELS = ['claude-sonnet-5-5', 'claude-haiku-5-5'] as const;
/** The Claude runner's boundary: read, edit and run commands in the worktree; no web, no subagents. */
export const SDK_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash'];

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
export function apiCreditKeyStatus(home: string): string {
  return `API-credit key: ${existsSync(seatKeyPath(home, KEY_ID)) ? 'set' : 'not set'}`;
}

/**
 * Each API-credit job's cost by the owner's local day, for the day cap. A job holds a reservation of its budget while it
 * runs and settles it to the proxy's count of its real usage on every end: a result, a cancel, a timeout or an error
 * (B-387). The cap counts settled spend plus the reservations of jobs still running; a reservation left by a process
 * that is gone counts as spent in full.
 */
export class ApiCreditSpend {
  private readonly db: DatabaseSync;
  private readonly alive: (pid: number) => boolean;
  constructor(db: DatabaseSync, alive: (pid: number) => boolean = pidAlive) {
    this.db = db;
    this.alive = alive;
    db.exec('CREATE TABLE IF NOT EXISTS api_credit_spend(day TEXT NOT NULL, usd REAL NOT NULL)');
    const columns = (db.prepare('PRAGMA table_info(api_credit_spend)').all() as { name: string }[]).map((c) => c.name);
    // B-387: rows from before held the reservation as spend; they stay settled.
    if (!columns.includes('holder'))
      try {
        db.exec('ALTER TABLE api_credit_spend ADD COLUMN holder INTEGER');
      } catch (e) {
        // Another process added it meanwhile.
        if (!/duplicate column/i.test(String(e))) throw e;
      }
    // F-223-T03: a lane job's row names its lane, so the lane's cap counts it.
    if (!columns.includes('lane_id'))
      try {
        db.exec('ALTER TABLE api_credit_spend ADD COLUMN lane_id TEXT');
      } catch (e) {
        if (!/duplicate column/i.test(String(e))) throw e;
      }
  }
  /** Settled spend (a cost already known). */
  add(day: string, usd: number): number {
    return Number(this.db.prepare('INSERT INTO api_credit_spend(day, usd) VALUES(?, ?)').run(day, usd).lastInsertRowid);
  }
  /** A running job's reservation, held by this process until it settles. */
  reserve(day: string, usd: number, laneId?: string): number {
    return Number(
      this.db
        .prepare('INSERT INTO api_credit_spend(day, usd, holder, lane_id) VALUES(?, ?, ?, ?)')
        .run(day, usd, process.pid, laneId ?? null).lastInsertRowid,
    );
  }
  /** F-223-T03: a lane's spend over all days: settled cost plus held reservations, each counted in full. */
  laneUsed(laneId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM api_credit_spend WHERE lane_id = ?')
      .get(laneId) as { usd: number };
    return round(Number(row.usd));
  }
  settle(id: number, usd: number): void {
    this.db.prepare('UPDATE api_credit_spend SET usd = ?, holder = NULL WHERE rowid = ?').run(usd, id);
  }
  /**
   * The day's settled spend, and the reservations of jobs still running. A reservation whose process is gone (a crash
   * or restart mid-job: every end in a running process settles) has no known usage, so it counts as spent in full.
   */
  usedOn(day: string): { settled: number; held: number } {
    const rows = this.db.prepare('SELECT holder, usd FROM api_credit_spend WHERE day = ?').all(day) as {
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
  /** What counts against the day cap: settled spend plus live reservations. */
  spentOn(day: string): number {
    const { settled, held } = this.usedOn(day);
    return round(settled + held);
  }
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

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
  grant: (budgetUsd: number) => Promise<CreditGrant>;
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
  env?: NodeJS.ProcessEnv;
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

export function createClaudeSdkRunner(options: ClaudeSdkRunnerOptions): CodingJobAgentRunner {
  const model = options.model ?? SDK_MODELS[0];
  if (!(SDK_MODELS as readonly string[]).includes(model))
    throw new Error(`A claude-sdk job runs on Sonnet or Haiku: ${SDK_MODELS.join(' or ')}.`);
  const query = options.query ?? (sdkQuery as SdkQuery);
  /** The day cap and the lane cap: a refusal in words, or what is left of each. */
  const room = (): { refused: string } | { day: string; left: number; laneLeft: number } => {
    const day = options.today();
    const used = options.spend.usedOn(day);
    const left = round(options.caps.dayUsd - used.settled - used.held);
    if (left <= 0)
      return {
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
    return { day, left, laneLeft };
  };
  const run: CodingJobAgentRunner = async (worktree, prompt, signal, onOutput) => {
    const key = options.credit.key();
    if (!key) throw new Error('setup: no API-credit key: run nerv job key (it asks for the key without showing it)');
    // Asked again here: a job started meanwhile may have taken what was left since refusal() was asked.
    const r = room();
    if ('refused' in r) return { notStarted: true, testPassed: false, testSummary: r.refused, tokens: 0, costUsd: 0 };
    const { day, left, laneLeft } = r;
    const lane = options.lane;
    const budget = Math.min(options.caps.jobUsd, left, laneLeft);
    // Reserved before the run, so a job started meanwhile sees it; settled to the cost when the result arrives.
    const reservation = options.spend.reserve(day, budget, lane?.id);
    let grant: CreditGrant;
    try {
      grant = await options.credit.grant(budget);
    } catch (err) {
      options.spend.settle(reservation, 0);
      throw err;
    }
    // The key and the job's token are hidden from everything the job shows, whatever the agent prints.
    const hide = (text: string) => redactOutput(hideKey(hideKey(text, key), grant.token));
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
    let settled = false;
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
            ANTHROPIC_BASE_URL: grant.baseUrl,
            ANTHROPIC_API_KEY: grant.token,
            CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          },
          tools: SDK_TOOLS,
          permissionMode: 'default',
          // As `claude -p --permission-mode acceptEdits`: edits inside the worktree run; a call the owner's allow rules
          // do not already allow is denied. B-375: a Bash call is decided by the job command list alone, in the hook
          // below, before any allow rule; here it gets the same answer.
          canUseTool: async (toolName, input) => {
            if (EDIT_TOOLS.has(toolName) && insideWorktree(worktree, input))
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
            ],
          },
          // B-375: the code a command runs (tests and scripts the agent wrote) is confined as well.
          sandbox: jobSandbox(worktree, env),
          // B-385: no settings file: neither the repository's hooks, MCP servers and allow rules nor the owner's own
          // (their hooks ran in the job session and one failed it). The rules a job needs are the options above.
          settingSources: [],
          systemPrompt: { type: 'preset', preset: 'claude_code', append: JOB_RULES },
          maxBudgetUsd: budget,
          abortController,
        },
      })) {
        if (message.type === 'assistant')
          for (const block of message.message.content) if (block.type === 'text') onOutput?.(hide(block.text) + '\n');
        if (message.type === 'result') result = message;
      }
      if (stopped) throw new Error(stopped);
      if (!result)
        return { testPassed: false, testSummary: 'claude-sdk ended without a result.', tokens: 0, costUsd: 0 };
      // The proxy's count of what the API reported, not the SDK's estimate.
      const { tokens, costUsd } = grant.usage();
      options.spend.settle(reservation, costUsd);
      settled = true;
      if (result.subtype === 'error_max_budget_usd')
        return {
          testPassed: false,
          testSummary: `Stopped: the job reached its API-credit cap of ${usd(budget)} (spent ${usd(costUsd)}).`,
          tokens,
          costUsd,
        };
      const text =
        result.subtype === 'success' ? result.result : `claude-sdk ${result.subtype}: ${result.errors.join('; ')}`;
      return { testPassed: !result.is_error, testSummary: tail(hide(text)), tokens, costUsd };
    } catch (err) {
      if (stopped) throw new Error(`claude-sdk ${stopped}`);
      throw new Error(hide(`claude-sdk could not run: ${err instanceof Error ? err.message : String(err)}`));
    } finally {
      grant.revoke();
      // B-387: without a result (cancel, timeout, error) the reservation settles to what the proxy counted, once the
      // requests still in flight are counted; if they do not end in time, the whole reservation stays spent.
      if (!settled) {
        const idle = await Promise.race([
          grant.idle().then(() => true),
          new Promise<false>((done) => setTimeout(() => done(false), IDLE_WAIT_MS).unref()),
        ]);
        const counted = grant.usage().costUsd;
        options.spend.settle(reservation, idle ? counted : Math.max(budget, counted));
      }
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  };
  // B-387-T02: asked before the job's worktree is made, so a refused job leaves none.
  run.refusal = () => {
    const r = room();
    return 'refused' in r ? r.refused : undefined;
  };
  return run;
}
