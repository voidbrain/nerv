import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import {
  closeLentFolder,
  findJobProcesses,
  inTempFolder,
  leftOfJob,
  markJob,
  notedStart,
  openLentFolder,
  type JobMark,
} from './agy-leftovers.ts';
import type { AgySandbox } from './agy-program.ts';
import {
  agyChanged,
  agyFile,
  agyJobSettings,
  agySandboxArgs,
  agySelfCheck,
  agyTokens,
  type AgySelfCheckInput,
} from './agy-self-check.ts';
import { JobOutput, redactOutput, SplitSecrets } from './coding-job-output.ts';
import {
  CodingAgentError,
  jobGitDirs,
  lendJobGitFolder,
  NO_CODING_ON_WINDOWS,
  type CodingJobAgentOutput,
  type CodingJobAgentRunner,
  type CodingJobResult,
} from './coding-job.ts';
import { claudeLimit, codexLimitMessage, limitResetOf } from './agent-limits.ts';
import { opencodeStart } from './opencode-sandbox.ts';
import { gitCommandEnv, toolDirs } from './tool-path.ts';
import { pilotTools } from './coding-pilots.ts';
import { toolsOfJob } from './job-tools.ts';
import { JOB_RULES, jobCliSettings, jobGitEnv, jobSystemRules, READ_AGENTS_FIRST } from './job-commands.ts';
import type { AgentUsage } from './coding-usage.ts';
import { claudeMessageUsage } from './job-events.ts';
import { DescendantTracker, endAgent, tiedToJob, type JobTie, type LeftByStop } from './process-tree.ts';

/**
 * F-090-T06: headless coding agent adapters (docs/decisions/coding-jobs.md). Each adapter builds the agent's exact
 * command line, runs it in the job's worktree with an allowlisted environment, a wall-clock limit and cancel, and
 * reads the result back. The agents use the owner's own command-line logins; no permission-bypass flag is ever built.
 */
export type CodingAgentKind = 'claude' | 'codex' | 'opencode' | 'antigravity';
/**
 * F-213-T02: the agents a coding job may name; `claude-sdk` runs on the Agent SDK and the API credit. F-232-T01: the
 * agy adapter (`antigravity`) is not one yet: no job starts on it before the security review of its deny list and
 * sandbox self-check (B-493-T07, B-493-T09).
 */
export const CODING_AGENTS = ['claude', 'claude-sdk', 'codex', 'opencode'] as const;
export type CodingJobAgent = (typeof CODING_AGENTS)[number];
export const isCodingAgent = (name: string): name is CodingJobAgent =>
  (CODING_AGENTS as readonly string[]).includes(name);

/** A local model's name as opencode takes it (e.g. `name:tag`), as long as NERV records one. An Ollama `-cloud` tag runs remotely, where nothing meters it. */
export const isLocalModel = (name: string): boolean =>
  /^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(name) && !/cloud/i.test(name);

export interface AgentCommandInput {
  prompt: string;
  worktree: string;
  model?: string;
  maxBudgetUsd?: number;
  /** F-232-T01: the job's own folders beside its worktree, which agy may write: its Git folder (`lendJobGitFolder`). */
  added?: readonly string[];
  /** B-493-T06: an agy run's `--settings`, the text its self-check ran with; default this user's home folder's. */
  agySettings?: string;
  /** F-185-T20: a queue job's MCP server (`nerv mcp-queue --queue N`), named by its full path past `scrubAgentEnv`. */
  queueMcp?: QueueMcpServer;
  /** B-614: the session a claude job goes on with after its usage limit. */
  resume?: string;
  /** F-193-T19: the coding pilot that runs the job: it only narrows the job's tools and is checked before each call. */
  pilot?: { name: string; rights: readonly string[] };
}

export interface QueueMcpServer {
  command: string;
  args: string[];
}

/** The queue's MCP server name, so its tools read `mcp__nerv-queue__queue_progress`. */
export const QUEUE_MCP = 'nerv-queue';

export interface AgentResult {
  ok: boolean;
  text: string;
  tokens: number;
  /** null when the agent does not report a cost (Codex, agy). */
  costUsd: number | null;
  /** B-582: claude stopped at `--max-budget-usd`. */
  reachedLimit?: true;
  sessionId: string | null;
  /** F-090-T14: the agent stopped at its usage or session limit; when it resets (epoch ms). */
  limitResetAt?: number;
  /** F-166-T27: what the agent reported as usage, one delta per report; absent when it reported none. */
  usage?: AgentUsage[];
}

const DEFAULT_BIN: Record<CodingAgentKind, string> = {
  claude: 'claude',
  codex: 'codex',
  opencode: 'opencode',
  antigravity: 'agy',
};

export function buildAgentCommand(kind: CodingAgentKind, input: AgentCommandInput): { file: string; args: string[] } {
  const file = DEFAULT_BIN[kind];
  if (input.resume && kind !== 'claude') throw new Error(`setup: NERV resumes no ${kind} session.`);
  if (kind === 'claude') {
    // B-385: no settings file, neither the worktree's nor the owner's; B-375: the job command check and sandbox as
    // settings, and the job rules (who commits, which commands run) with the system prompt.
    // F-216-T02: every message as it comes (stream-json needs --verbose), the end result last.
    const stream = ['--output-format', 'stream-json', '--verbose'];
    const args = ['-p', input.prompt, ...stream, '--permission-mode', 'acceptEdits'];
    args.push(
      // As the Agent SDK passes an empty list.
      '--setting-sources=',
      // B-561: a prompt that starts with a slash command would start a helper with no Skill call for the hook to refuse.
      '--disable-slash-commands',
      '--settings',
      jobCliSettings(input.worktree, input.pilot),
      '--append-system-prompt',
      jobSystemRules(input.worktree),
    );
    // F-185-T20: only the queue's server, and only its tools allowed.
    if (input.queueMcp)
      args.push('--mcp-config', JSON.stringify({ mcpServers: { [QUEUE_MCP]: { type: 'stdio', ...input.queueMcp } } }));
    // B-614: strict in every job: none of the owner's own MCP servers, nor one of a .mcp.json the job wrote, which `-p`
    // starts without asking and outside the sandbox (https://code.claude.com/docs/en/mcp#project-scope).
    args.push('--strict-mcp-config');
    if (input.queueMcp) args.push('--allowedTools', `mcp__${QUEUE_MCP}__*`);
    // B-614: a session keeps the worktree it entered, also when resumed; its commits would miss the job's branch.
    args.push(
      '--disallowedTools',
      'EnterWorktree',
      '--tools',
      (input.pilot ? pilotTools(input.pilot, toolsOfJob(input.worktree)) : toolsOfJob(input.worktree)).join(','),
    );
    // B-614: the job's own session after its usage limit, with everything above as in its first run.
    if (input.resume) args.push('--resume', input.resume);
    if (input.maxBudgetUsd !== undefined) args.push('--max-budget-usd', String(input.maxBudgetUsd));
    if (input.model) args.push('--model', input.model);
    return { file, args };
  }
  if (kind === 'codex') {
    const args = ['exec', '--json', '-C', input.worktree, '--sandbox', 'workspace-write'];
    // F-265-T10: with a network it reaches every port on this machine; the owner's own Codex settings may turn it on.
    args.push('-c', 'sandbox_workspace_write.network_access=false');
    // F-185-T20: the queue's server as config overrides (TOML values); the sandbox stays workspace-write.
    if (input.queueMcp)
      args.push(
        '-c',
        `mcp_servers.${QUEUE_MCP}.command=${JSON.stringify(input.queueMcp.command)}`,
        '-c',
        `mcp_servers.${QUEUE_MCP}.args=${JSON.stringify(input.queueMcp.args)}`,
      );
    if (input.model) args.push('-m', input.model);
    args.push(input.prompt);
    return { file, args };
  }
  if (kind === 'antigravity') {
    // F-232-T01: print mode, stream-json; its sandbox and session-only settings (never saved): file tools inside the
    // workspace (B-377), the denied folders (B-493-T06). agy has no system prompt flag: the job rules lead the prompt.
    // The queue's MCP server is not passed: agy takes MCP servers only from its saved config.
    // B-523-T01: whether agy loads AGENTS.md is unverified (B-493-T08), so it is told to read it first.
    const args = ['-p', `${JOB_RULES}\n\n${READ_AGENTS_FIRST}\n\n${input.prompt}`, '--output-format', 'stream-json'];
    const settings = input.agySettings ?? agyJobSettings(homedir(), input.worktree);
    args.push('--disable-slash-commands', ...agySandboxArgs(settings, input.added));
    if (input.model) args.push('--model', input.model);
    return { file, args };
  }
  if (!input.model) throw new Error('OpenCode needs a local model, for example qwen3-coder:30b.');
  return { file, args: ['run', '--model', `ollama/${input.model}`, input.prompt] };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** F-166-T27: a reported count as the ledger takes it: a whole number, or null when the agent did not report one. */
const count = (v: unknown): number | null => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);
/** Claude's input as the ledger counts it: the cache reads and writes are part of it; unknown when one is missing. */
const tokensIn = (u: Record<string, unknown>): number | null => {
  const parts = [count(u.input_tokens), count(u.cache_read_input_tokens), count(u.cache_creation_input_tokens)];
  return parts.every((p) => p !== null) ? (parts as number[]).reduce((a, b) => a + b, 0) : null;
};
export const claudeDelta = (u: Record<string, unknown>): AgentUsage => ({
  inputTokens: count(u.input_tokens) === null ? null : tokensIn(u),
  outputTokens: count(u.output_tokens),
  cacheReadTokens: count(u.cache_read_input_tokens),
  cacheWriteTokens: count(u.cache_creation_input_tokens),
  reasoningTokens: null,
});

/**
 * B-561: a Claude result's `usage` leaves its helpers' tokens out; `modelUsage`, one entry per model, has them. The sum
 * of those entries, in `usage`'s names; a count one entry lacks is left out (unknown). Without them, or with an entry that
 * has no count at all, `usage` itself.
 */
function claudeUsage(result: Record<string, unknown>): Record<string, unknown> {
  const names = {
    input_tokens: 'inputTokens',
    output_tokens: 'outputTokens',
    cache_read_input_tokens: 'cacheReadInputTokens',
    cache_creation_input_tokens: 'cacheCreationInputTokens',
  };
  const models = Object.values((result.modelUsage ?? {}) as Record<string, Record<string, unknown> | null>).map(
    (m) => m ?? {},
  );
  if (!models.length || models.some((m) => Object.values(names).every((name) => count(m[name]) === null)))
    return (result.usage ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(names)
      .filter(([, name]) => models.every((m) => count(m[name]) !== null))
      .map(([key, name]) => [key, models.reduce((sum, m) => sum + (m[name] as number), 0)]),
  );
}

export function parseAgentOutput(kind: CodingAgentKind, stdout: string): AgentResult {
  if (kind === 'claude') {
    const j = JSON.parse(stdout.trim()) as Record<string, unknown>;
    const usage = claudeUsage(j);
    const reset = j.is_error === true && typeof j.result === 'string' ? limitResetOf(j.result) : undefined;
    const tokens =
      num(usage.input_tokens) +
      num(usage.output_tokens) +
      num(usage.cache_read_input_tokens) +
      num(usage.cache_creation_input_tokens);
    return {
      ok: j.is_error !== true,
      text: typeof j.result === 'string' ? j.result : '',
      tokens,
      // F-166-T27: the result's usage is this one run's (the ledger's input counts the cache reads and writes too).
      ...(j.usage && typeof j.usage === 'object' && !Array.isArray(j.usage) ? { usage: [claudeDelta(usage)] } : {}),
      costUsd: typeof j.total_cost_usd === 'number' && j.total_cost_usd >= 0 ? j.total_cost_usd : null,
      ...(j.subtype === 'error_max_budget_usd' ? { reachedLimit: true as const } : {}),
      sessionId: typeof j.session_id === 'string' ? j.session_id : null,
      ...(reset !== undefined ? { limitResetAt: reset } : {}),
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
        tokens += (count(usage.input_tokens) ?? 0) + (count(usage.output_tokens) ?? 0);
        // F-166-T27: each turn is its own delta.
        turns.push({
          inputTokens: count(usage.input_tokens),
          outputTokens: count(usage.output_tokens),
          cacheReadTokens: count(usage.cached_input_tokens),
          cacheWriteTokens: null,
          reasoningTokens: count(usage.reasoning_output_tokens),
        });
      }
    }
    return { ok: true, text, tokens, costUsd: null, sessionId: null, ...(turns.length ? { usage: turns } : {}) };
  }
  if (kind === 'antigravity') return parseAgyStream(stdout);
  return { ok: true, text: stdout.trim(), tokens: 0, costUsd: 0, sessionId: null };
}

/**
 * F-232-T01: agy's stream-json ends with one `result` event: its status, the final response, the run's summed usage
 * and its conversation. Tokens count input, output and cache reads, as a Claude job's do. A run where agy refused an
 * action (headless agy cannot ask) is not passed, and its text names what was refused.
 */
function parseAgyStream(stdout: string): AgentResult {
  let result: Record<string, unknown> | undefined;
  for (const line of stdout.split('\n')) {
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (event.event === 'result' && event.result && typeof event.result === 'object')
        result = event.result as Record<string, unknown>;
    } catch {
      continue;
    }
  }
  if (!result) throw new Error('agy printed no result event');
  const denied = (Array.isArray(result.denied_actions) ? result.denied_actions : []) as Record<string, unknown>[];
  const ok = result.status === 'SUCCESS' && denied.length === 0;
  const notes = [
    ...(result.status === 'SUCCESS' ? [] : [`agy ended ${String(result.status)}`]),
    ...(denied.length
      ? [
          `agy refused: ${denied.map((d) => `${String(d.action)} (${String(d.display_name)})`).join(', ')}; headless agy cannot ask for permission`,
        ]
      : []),
  ];
  const response = typeof result.response === 'string' ? result.response.trim() : '';
  return {
    ok,
    text: [response, ...notes].filter(Boolean).join('\n'),
    tokens: agyTokens(result.usage),
    costUsd: null,
    sessionId: typeof result.conversation_id === 'string' ? result.conversation_id : null,
  };
}

/** F-268-T05, B-591-T02: what an agy run reported so far: `result` when printed, else each step once. */
function agyUsedSoFar(stdout: string): number {
  const byStep = new Map<number | string, number>();
  let unindexed = 0;
  let final: number | undefined;
  for (const line of stdout.split('\n')) {
    let event: {
      event?: unknown;
      step_update?: { step_index?: unknown; usage?: unknown };
      result?: { usage?: unknown };
    };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      continue;
    }
    if (event.event === 'result' && event.result && typeof event.result === 'object') {
      const n = agyTokens(event.result.usage);
      if (n > 0) final = n;
      continue;
    }
    const step = event.step_update;
    if (!step || typeof step !== 'object') continue;
    const n = agyTokens(step.usage);
    if (n <= 0) continue;
    if (typeof step.step_index === 'number' || typeof step.step_index === 'string') byStep.set(step.step_index, n);
    else unindexed += n;
  }
  if (final !== undefined) return final;
  for (const n of byStep.values()) unindexed += n;
  return unindexed;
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
  queueMcp?: QueueMcpServer;
  /** B-614: the session this run goes on with (claude only). */
  resume?: string;
  /** B-493-T15: how agy is asked whether it is signed in; replaced in tests, whose agy is a script. */
  agySandbox?: AgySandbox;
  /** B-493-T10: looks for what an agy job left running; tests limit it to their own processes. */
  findLeft?: typeof findJobProcesses;
  /** B-591: `STOP_GRACE_MS`, and the `ps` that a stop reads the process table with; other ones in tests. */
  stopGraceMs?: number;
  psPath?: string;
  dataDir?: string; // B-651-T01: NERV's data folder, closed to an opencode job.
}

/**
 * What NERV keeps of an agent's words. B-550-T03: every one of them enters NERV here, so secrets are hidden here, and
 * before the cut, which could leave half of one.
 */
const kept = (s: string, n = 600) => {
  const text = redactOutput(s);
  return text.length > n ? '…' + text.slice(-n) : text;
};

/** A longer line of claude's stream, in characters, is passed over: no message NERV reads is near it. */
const LINE_BOUND = 16 * 1024 * 1024;

/**
 * F-216-T02: reads `claude --output-format stream-json`, one message a line. `end` gives the last message, the run's
 * result, what came that is no message, a message cut in the middle, and each assistant message's usage once.
 */
function claudeStream(onOutput?: (chunk: string) => void, onMessage?: (message: unknown) => void) {
  // The line so far, joined only when it ends: joining it at each chunk takes long for a long one.
  let pending: string[] = [];
  let length = 0;
  let result = '';
  let other = '';
  let cut = '';
  const reported = new Map<string, { usage: Record<string, unknown>; tokens: number }>();
  const split = new SplitSecrets();
  const line = (text: string) => {
    if (!text.trim()) return;
    let message: { type?: string; message?: { content?: unknown } } | null;
    try {
      message = JSON.parse(text) as typeof message;
    } catch {
      if (text.startsWith('{')) cut = text;
      else other += `${text}\n`;
      onOutput?.(`${text}\n`);
      return;
    }
    if (message?.type === 'result') result = text;
    const report = claudeMessageUsage(message);
    if (report) reported.set(report.id, { usage: report.usage, tokens: report.tokens });
    try {
      onMessage?.(message);
    } catch {
      /* One message that cannot be read costs its action, not the run. */
    }
    const content = message?.type === 'assistant' ? message.message?.content : undefined;
    if (Array.isArray(content))
      for (const block of content as ({ type?: unknown; text?: unknown } | null)[])
        if (block?.type === 'text' && typeof block.text === 'string' && block.text) {
          // Read with or without a listener: the end result repeats the last message (F-216-T22).
          const shown = split.next(block.text);
          onOutput?.(`${shown}\n`);
        }
  };
  const hold = (part: string) => {
    length += part.length;
    if (length > LINE_BOUND) pending = [];
    else pending.push(part);
  };
  const lineEnd = () => {
    const text = pending.join('');
    pending = [];
    length = 0;
    line(text);
  };
  return {
    feed(chunk: string): void {
      const [first, ...rest] = chunk.split('\n');
      hold(first!);
      for (const part of rest) {
        lineEnd();
        hold(part);
      }
    },
    end(): {
      result: string;
      other: string;
      cut: string;
      reported: ReadonlyMap<string, { usage: Record<string, unknown>; tokens: number }>;
      /** F-216-T22: the result's text as the last message showed it. */
      final: (text: string) => string;
    } {
      lineEnd();
      return { result, other, cut, reported, final: (text: string) => split.final(text) };
    },
  };
}

/**
 * B-591-T02: what the agent itself printed as usage before it was stopped, counting each report once.
 */
function reportedBeforeStop(
  kind: CodingAgentKind,
  stdout: string,
  read: ReturnType<ReturnType<typeof claudeStream>['end']> | undefined,
): { reported: boolean; spend: CodingJobResult['spend'] } {
  if (kind === 'claude') {
    const messages = read ? [...read.reported.values()].filter((m) => m.tokens > 0) : [];
    if (read?.result) {
      try {
        const r = parseAgentOutput('claude', read.result);
        if (r.tokens > 0 || r.costUsd !== null) {
          const tokens = r.tokens || messages.reduce((sum, m) => sum + m.tokens, 0);
          const usage = r.tokens ? r.usage : messages.length ? messages.map((m) => claudeDelta(m.usage)) : r.usage;
          return {
            reported: true,
            spend: {
              tokens,
              costUsd: r.costUsd ?? 0,
              ...(tokens ? {} : { tokensUnknown: true as const }),
              ...(r.costUsd === null ? { costUnknown: true as const } : {}),
              ...(usage ? { usage } : {}),
            },
          };
        }
      } catch {
        /* result line was not valid JSON */
      }
    }
    if (messages.length)
      return {
        reported: true,
        spend: {
          tokens: messages.reduce((sum, m) => sum + m.tokens, 0),
          costUsd: 0,
          costUnknown: true,
          usage: messages.map((m) => claudeDelta(m.usage)),
        },
      };
    return { reported: false, spend: { tokens: 0, costUsd: 0, tokensUnknown: true, costUnknown: true } };
  }
  if (kind === 'codex') {
    const r = parseAgentOutput('codex', stdout);
    const usage = r.usage?.filter((u) => u.inputTokens !== null || u.outputTokens !== null);
    if (r.tokens > 0)
      return { reported: true, spend: { tokens: r.tokens, costUsd: 0, ...(usage?.length ? { usage } : {}) } };
    return { reported: false, spend: { tokens: 0, costUsd: 0, tokensUnknown: true } };
  }
  if (kind === 'antigravity') {
    const tokens = agyUsedSoFar(stdout);
    if (tokens > 0) return { reported: true, spend: { tokens, costUsd: 0 } };
    return { reported: false, spend: { tokens: 0, costUsd: 0, tokensUnknown: true } };
  }
  return { reported: false, spend: { tokens: 0, costUsd: 0, tokensUnknown: true } };
}

/** B-591: how long a stopped agent and what it started have to end by themselves. */
const STOP_GRACE_MS = 5000;

/** B-493-T10: what a stop may have left running, for the job's result; undefined: nothing that NERV knows of. */
function leftByStop({ left, maybe, known }: LeftByStop): string | undefined {
  const pids = [...left, ...maybe];
  if (pids.length) return `something it started may still run: pid ${pids.join(', ')}`;
  return known ? undefined : 'NERV could not check whether something it started still runs';
}

export function createAgentRunner(
  kind: CodingAgentKind,
  options: AgentRunnerOptions,
  platform: NodeJS.Platform = process.platform,
): CodingJobAgentRunner {
  const run: CodingJobAgentRunner = async (...job) => {
    if (kind !== 'antigravity' || platform === 'win32') return runJob(undefined, ...job);
    const mark = markJob();
    try {
      return await runJob(mark, ...job);
    } finally {
      mark.remove();
    }
  };
  const runJob = async (
    mark: JobMark | undefined,
    ...[worktree, prompt, signal, onOutput, onMessage]: Parameters<CodingJobAgentRunner>
  ): Promise<CodingJobAgentOutput> => {
    if (platform === 'win32') throw new Error(NO_CODING_ON_WINDOWS);
    const env = options.env ?? process.env;
    // B-199: a service manager's bare PATH gains NERV's node and the known tool folders, so the agent is found.
    const agentEnv = scrubAgentEnv(gitCommandEnv(env, options.toolDirs ?? toolDirs(env.HOME)));
    // B-493-T06: agy stays the one that was checked while the job runs.
    if (kind === 'antigravity') agentEnv.AGY_CLI_DISABLE_AUTO_UPDATE = 'true';
    // B-493-T15: found once, so that the file that is checked is the one that starts.
    const agy =
      kind === 'antigravity'
        ? agyFile(agentEnv.PATH ?? '', options.bin ?? DEFAULT_BIN[kind], options.agySandbox)
        : undefined;
    // F-232-T01, review of #2195: an agy job commits in a Git folder of its own, never the repository's.
    // B-491-T01: so does an opencode job, which has no sandbox of its own.
    // B-436-T05: made with child processes the nervous event loop does not wait for.
    let lent: Awaited<ReturnType<typeof lendJobGitFolder>> | undefined;
    /** B-493-T10: where each agy of this job writes down that it runs. */
    let note: string | undefined;
    // What an agy job left running could change the files that any agent then commits.
    await openLentFolder(worktree, options.findLeft).catch((e: unknown) => {
      throw new Error(`setup: an Antigravity job ran in this worktree before: ${e instanceof Error ? e.message : e}`);
    });
    try {
      if ((kind === 'antigravity' || kind === 'opencode') && existsSync(join(worktree, '.git'))) {
        if (kind === 'antigravity' && inTempFolder(worktree))
          throw new Error('the repository is in a temp folder, which every agy job may write');
        if (mark) note = await closeLentFolder(worktree, mark);
        lent = await lendJobGitFolder(worktree, mark && { mark, path: agentEnv.PATH ?? '' });
        if (lent.bin) agentEnv.PATH = `${lent.bin}${delimiter}${agentEnv.PATH}`;
      }
    } catch (e) {
      throw new Error(`setup: the job's own Git folder could not be made: ${e instanceof Error ? e.message : e}`);
    }
    // B-493-T06: agy updates itself, so its sandbox is checked before each run, with the job's own folders and
    // settings, inside the job's time limit; the check's tokens are the job's.
    const added = lent ? [lent.folder] : [];
    const agySettings = mark && agyJobSettings(env.HOME || homedir(), worktree, added, mark);
    const deadline = Date.now() + options.timeoutMs;
    const check: AgySelfCheckInput | undefined =
      agySettings === undefined || !mark || agy === undefined
        ? undefined
        : {
            mark,
            bin: agy,
            ...(options.agySandbox ? { sandbox: options.agySandbox } : {}),
            env: agentEnv,
            worktree,
            home: env.HOME || homedir(),
            settings: agySettings,
            added,
            ...(note === undefined ? {} : { note }),
            ...(lent ? { gitDir: lent.gitDir, repositoryGitDir: jobGitDirs(worktree).common } : {}),
            signal,
            timeoutMs: options.timeoutMs,
            deadline,
          };
    /** Ends the loan of the job's own Git folder, and says why when it cannot; `take` false takes no commit from it. */
    const giveBack = async (take: boolean): Promise<Error | undefined> => {
      try {
        await lent?.giveBack(take);
        return undefined;
      } catch (e) {
        return new Error(
          `${kind}: NERV could not take back the job's own Git folder: ${e instanceof Error ? e.message : e}`,
        );
      }
    };
    /** B-493-T10: why NERV reads nothing the job could still write; the job's Git folder then stays closed. */
    const leftRunning = async (): Promise<string | undefined> => {
      return note === undefined ? undefined : leftOfJob(note, options.findLeft);
    };
    let checked: Awaited<ReturnType<typeof agySelfCheck>> | undefined;
    if (check) {
      try {
        checked = await agySelfCheck(check);
      } catch (e) {
        const more = [await leftRunning(), (await giveBack(false))?.message].filter(Boolean);
        if (more.length && e instanceof CodingAgentError)
          throw new CodingAgentError([e.message, ...more].join('; '), e.spend, e.answer, e.incomplete);
        throw e;
      }
      onOutput?.(`agy ${checked.version}: sandbox self-check passed (${checked.tokens} tokens)\n`);
    }
    /** Whether agy is still what was checked, asked of a stopped job too, whose time and signal are over. */
    const changedAgy = async (): Promise<string | undefined> =>
      check &&
      checked &&
      agyChanged(
        { ...check, note: undefined, signal: new AbortController().signal, deadline: Date.now() + 60_000 },
        checked,
      );
    const ended = new Promise<CodingJobAgentOutput>((resolve, reject) => {
      const command = buildAgentCommand(kind, {
        prompt,
        worktree,
        ...(agySettings === undefined ? {} : { agySettings }),
        added,
        ...(options.model ? { model: options.model } : {}),
        ...(options.maxBudgetUsd !== undefined ? { maxBudgetUsd: options.maxBudgetUsd } : {}),
        ...(options.queueMcp ? { queueMcp: options.queueMcp } : {}),
        ...(options.resume ? { resume: options.resume } : {}),
      });
      const bin = agy ?? options.bin ?? command.file;
      // B-493-T10: what the agent starts inherits this, so that a stop can tell it from another program.
      const tie: JobTie = { mark: randomUUID(), folder: realpathSync(worktree) };
      // B-491-T02: opencode has no sandbox of its own: it starts under the system's, denied the repository's .git.
      let start: [string, string[]];
      try {
        start =
          kind === 'opencode'
            ? opencodeStart(tie.folder, lent !== undefined, bin, command.args, platform, agentEnv.PATH, options.dataDir)
            : [bin, command.args];
      } catch (e) {
        void giveBack(false).then((back) => reject(back ?? e));
        return;
      }
      const child = spawn(...notedStart(note, ...start), {
        cwd: worktree,
        // B-392: a claude job's git writes its objects in a folder of its own, as its sandbox requires.
        env: { ...agentEnv, ...(kind === 'claude' ? jobGitEnv(worktree) : {}), NERV_JOB_RUN: tie.mark },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      // Hidden as it comes, so a secret longer than what is kept of it is never cut in two.
      const errors = new JobOutput();
      let stopped: string | null = null;
      // F-216-T02: claude's messages go on one by one, its words to the live output; only the end result is kept.
      const claude = kind === 'claude' ? claudeStream(onOutput, onMessage) : undefined;
      // B-586-T03: with no file number left the child has no streams; its error, heard below, comes a moment later.
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (d: string) => {
        if (claude) return claude.feed(d);
        stdout += d;
        onOutput?.(d);
      });
      child.stderr?.on('data', (d: Buffer) => {
        errors.append(d.toString());
        onOutput?.(d.toString());
      });
      let stopping: Promise<LeftByStop | undefined> = Promise.resolve(undefined);
      let endedAt: number | undefined;
      child.once('exit', () => (endedAt = Date.now()));
      // B-493-T10: what agy starts is followed from its own start, and only that is ended when agy is over.
      const followed =
        kind === 'antigravity' && child.pid !== undefined
          ? new DescendantTracker(child.pid, '/bin/ps', () => child.exitCode === null && child.signalCode === null, {
              intervalMs: 250,
              group: {
                get endedAt() {
                  return endedAt;
                },
              },
            })
          : undefined;
      const stop = (why: string) => {
        if (stopped) return;
        stopped = why;
        // B-591: the agent, or what it started, may ignore the first signal and hold the job open.
        // One that NERV cannot find may still hold its output: that is let go, so that the job ends.
        stopping = endAgent(
          child,
          options.stopGraceMs ?? STOP_GRACE_MS,
          options.psPath,
          () => endedAt,
          undefined,
          (pids) => tiedToJob(pids, tie, options.psPath),
        ).finally(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
        });
      };
      const late = `timed out after ${options.timeoutMs} ms`;
      const timer = setTimeout(() => stop(late), Math.max(0, deadline - Date.now()));
      const onAbort = () => stop('cancelled');
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
      const done = (take = true) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        return giveBack(take);
      };
      child.on('error', (err: NodeJS.ErrnoException) => {
        const failed =
          err.code === 'ENOENT'
            ? new Error(`setup: ${kind} is not installed or not on PATH (${bin})`)
            : new Error(`setup: ${kind} could not start: ${err.message}`);
        const settle = async () => reject((await done()) ?? failed);
        // The self-check ran agy: the note stays when that left something.
        if (note) void leftRunning().finally(settle);
        else void settle();
      });
      /** F-268-T05, B-591-T02: a run stopped at its time: only claude takes a limit in dollars; the others' time is their use limit. */
      const atLimit = (before: ReturnType<typeof reportedBeforeStop>): CodingJobAgentOutput => ({
        testPassed: false,
        testSummary:
          `Stopped: it reached its limit of ${Math.round(options.timeoutMs / 60_000)} minutes` +
          (before.reported
            ? '; the tokens reported before the stop may be incomplete.'
            : '; its use was not measured.'),
        tokens: before.spend.tokens,
        costUsd: before.spend.costUsd,
        ...(before.spend.tokensUnknown ? { tokensUnknown: true as const } : {}),
        ...(before.spend.costUnknown ? { costUnknown: true as const } : {}),
        ...(before.spend.usage ? { usage: before.spend.usage } : {}),
        reachedLimit: true,
      });
      // At the exit, not the close: a process left running may hold the output open.
      const leftovers = new Promise<string | undefined>((ready) =>
        child.once('exit', () =>
          ready(
            stopping
              .then(() => {
                if (stopped) followed?.hurry();
                return followed?.endAll();
              })
              .then(leftRunning),
          ),
        ),
      );
      /** What the ended run came to, by its exit code and output; `read` is claude's stream, whose result is `stdout`. */
      const outcome = (
        code: number | null,
        read: { result: string; other: string; cut: string; final: (text: string) => string } | undefined,
      ): CodingJobAgentOutput => {
        const shown = (text: string) => kept(read ? read.final(text) : text);
        const limited =
          kind === 'claude' ? claudeLimit(() => parseAgentOutput('claude', stdout), shown, code) : undefined;
        if (limited) throw limited;
        // F-090-T14: Claude ends a limited run with an error code and its JSON; the limit is read before the code.
        if (kind === 'claude' && code !== 0) {
          try {
            const r = parseAgentOutput(kind, stdout);
            if (r.reachedLimit)
              return {
                testPassed: false,
                testSummary: `Stopped: it reached its limit of $${(options.maxBudgetUsd ?? 0).toFixed(2)} (used $${(r.costUsd ?? 0).toFixed(2)}).`,
                tokens: r.tokens,
                costUsd: r.costUsd ?? 0,
                ...(r.usage ? { usage: r.usage } : {}),
                reachedLimit: true,
              };
            if (r.limitResetAt !== undefined && r.sessionId)
              return {
                testPassed: false,
                testSummary: shown(r.text),
                tokens: r.tokens,
                costUsd: r.costUsd ?? 0,
                ...(r.costUsd === null ? { costUnknown: true as const } : {}),
                ...(r.usage ? { usage: r.usage } : {}),
                limit: { sessionId: r.sessionId, resetAt: r.limitResetAt },
              };
          } catch {
            /* not JSON: reported by the exit code below */
          }
        }
        // B-512-T01: a codex run over its usage limit fails with the limit named: the job's end reads cause quota.
        const codexLimit = kind === 'codex' && code !== 0 ? codexLimitMessage(stdout) : undefined;
        if (codexLimit) throw new Error(`codex exit ${code}: usage limit: ${kept(codexLimit)}`);
        if (code !== 0) {
          const said = errors.read(0).text.trim();
          // Without a result, claude's own words and stderr may each say why; a message cut in the middle says it last.
          // Each is cut on its own (F-216-T16), so a long stderr leaves the words.
          const why =
            read && !read.result
              ? [read.other.trim(), said]
                  .filter(Boolean)
                  .map((part) => kept(part, 300))
                  .join('\n') || kept(read.cut)
              : kept((stdout || said).trim());
          // Never from a line cut in the middle: it is the agent's text or a file it read, not claude's own words.
          const own = read && !read.result && (read.other.trim() || said);
          const words = own ? claudeLimit(why, shown, code) : undefined;
          if (words) throw words;
          return {
            testPassed: false,
            testSummary: `${kind} exit ${code}: ${why}`,
            tokens: 0,
            costUsd: 0,
          };
        }
        try {
          const result = parseAgentOutput(kind, stdout);
          return {
            testPassed: result.ok,
            testSummary: shown(result.text),
            report: redactOutput(read ? read.final(result.text) : result.text),
            tokens: result.tokens,
            costUsd: result.costUsd ?? 0,
            ...(kind === 'claude' && result.costUsd === null ? { costUnknown: true as const } : {}),
            ...(result.usage ? { usage: result.usage } : {}),
            ...(result.limitResetAt !== undefined && result.sessionId
              ? { limit: { sessionId: result.sessionId, resetAt: result.limitResetAt } }
              : {}),
          };
        } catch (err) {
          // A JSON error quotes the first characters of the output: too few to know a secret by.
          const why = err instanceof SyntaxError ? `not JSON: ${kept(stdout.trim())}` : String((err as Error).message);
          return {
            testPassed: false,
            testSummary: `${kind} output could not be read: ${why}`,
            tokens: 0,
            costUsd: 0,
          };
        }
      };
      const closed = async (code: number | null) => {
        clearTimeout(timer);
        const stop = await stopping;
        // An agy job is looked for by its mark instead, which knows more (`leftovers`).
        const remains = stop && note === undefined ? leftByStop(stop) : undefined;
        errors.end();
        const read = claude?.end();
        if (read) stdout = read.result || read.other || read.cut;
        const changed = (await leftovers) ?? (await changedAgy());
        const back = await done(!changed);
        // B-493-T06: a time-out or a stop comes first, whatever NERV then refuses: the job's end is read from it.
        const why = [
          stopped && `${kind} ${stopped}`,
          remains,
          changed && `antigravity: ${changed}; NERV takes no commit from it, the job's files are in ${worktree}`,
          back?.message,
        ]
          .filter(Boolean)
          .join('; ');
        const limited = stopped === late && kind !== 'claude';
        const before = stopped ? reportedBeforeStop(kind, stdout, read) : undefined;
        if (stopped && !limited) {
          const incomplete = before!.reported || (checked?.tokens ?? 0) > 0;
          const note = incomplete ? 'reported usage may be incomplete' : 'no usage reported before the stop';
          return reject(new CodingAgentError(`${why}; ${note}`, before!.spend, undefined, incomplete));
        }
        const out = limited ? atLimit(before!) : outcome(code, read);
        if (remains) out.testSummary += ` ${remains[0]!.toUpperCase()}${remains.slice(1)}.`;
        if (!changed && !back) return resolve(out);
        // What the run used, and answered if it finished, is kept though nothing is taken from it.
        const spend: CodingJobResult['spend'] = {
          tokens: out.tokens,
          costUsd: out.costUsd,
          ...(out.tokensUnknown ? { tokensUnknown: true as const } : {}),
          ...(out.costUnknown ? { costUnknown: true as const } : {}),
          ...(out.usage ? { usage: out.usage } : {}),
        };
        const incomplete = limited && (before!.reported || (checked?.tokens ?? 0) > 0);
        const message = incomplete ? `${why}; reported usage may be incomplete` : why;
        reject(new CodingAgentError(message, spend, limited ? undefined : out.testSummary, incomplete));
      };
      // Whatever goes wrong in it, the job settles.
      child.on('close', (code) => void closed(code).catch(reject));
    });
    if (!checked) return ended;
    const { tokens } = checked;
    return ended.then(
      (out) => {
        const total = out.tokens + tokens;
        if (!total || !out.tokensUnknown) return { ...out, tokens: total };
        const { tokensUnknown: _known, ...rest } = out;
        return { ...rest, tokens: total };
      },
      (e: unknown) => {
        const run = e instanceof CodingAgentError ? e : undefined;
        const base = run?.spend ?? { tokens: 0, costUsd: 0 };
        const total = tokens + base.tokens;
        let spend: CodingJobResult['spend'];
        if (total && base.tokensUnknown) {
          const { tokensUnknown: _known, ...rest } = base;
          spend = { ...rest, tokens: total };
        } else spend = { ...base, tokens: total };
        throw new CodingAgentError(
          e instanceof Error ? e.message : String(e),
          spend,
          run?.answer,
          run?.incomplete ?? false,
        );
      },
    );
  };
  // B-556: asked before the job's worktree is made, so a refused job leaves none.
  run.refusal = () => (platform === 'win32' ? NO_CODING_ON_WINDOWS : undefined);
  return run;
}
