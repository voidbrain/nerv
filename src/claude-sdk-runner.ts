import type { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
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

/** Each API-credit job's cost by the owner's local day, for the day cap. */
export class ApiCreditSpend {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec('CREATE TABLE IF NOT EXISTS api_credit_spend(day TEXT NOT NULL, usd REAL NOT NULL)');
  }
  add(day: string, usd: number): void {
    if (usd > 0) this.db.prepare('INSERT INTO api_credit_spend(day, usd) VALUES(?, ?)').run(day, usd);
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
    const hide = (text: string) => redactOutput(text.split(key).join('[redacted]'));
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
          // Only what the agent needs to find its tools, and the key; NERV's own secrets never pass.
          env: { ...scrubAgentEnv(gitCommandEnv(env, toolDirs(env.HOME))), ANTHROPIC_API_KEY: key },
          tools: SDK_TOOLS,
          permissionMode: 'acceptEdits',
          // A call the permission mode and the owner's allow rules do not already allow is denied, as in `claude -p`.
          canUseTool: async (toolName) => ({ behavior: 'deny', message: `${toolName} is not allowed in a NERV job.` }),
          settingSources: ['user', 'project', 'local'],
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
      options.spend.add(day, costUsd);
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
