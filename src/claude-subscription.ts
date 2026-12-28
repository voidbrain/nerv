import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { delimiter, join } from 'node:path';
import { scrubAgentEnv } from './coding-agents.ts';
import { saysLimit } from './headless-resume.ts';
import { ModelError } from './model.ts';
import { underTestRunner } from './slicer.ts';
import { gitCommandEnv, toolDirs } from './tool-path.ts';

/**
 * F-154-T08 (docs/decisions/claude-subscription-route.md): Misato's step written by the owner's own signed-in `claude`
 * program, unmodified. One process stays running between questions; `/clear` empties its conversation after every step, so
 * it knows only what the step itself says. It has no tool, server, hook or project file, and it proves that before a word
 * of the owner is sent. NERV never reads or passes the sign-in.
 */
export type SubscriptionTrouble =
  'missing' | 'signed-out' | 'limit' | 'paid-extra' | 'not-clean' | 'outdated' | 'stopped' | 'slow' | 'failed';

export class SubscriptionError extends ModelError {
  readonly trouble: SubscriptionTrouble;
  /** When the limit renews (epoch ms), if the program said it. */
  readonly until: number | undefined;
  constructor(trouble: SubscriptionTrouble, detail: string, until?: number) {
    super(`Claude subscription route: ${detail}`);
    this.trouble = trouble;
    this.until = until;
  }
}

export interface SubscriptionSettings {
  /** An empty folder of NERV's own. */
  folder: string;
  model: string;
  effort?: string | undefined;
}
export interface SubscriptionReply {
  text: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}
export interface SubscriptionOptions {
  bin?: string;
  env?: NodeJS.ProcessEnv;
  idleMs?: number;
  /** How long the start, and the clearing after a step, may take. */
  readyMs?: number;
  stopGraceMs?: number;
  /** How long the program may take to tell its limits. */
  usageMs?: number;
}

const IDLE_MS = 15 * 60_000;
const READY_MS = 20_000;
const STOP_GRACE_MS = 2_000;
/** Longer than any answer NERV reads. */
const LINE_BOUND = 4 * 1024 * 1024;

const FIXED_PROMPT =
  'You write one step for NERV, a personal assistant that runs on this computer. Each message is complete in itself: first the ' +
  'rules, then the input as JSON. Answer with exactly the JSON object that the rules ask for and nothing else, without a ' +
  'code fence. You have no tools here: the tools in the rules are run by NERV, and you only name one in your answer. In a ' +
  'message \\u0040 stands for the at sign.';

/** No message from the computer's other Claude sessions, no hook, no skill. The flags above them do not cover the first. */
const SETTINGS = JSON.stringify({ crossSessionInbound: 'refuse', disableAllHooks: true, disableBundledSkills: true });

export function subscriptionArgs(s: SubscriptionSettings): string[] {
  return [
    '-p',
    '--input-format=stream-json',
    '--output-format=stream-json',
    '--verbose',
    '--include-partial-messages',
    '--tools=',
    '--disallowedTools=mcp__*',
    '--strict-mcp-config',
    '--setting-sources=',
    '--safe-mode',
    `--settings=${SETTINGS}`,
    '--no-session-persistence',
    '--no-chrome',
    '--permission-prompts=none',
    '--max-turns=1',
    `--system-prompt=${FIXED_PROMPT}`,
    `--model=${s.model}`,
    ...(s.effort ? [`--effort=${s.effort}`] : []),
  ];
}

/** An allow-list, so no API key, token or provider setting of NERV's environment reaches the program. */
export function subscriptionEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out = scrubAgentEnv(gitCommandEnv(env, toolDirs(env.HOME)));
  return {
    ...out,
    USER: out.USER ?? userInfo().username,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1',
  };
}

/** The owner's claude program, on PATH or where its installers put it. A test names a stand-in, and never finds the real one. */
export function claudeProgram(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (underTestRunner()) return env.NERV_TEST_CLAUDE;
  const folders = (gitCommandEnv(env, toolDirs(env.HOME)).PATH ?? '').split(delimiter);
  return folders.map((f) => join(f, 'claude')).find((f) => existsSync(f));
}

/** The program reads `@path` in a message as a file to attach: no message of NERV's holds an at sign. */
const noMentions = (text: string): string => text.replaceAll('@', '\\u0040');

/** Never starts with a slash, which would be a command of the program. */
export const subscriptionMessage = (ask: { system?: string; prompt: string }): string =>
  noMentions(`<rules>\n${ask.system ?? ''}\n</rules>\n<input>\n${ask.prompt}\n</input>`);

type Line = Record<string, unknown> & { type?: string; subtype?: string };
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);

/** Why the program's own account of itself (its `init` line) does not do; undefined when it is as NERV asked. */
function unclean(init: Line): string | undefined {
  if (!Array.isArray(init.tools) || !Array.isArray(init.mcp_servers)) return 'it does not say which tools it has';
  if (init.tools.length) return 'it has tools of its own';
  if (init.mcp_servers.length) return 'it has MCP servers';
  // The program's own parts (path `builtin`) are not the owner's plugins; without a tool the model cannot use them.
  if (list(init.plugins).some((p) => (p as { path?: unknown } | null)?.path !== 'builtin')) return 'it has plugins';
  if (init.apiKeySource !== 'none') return 'it would use an API key';
  return undefined;
}

/** One running program. It is used by one question at a time. */
class Session {
  readonly key: string;
  private readonly child: ChildProcess;
  private readonly graceMs: number;
  private pending = '';
  private stderr = '';
  private hear: ((line: Line) => void) | undefined;
  private over: ((e: SubscriptionError) => void) | undefined;
  readonly ended: Promise<void>;
  gone = false;

  constructor(bin: string, settings: SubscriptionSettings, env: NodeJS.ProcessEnv, graceMs: number) {
    this.key = keyOf(settings);
    this.graceMs = graceMs;
    this.child = spawn(bin, subscriptionArgs(settings), {
      cwd: settings.folder,
      env: subscriptionEnv(env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout!.setEncoding('utf8').on('data', (chunk: string) => this.feed(chunk));
    this.child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-2000);
    });
    this.child.stdin!.on('error', () => undefined); // it ended: `close` says so
    this.ended = new Promise((done) => {
      const end = (e: SubscriptionError) => {
        if (this.gone) return;
        this.gone = true;
        this.over?.(e);
        done();
      };
      this.child.once('error', (e: NodeJS.ErrnoException) =>
        end(
          e.code === 'ENOENT'
            ? new SubscriptionError('missing', 'the claude program was not found.')
            : new SubscriptionError('failed', 'the claude program could not start.'),
        ),
      );
      this.child.once('close', () =>
        end(
          /unknown option/i.test(this.stderr)
            ? new SubscriptionError('outdated', 'the claude program is too old for this.')
            : new SubscriptionError('stopped', 'the claude program stopped.'),
        ),
      );
    });
  }

  private feed(chunk: string): void {
    this.pending += chunk;
    if (this.pending.length > LINE_BOUND) return void this.end();
    const lines = this.pending.split('\n');
    this.pending = lines.pop()!;
    for (const text of lines) {
      let line: unknown;
      try {
        line = JSON.parse(text);
      } catch {
        continue;
      }
      if (!line || typeof line !== 'object') continue;
      const { type } = line as Line;
      if (this.hear) this.hear(line as Line);
      // A turn that NERV did not ask for: its text would stay in the conversation.
      else if (type === 'stream_event' || type === 'assistant' || type === 'result') void this.end();
    }
  }

  /** Sends one message and hears every line up to its result. */
  turn(content: string, hear: (line: Line) => void, ms: number, signal?: AbortSignal): Promise<Line> {
    const uuid = randomUUID();
    return new Promise((done, fail) => {
      const settle = (finish: () => void) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stopped);
        this.hear = undefined;
        this.over = undefined;
        finish();
      };
      const refuse = (e: Error) => settle(() => fail(e));
      const stopped = () => refuse(new ModelError('The model call was aborted.'));
      const timer = setTimeout(
        () => refuse(new SubscriptionError('slow', 'the claude program timed out.')),
        Math.max(1, ms),
      );
      if (this.gone) return refuse(new SubscriptionError('stopped', 'the claude program stopped.'));
      if (signal?.aborted) return stopped();
      signal?.addEventListener('abort', stopped, { once: true });
      this.over = refuse;
      this.hear = (line) => {
        try {
          if (line.type === 'system' && String(line.subtype).startsWith('hook_'))
            throw new SubscriptionError('not-clean', 'it runs a hook.');
          if (line.type === 'system' && line.subtype === 'init') {
            const why = unclean(line);
            if (why) throw new SubscriptionError('not-clean', `${why}.`);
          }
          if (
            line.type === 'result' &&
            Array.isArray(line.user_message_uuids) &&
            !line.user_message_uuids.includes(uuid)
          )
            throw new SubscriptionError('not-clean', 'it answered something that NERV did not ask.');
          hear(line);
          if (line.type === 'result') settle(() => done(line));
        } catch (e) {
          refuse(e as Error);
        }
      };
      this.child.stdin!.write(
        JSON.stringify({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null }) + '\n',
      );
    });
  }

  /** Empties the conversation; it asks no model. Anything else than a new, empty conversation is an error. */
  async clear(ms: number): Promise<void> {
    let init = false;
    let emptied = false;
    let answered = false;
    const result = await this.turn(
      '/clear',
      (line) => {
        if (line.type === 'system' && line.subtype === 'init') init = true;
        if (line.type === 'conversation_reset') emptied = true;
        if (line.type === 'stream_event') answered = true;
      },
      ms,
    );
    if (!init) throw new SubscriptionError('not-clean', 'it does not say which tools it has.');
    if (!emptied || answered || result.is_error === true || (count(result.duration_api_ms) ?? 0) > 0)
      throw new SubscriptionError('not-clean', 'its conversation could not be emptied.');
  }

  /** Ends it: end of input, then SIGTERM, then SIGKILL. */
  end(): Promise<void> {
    if (!this.gone) {
      this.child.stdin!.end();
      this.child.kill('SIGTERM');
      const force = setTimeout(() => this.child.kill('SIGKILL'), this.graceMs);
      void this.ended.then(() => clearTimeout(force));
    }
    return this.ended;
  }
  get pid(): number | undefined {
    return this.child.pid;
  }
}

const keyOf = (s: SubscriptionSettings) => JSON.stringify([s.folder, s.model, s.effort ?? null]);

export class ClaudeSubscription {
  private readonly options: SubscriptionOptions;
  private session: Session | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private idle: NodeJS.Timeout | undefined;
  private closed = false;
  /** Until when nothing is asked: paid extra use began. */
  private held: { until: number } | undefined;

  constructor(options: SubscriptionOptions = {}) {
    this.options = options;
  }
  get pid(): number | undefined {
    return this.session?.gone === false ? this.session.pid : undefined;
  }

  /** One question at a time; the next one waits for the clearing after the one before. */
  ask(
    ask: { system?: string; prompt: string },
    settings: SubscriptionSettings,
    at: { timeoutMs: number; signal?: AbortSignal | undefined; onFirstWord?: () => void },
  ): Promise<SubscriptionReply> {
    const turn = this.queue.then(() => this.answer(ask, settings, at));
    // The clearing is part of the turn of the queue, not of the answer that the owner waits for.
    this.queue = turn.then(
      () => this.rest(),
      () => this.drop(),
    );
    return turn;
  }

  /** The owner turned it off: the program goes after the question it is at. */
  release(): void {
    this.queue = this.queue.then(() => this.drop());
  }

  /** NERV ends: the program goes at once. */
  async close(): Promise<void> {
    this.closed = true;
    await this.drop();
  }

  private async answer(
    ask: { system?: string; prompt: string },
    settings: SubscriptionSettings,
    at: { timeoutMs: number; signal?: AbortSignal | undefined; onFirstWord?: () => void },
  ): Promise<SubscriptionReply> {
    clearTimeout(this.idle);
    if (this.held && this.held.until > Date.now())
      throw new SubscriptionError('paid-extra', 'it would use paid extra use.', this.held.until);
    const by = Date.now() + at.timeoutMs;
    for (let again = false; ; again = true) {
      at.signal?.throwIfAborted();
      try {
        const session = await this.ready(settings);
        return await this.step(session, ask, by - Date.now(), at);
      } catch (e) {
        await this.drop();
        // Once more after a crash, never after an answer that says why.
        if (!again && !this.closed && e instanceof SubscriptionError && e.trouble === 'stopped' && by > Date.now())
          continue;
        throw e;
      }
    }
  }

  private async ready(settings: SubscriptionSettings): Promise<Session> {
    if (this.session && (this.session.gone || this.session.key !== keyOf(settings))) await this.drop();
    if (this.closed) throw new SubscriptionError('stopped', 'NERV is ending.');
    if (this.session) return this.session;
    mkdirSync(settings.folder, { recursive: true, mode: 0o700 });
    if (readdirSync(settings.folder).length)
      throw new SubscriptionError('not-clean', 'its working folder is not empty.');
    const o = this.options;
    const bin = o.bin ?? claudeProgram(o.env);
    if (!bin) throw new SubscriptionError('missing', 'the claude program was not found.');
    this.session = new Session(bin, settings, o.env ?? process.env, o.stopGraceMs ?? STOP_GRACE_MS);
    await this.session.clear(o.readyMs ?? READY_MS);
    return this.session;
  }

  private async step(
    session: Session,
    ask: { system?: string; prompt: string },
    ms: number,
    at: { signal?: AbortSignal | undefined; onFirstWord?: () => void },
  ): Promise<SubscriptionReply> {
    let model = '';
    let first = true;
    let limit: { until: number | undefined } | undefined;
    const r = await session.turn(
      subscriptionMessage(ask),
      (line) => {
        const event = line.event as { delta?: { type?: string } } | undefined;
        if (line.type === 'stream_event' && event?.delta?.type === 'text_delta' && first) {
          first = false;
          at.onFirstWord?.();
        }
        const said = line.message as { model?: unknown } | undefined;
        if (line.type === 'assistant' && typeof said?.model === 'string' && !said.model.startsWith('<'))
          model = said.model.slice(0, 200);
        if (line.type !== 'rate_limit_event') return;
        const info = (line.rate_limit_info ?? {}) as { status?: unknown; resetsAt?: unknown; isUsingOverage?: unknown };
        const until = typeof info.resetsAt === 'number' ? info.resetsAt * 1000 : undefined;
        if (info.status === 'rejected') limit = { until };
        if (info.isUsingOverage === true) this.held = { until: until ?? Date.now() + 5 * 3_600_000 };
      },
      ms,
      at.signal,
    );
    const text = typeof r.result === 'string' ? r.result : '';
    if (r.is_error === true || r.subtype !== 'success') {
      if (limit || saysLimit(text)) throw new SubscriptionError('limit', 'its limit is reached.', limit?.until);
      if (/not logged in|\/login|authenticat|oauth/i.test(text))
        throw new SubscriptionError('signed-out', 'the claude program is not signed in.');
      throw new SubscriptionError('failed', 'the claude program gave no answer.');
    }
    if (!text.trim()) throw new SubscriptionError('failed', 'the claude program gave an empty answer.');
    const usage = (r.usage ?? {}) as Record<string, unknown>;
    return {
      text,
      model: model || keyModel(session.key),
      inputTokens: count(usage.input_tokens),
      outputTokens: count(usage.output_tokens),
      cacheReadTokens: count(usage.cache_read_input_tokens),
      cacheWriteTokens: count(usage.cache_creation_input_tokens),
    };
  }

  /** After an answer: the conversation is emptied, and the program waits for the next question. */
  private async rest(): Promise<void> {
    const session = this.session;
    if (!session || this.closed) return;
    try {
      await session.clear(this.options.readyMs ?? READY_MS);
    } catch {
      return this.drop();
    }
    // It may have ended meanwhile, with NERV: then nothing waits.
    if (this.closed || session.gone) return this.drop();
    this.idle = setTimeout(() => void this.drop(), this.options.idleMs ?? IDLE_MS).unref();
  }

  /** Waits for its end, so there are never two. */
  private async drop(): Promise<void> {
    clearTimeout(this.idle);
    const session = this.session;
    if (!session) return;
    await session.end();
    if (this.session === session) this.session = undefined;
  }
}

const keyModel = (key: string): string => (JSON.parse(key) as string[])[1]!;
