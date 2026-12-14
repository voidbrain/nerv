import { spawn } from 'node:child_process';
import { gitCommandEnv, toolDirs, type CodingJobAgentRunner } from './coding-job.ts';
import type { AgentUsage } from './coding-usage.ts';
import { JOB_RULES, jobCliSettings } from './job-commands.ts';

/**
 * F-090-T06: headless coding agent adapters (docs/decisions/coding-jobs.md). Each adapter builds the agent's exact
 * command line, runs it in the job's worktree with an allowlisted environment, a wall-clock limit and cancel, and
 * reads the result back. The agents use the owner's own command-line logins; no permission-bypass flag is ever built.
 */
export type CodingAgentKind = 'claude' | 'codex' | 'opencode';
/** F-213-T02: the agents a coding job may name; `claude-sdk` runs on the Agent SDK and the API credit. */
export const CODING_AGENTS = ['claude', 'claude-sdk', 'codex', 'opencode'] as const;
export type CodingJobAgent = (typeof CODING_AGENTS)[number];
export const isCodingAgent = (name: string): name is CodingJobAgent =>
  (CODING_AGENTS as readonly string[]).includes(name);

export interface AgentCommandInput {
  prompt: string;
  worktree: string;
  model?: string;
  maxBudgetUsd?: number;
}

export interface AgentResult {
  ok: boolean;
  text: string;
  tokens: number;
  /** null when the agent does not report a cost (Codex). */
  costUsd: number | null;
  sessionId: string | null;
  /** F-090-T14: the agent stopped at its usage or session limit; when it resets (epoch ms). */
  limitResetAt?: number;
  /** F-166-T27: each usage delta the agent reported (Claude one, Codex one per turn); empty when it reported none. */
  usage: AgentUsage[];
}

/** F-090-T14: a Claude usage or session limit in an agent's text, with its reset time when the text gives one. */
export function limitResetOf(text: string): number | undefined {
  const at = /usage limit reached\|(\d{9,11})/i.exec(text);
  if (at) return Number(at[1]) * 1000;
  return /\b(usage|session) limit\b/i.test(text) ? Date.now() + 5 * 3_600_000 : undefined;
}

const DEFAULT_BIN: Record<CodingAgentKind, string> = { claude: 'claude', codex: 'codex', opencode: 'opencode' };

export function buildAgentCommand(kind: CodingAgentKind, input: AgentCommandInput): { file: string; args: string[] } {
  const file = DEFAULT_BIN[kind];
  if (kind === 'claude') {
    // B-385: no settings file, neither the worktree's nor the owner's; B-375: the job command check and sandbox as
    // settings, and the job rules (who commits, which commands run) with the system prompt.
    const args = ['-p', input.prompt, '--output-format', 'json', '--permission-mode', 'acceptEdits'];
    args.push(
      // As the Agent SDK passes an empty list.
      '--setting-sources=',
      '--settings',
      jobCliSettings(input.worktree),
      '--append-system-prompt',
      JOB_RULES,
    );
    if (input.maxBudgetUsd !== undefined) args.push('--max-budget-usd', String(input.maxBudgetUsd));
    if (input.model) args.push('--model', input.model);
    return { file, args };
  }
  if (kind === 'codex') {
    const args = ['exec', '--json', '-C', input.worktree, '--sandbox', 'workspace-write'];
    if (input.model) args.push('-m', input.model);
    args.push(input.prompt);
    return { file, args };
  }
  if (!input.model) throw new Error('OpenCode needs a local model, for example qwen3-coder:30b.');
  return { file, args: ['run', '--model', `ollama/${input.model}`, input.prompt] };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const known = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);

/** F-166-T27: Claude's usage object (CLI result, Agent SDK result) as one delta, input with its cache counts. */
export function claudeUsage(raw: unknown): AgentUsage[] {
  const u = (raw ?? {}) as Record<string, unknown>;
  const [input, read, write] = [
    known(u.input_tokens),
    known(u.cache_read_input_tokens),
    known(u.cache_creation_input_tokens),
  ];
  if (input === null && known(u.output_tokens) === null) return [];
  return [
    {
      inputTokens: input === null ? null : input + (read ?? 0) + (write ?? 0),
      outputTokens: known(u.output_tokens),
      cacheReadTokens: read,
      cacheWriteTokens: write,
      reasoningTokens: null,
    },
  ];
}

export function parseAgentOutput(kind: CodingAgentKind, stdout: string): AgentResult {
  if (kind === 'claude') {
    const j = JSON.parse(stdout.trim()) as Record<string, unknown>;
    const usage = (j.usage ?? {}) as Record<string, unknown>;
    const tokens =
      num(usage.input_tokens) +
      num(usage.output_tokens) +
      num(usage.cache_read_input_tokens) +
      num(usage.cache_creation_input_tokens);
    return {
      ok: j.is_error !== true,
      text: typeof j.result === 'string' ? j.result : '',
      tokens,
      costUsd: typeof j.total_cost_usd === 'number' ? j.total_cost_usd : null,
      sessionId: typeof j.session_id === 'string' ? j.session_id : null,
      usage: claudeUsage(j.usage),
      ...(j.is_error === true && typeof j.result === 'string' && limitResetOf(j.result) !== undefined
        ? { limitResetAt: limitResetOf(j.result)! }
        : {}),
    };
  }
  if (kind === 'codex') {
    let text = '';
    let tokens = 0;
    const turns: AgentUsage[] = [];
    for (const line of stdout.split('\n')) {
      let event: Record<string, unknown>;
      try {
        event = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const item = (event.item ?? {}) as Record<string, unknown>;
      if (event.type === 'item.completed' && item.type === 'agent_message' && typeof item.text === 'string')
        text = item.text;
      if (event.type === 'turn.completed') {
        const usage = (event.usage ?? {}) as Record<string, unknown>;
        tokens += num(usage.input_tokens) + num(usage.output_tokens);
        turns.push({
          inputTokens: known(usage.input_tokens),
          outputTokens: known(usage.output_tokens),
          cacheReadTokens: known(usage.cached_input_tokens),
          cacheWriteTokens: null,
          reasoningTokens: known(usage.reasoning_output_tokens),
        });
      }
    }
    return { ok: true, text, tokens, costUsd: null, sessionId: null, usage: turns };
  }
  return { ok: true, text: stdout.trim(), tokens: 0, costUsd: 0, sessionId: null, usage: [] };
}

const ENV_ALLOWLIST = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'USER', 'SHELL'];

/** Only the variables an agent needs to find its own login and tools; NERV's secrets and tokens never pass. */
export function scrubAgentEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ENV_ALLOWLIST) if (typeof env[key] === 'string') out[key] = env[key];
  return out;
}

export interface AgentRunnerOptions {
  bin?: string;
  model?: string;
  maxBudgetUsd?: number;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  /** B-199: folders searched after PATH; default the known tool folders of the environment's HOME. */
  toolDirs?: readonly string[];
}

const tail = (s: string, n = 600) => (s.length > n ? '…' + s.slice(-n) : s);

export function createAgentRunner(
  kind: CodingAgentKind,
  options: AgentRunnerOptions,
  platform: NodeJS.Platform = process.platform,
): CodingJobAgentRunner {
  return (worktree, prompt, signal, onOutput) =>
    new Promise((resolve, reject) => {
      // Agents are stopped as a process group, which Windows does not have; coding jobs run on macOS and Linux bases.
      if (platform === 'win32')
        return reject(new Error('setup: coding jobs run on macOS and Linux bases, not Windows'));
      const command = buildAgentCommand(kind, {
        prompt,
        worktree,
        ...(options.model ? { model: options.model } : {}),
        ...(options.maxBudgetUsd !== undefined ? { maxBudgetUsd: options.maxBudgetUsd } : {}),
      });
      const bin = options.bin ?? command.file;
      const env = options.env ?? process.env;
      const child = spawn(bin, command.args, {
        cwd: worktree,
        // B-199: a service manager's bare PATH gains NERV's node and the known tool folders, so the agent is found.
        env: scrubAgentEnv(gitCommandEnv(env, options.toolDirs ?? toolDirs(env.HOME))),
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let stopped: string | null = null;
      child.stdout.on('data', (d: Buffer) => {
        stdout += d.toString();
        onOutput?.(d.toString());
      });
      child.stderr.on('data', (d: Buffer) => {
        stderr = tail(stderr + d.toString(), 4000);
        onOutput?.(d.toString());
      });
      const stop = (why: string) => {
        if (stopped) return;
        stopped = why;
        try {
          if (child.pid) process.kill(-child.pid, 'SIGTERM');
        } catch {
          /* already gone */
        }
      };
      const timer = setTimeout(() => stop(`timed out after ${options.timeoutMs} ms`), options.timeoutMs);
      const onAbort = () => stop('cancelled');
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      };
      child.on('error', (err: NodeJS.ErrnoException) => {
        done();
        reject(
          err.code === 'ENOENT'
            ? new Error(`setup: ${kind} is not installed or not on PATH (${bin})`)
            : new Error(`setup: ${kind} could not start: ${err.message}`),
        );
      });
      child.on('close', (code) => {
        done();
        if (stopped) return reject(new Error(`${kind} ${stopped}`));
        // F-090-T14: Claude ends a limited run with an error code and its JSON; the limit is read before the code.
        if (kind === 'claude' && code !== 0) {
          try {
            const r = parseAgentOutput(kind, stdout);
            if (r.limitResetAt !== undefined && r.sessionId)
              return resolve({
                testPassed: false,
                testSummary: tail(r.text),
                tokens: r.tokens,
                costUsd: r.costUsd ?? 0,
                usage: r.usage,
                limit: { sessionId: r.sessionId, resetAt: r.limitResetAt },
              });
          } catch {
            /* not JSON: reported by the exit code below */
          }
        }
        if (code !== 0) {
          return resolve({
            testPassed: false,
            testSummary: `${kind} exit ${code}: ${tail((stdout || stderr).trim())}`,
            tokens: 0,
            costUsd: 0,
          });
        }
        try {
          const result = parseAgentOutput(kind, stdout);
          resolve({
            testPassed: result.ok,
            testSummary: tail(result.text),
            tokens: result.tokens,
            costUsd: result.costUsd ?? 0,
            usage: result.usage,
            ...(result.limitResetAt !== undefined && result.sessionId
              ? { limit: { sessionId: result.sessionId, resetAt: result.limitResetAt } }
              : {}),
          });
        } catch (err) {
          resolve({
            testPassed: false,
            testSummary: `${kind} output could not be read: ${err instanceof Error ? err.message : String(err)}`,
            tokens: 0,
            costUsd: 0,
          });
        }
      });
    });
}
