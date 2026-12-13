import type { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { query as sdkQuery, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { scrubAgentEnv } from './coding-agents.ts';
import { gitCommandEnv, toolDirs, type CodingJobAgentRunner } from './coding-job.ts';
import { redactOutput } from './coding-job-output.ts';
import { readSeatKey, seatKeyPath, writeSeatKey, type ApiCreditCaps } from './config.ts';

/**
 * F-213-T02: a coding job on the Claude Agent SDK, billed to the owner's Console API credit (the credit does not cover
 * the Claude Code CLI, it does cover the Agent SDK; found 2026-12-13). The key comes from NERV's private key store and
 * reaches only the SDK's environment; a per-job and a per-day cost cap stop the job, with the reason in words.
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
 * Each API-credit job's cost by the owner's local day, for the day cap. A job reserves its whole budget when it starts
 * and settles to its reported cost when it ends; without a result (cancel, timeout, SDK error) the reservation stays.
 */
export class ApiCreditSpend {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS api_credit_spend(day TEXT NOT NULL, usd REAL NOT NULL)');
  }
  add(day: string, usd: number): number {
    return Number(this.db.prepare('INSERT INTO api_credit_spend(day, usd) VALUES(?, ?)').run(day, usd).lastInsertRowid);
  }
  settle(id: number, usd: number): void {
    this.db.prepare('UPDATE api_credit_spend SET usd = ? WHERE rowid = ?').run(usd, id);
  }
  spentOn(day: string): number {
    const row = this.db.prepare('SELECT COALESCE(SUM(usd), 0) AS usd FROM api_credit_spend WHERE day = ?').get(day) as {
      usd: number;
    };
    return Math.round(Number(row.usd) * 1e6) / 1e6;
  }
}

export interface ClaudeSdkRunnerOptions {
  apiKey: () => string | undefined;
  model?: string;
  caps: ApiCreditCaps;
  spend: ApiCreditSpend;
  /** The owner's local day, YYYY-MM-DD. */
  today: () => string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  /** Tests pass a fake SDK. */
  query?: SdkQuery;
}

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

/** An edit tool's file is inside the worktree. */
function insideWorktree(worktree: string, input: Record<string, unknown>): boolean {
  const file = input.file_path ?? input.notebook_path;
  if (typeof file !== 'string' || !file) return false;
  const rel = relative(resolve(worktree), resolve(worktree, file));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}
const tail = (s: string, n = 600) => (s.length > n ? '…' + s.slice(-n) : s);

export function createClaudeSdkRunner(options: ClaudeSdkRunnerOptions): CodingJobAgentRunner {
  const model = options.model ?? SDK_MODELS[0];
  if (!(SDK_MODELS as readonly string[]).includes(model))
    throw new Error(`A claude-sdk job runs on Sonnet or Haiku: ${SDK_MODELS.join(' or ')}.`);
  const query = options.query ?? (sdkQuery as SdkQuery);
  return async (worktree, prompt, signal, onOutput) => {
    const key = options.apiKey();
    if (!key) throw new Error('setup: no API-credit key: run nerv job key (it asks for the key without showing it)');
    // The key is hidden from everything the job shows, whatever the agent prints.
    const hide = (text: string) => redactOutput(hideKey(text, key));
    const day = options.today();
    const spent = options.spend.spentOn(day);
    const left = options.caps.dayUsd - spent;
    if (left <= 0)
      return {
        testPassed: false,
        testSummary: `Not started: the daily API-credit cap of ${usd(options.caps.dayUsd)} is reached (${usd(spent)} spent today).`,
        tokens: 0,
        costUsd: 0,
      };
    const budget = Math.min(options.caps.jobUsd, left);
    // Reserved before the run, so a job started meanwhile sees it; settled to the cost when the result arrives.
    const reservation = options.spend.add(day, budget);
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
    try {
      let result: Extract<SDKMessage, { type: 'result' }> | undefined;
      for await (const message of query({
        prompt,
        options: {
          cwd: worktree,
          model,
          // Only what the agent needs to find its tools, and the key; NERV's own secrets never pass. The scrub makes the
          // CLI strip Anthropic and cloud credentials from the environment of its Bash, hooks and MCP servers, and
          // runs it in the default mode whatever is asked.
          env: {
            ...scrubAgentEnv(gitCommandEnv(env, toolDirs(env.HOME))),
            ANTHROPIC_API_KEY: key,
            CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
          },
          tools: SDK_TOOLS,
          permissionMode: 'default',
          // As `claude -p --permission-mode acceptEdits`: edits inside the worktree run; a call the owner's allow rules
          // do not already allow is denied.
          canUseTool: async (toolName, input) =>
            EDIT_TOOLS.has(toolName) && insideWorktree(worktree, input)
              ? { behavior: 'allow', updatedInput: input }
              : { behavior: 'deny', message: `${toolName} is not allowed in a NERV job.` },
          // The owner's own settings only: the repository's hooks, MCP servers and allow rules are not loaded.
          settingSources: ['user'],
          systemPrompt: { type: 'preset', preset: 'claude_code' },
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
      const costUsd = result.total_cost_usd;
      options.spend.settle(reservation, costUsd);
      let tokens = 0;
      for (const u of Object.values(result.modelUsage ?? {}))
        tokens += u.inputTokens + u.outputTokens + u.cacheReadInputTokens + u.cacheCreationInputTokens;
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
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  };
}
