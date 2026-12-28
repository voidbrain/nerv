import { ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
/**
 * Node flags for every NERV process: trust the operating system's certificates as well as Node's own, so HTTPS works
 * behind TLS-inspecting networks (company laptops). Kept equal to package.json "start" and the service units by test.
 */
export const NODE_FLAGS = ['--use-system-ca'] as const;
/** How long a caller waits for a child's READY before giving up (nothing is sent before it). */
export const STARTUP_MS = 30_000;
export const MAX_CHILD_REQUESTS = 32;
/** B-436-T01: reads whose concurrent identical calls share one request, retried once when late or refused. */
const SHARED_READS: ReadonlySet<Method> = new Set<Method>(['approvals.pending']);
/**
 * B-436-T07: calls of the nervous child that only read (push.key makes its key once). While one is unanswered in the child, also after its
 * caller timed out, the same one joins it, so a stalled child holds one place for it. The nervous child answers in order,
 * so a joined answer is never older than a write that was already answered. A write is never in this list.
 */
const JOINED_READS: ReadonlySet<Method> = new Set<Method>([
  'alerts.reads',
  'approvals.expired',
  'approvals.pending',
  'approvals.pendingIds',
  'batteries.cards',
  'coding.list',
  'coding.modelLeases',
  'coding.output',
  'dashboard.history',
  'dashboard.revision',
  'deliveries.state',
  'documents.find',
  'events.cursors',
  'events.page',
  'inbox.history',
  'inbox.lastBrief',
  'inbox.list',
  'inbox.page',
  'instrumentality.latest',
  'kaji.bases',
  'kaji.lastSeen',
  'kaji.main',
  'kaji.records',
  'lists.show',
  'memory.episodes',
  'memory.exchanges',
  'memory.history',
  'memory.list',
  'misato.older',
  'pilots.unmatched',
  'push.key',
  'push.status',
  'reminders.list',
  'reminders.page',
  'reminders.pending',
  'runtime.doctor',
  'runtime.ping',
  'sorties.closedSince',
  'sorties.explain',
  'sorties.get',
  'sorties.list',
  'sorties.remoteResults',
  'sorties.timings',
  'usage.cloudSpend',
  'usage.page',
  'watch.get',
]);
const READ_RETRY_MS = 250;
const READ_WARN_EVERY_MS = 60_000;
/** B-126-T02: how much of a child's error output a not-ready error quotes. */
const STDERR_TAIL_CHARS = 4000;
const STDERR_TAIL_LINES = 8;
import { randomUUID } from 'node:crypto';
import type { PieceMessage } from './orchestration-link.ts';
import {
  MAX_FRAME_BYTES,
  MAX_TOOL_REPLY_BYTES,
  READY,
  validateParams,
  authorize,
  type Method,
  type ModelCall,
  PROCESS_GONE,
  RpcFault,
  SLOW,
} from './rpc.ts';
import { killChild } from './kill-child.ts';
/** How long a child has to end after SIGTERM; and more, while it ends a resumed coding session (B-608). */
const END_MS = 2000;
const RESUME_END_MS = 2500;
/** B-586-T04: optional start-retry settings for a child that may fail to start (such as tools under EMFILE). */
export interface ProcessClientOptions {
  /** Pauses in ms before each retry after a failed start; empty or omitted means no retry. */
  retryPausesMs?: readonly number[];
  /** Where retry and give-up lines are written; defaults to `console.error`. */
  log?: (message: string) => void;
}
interface ChildAttempt {
  child: ChildProcess;
  ready: Promise<boolean>;
  isReady: boolean;
  closed: boolean;
  resuming: boolean;
  startedAt: number;
  stderrTail: string;
  stderrDone: Promise<void>;
  lastStep?: { step: string; atMs: number };
  startError?: string;
  pending: Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; began?: () => void }>;
}
export class ProcessClient {
  readonly role: 'nervous' | 'brain' | 'tools';
  private readonly entry: URL;
  private readonly args: string[];
  private timeoutMs: number;
  private readonly startupMs: number;
  private readonly retryPausesMs: readonly number[];
  private readonly log: (message: string) => void;
  private current: ChildAttempt;
  private closing = false;
  private startFailures = 0;
  private retryTimer?: NodeJS.Timeout;
  /** B-436-T07: the unanswered reads in the child, by method and parameters. */
  private readonly unanswered = new Map<string, Promise<unknown>>();
  private waiting = 0;
  /** B-436-T01: the shared read in flight per method and parameters, and when each method last warned. */
  private readonly reads = new Map<string, Promise<unknown>>();
  private readonly warned = new Map<string, { atMs: number; quiet: number }>();
  /** F-148-T02: the brain's list of model calls in flight, sent on every change without being asked. */
  onThinking?: (entries: unknown) => void;
  /** F-138-T02: the brain's cloud key accepted (ok) or refused by the provider. */
  onCloudKey?: (ok: boolean) => void;
  /** F-193-T13: a plan piece's model call, or its abort, from the nervous process. */
  onPiece?: (message: PieceMessage) => void;
  get child(): ChildProcess {
    return this.current.child;
  }
  /** Settles once the child says it is ready (READY), or when it exits or fails to start. A call's own timer starts only
     after this, so a slow start-up (a busy machine, the first run after boot) never counts against the call (B-007). */
  private get ready(): Promise<boolean> {
    return this.current.ready;
  }
  constructor(
    entry: URL,
    args: string[],
    role: 'nervous' | 'brain' | 'tools',
    timeoutMs = 5000,
    startupMs = STARTUP_MS,
    options: ProcessClientOptions = {},
  ) {
    this.entry = entry;
    this.args = args;
    this.role = role;
    this.timeoutMs = timeoutMs;
    this.startupMs = startupMs;
    this.retryPausesMs = options.retryPausesMs ?? [];
    this.log = options.log ?? ((message) => console.error(message));
    this.current = this.startAttempt();
  }
  private startAttempt(): ChildAttempt {
    let settle: (ok: boolean) => void = () => {};
    const ready = new Promise<boolean>((done) => {
      settle = done;
    });
    let child: ChildProcess;
    let syncError: Error | undefined;
    try {
      // Explicit small environment: no provider/API/root token passed to children. Same-user process isolation is NOT a sandbox.
      child = fork(this.entry, this.args, {
        // B-126-T02: error output is piped (and passed on to ours unchanged) so a failed start can quote its last lines.
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        env: {
          PATH: process.env.PATH ?? '',
          LANG: process.env.LANG ?? 'C.UTF-8',
          // B-431: HOME, so a coding job finds the agents in the user's tool folders (~/.local/bin) and their logins.
          ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
          // B-441-T12 review: XDG_CACHE_HOME, so the queue finds merge-when-green's lock where the tool writes it.
          ...(process.env.XDG_CACHE_HOME ? { XDG_CACHE_HOME: process.env.XDG_CACHE_HOME } : {}),
          // F-268-T07: the usage store this process reads, so Go on anyway sees the window that holds the queues.
          ...(process.env.NERV_WORK_USAGE_STORE ? { NERV_WORK_USAGE_STORE: process.env.NERV_WORK_USAGE_STORE } : {}),
          // F-121-T02: children of a test run know it, so they refuse to open desktop apps (src/slicer.ts).
          ...(process.env.NODE_TEST_CONTEXT || process.env.NERV_TEST_RUNNER ? { NERV_TEST_RUNNER: '1' } : {}),
          // F-143-T05: a test's own Openverse, which src/test-drivers.ts takes only under the test runner.
          // F-154-T08: a stand-in for the claude program, likewise.
          ...(process.env.NERV_TEST_CLAUDE ? { NERV_TEST_CLAUDE: process.env.NERV_TEST_CLAUDE } : {}),
          ...(process.env.NODE_TEST_CONTEXT && process.env.NERV_TEST_OPENVERSE_API
            ? { NERV_TEST_OPENVERSE_API: process.env.NERV_TEST_OPENVERSE_API }
            : {}),
        },
        execArgv: [...NODE_FLAGS],
      });
    } catch (error) {
      if (!this.retryPausesMs.length) throw error;
      child = new (ChildProcess as unknown as new () => ChildProcess)();
      syncError = error instanceof Error ? error : new Error(String(error));
    }
    const attempt: ChildAttempt = {
      child,
      ready,
      isReady: false,
      closed: false,
      resuming: false,
      startedAt: Date.now(),
      stderrTail: '',
      stderrDone: Promise.resolve(),
      pending: new Map(),
    };
    const stderr = child.stderr;
    if (stderr) {
      attempt.stderrDone = new Promise<void>((done) => {
        stderr.once('close', done);
        stderr.once('error', () => done());
      });
      stderr.on('data', (chunk: Buffer) => {
        process.stderr.write(chunk);
        attempt.stderrTail = (attempt.stderrTail + chunk.toString('utf8')).slice(-STDERR_TAIL_CHARS);
      });
    }
    child.on('message', (value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return;
      const step = (value as { nerv?: unknown; step?: unknown }).step;
      if ((value as { nerv?: unknown }).nerv === 'starting' && typeof step === 'string') {
        attempt.lastStep = { step: step.slice(0, 80), atMs: Date.now() - attempt.startedAt };
        return;
      }
      const resume = value as { nerv?: unknown; on?: unknown };
      if (resume.nerv === 'resuming') {
        attempt.resuming = resume.on === true;
        return;
      }
      const auth = value as { nerv?: unknown; credential?: unknown; ok?: unknown };
      if (auth.nerv === 'auth') {
        if (this.role === 'brain' && auth.credential === 'cloud' && typeof auth.ok === 'boolean')
          this.onCloudKey?.(auth.ok);
        return;
      }
      const asked = value as PieceMessage;
      if (asked.nerv === 'piece-ask' || asked.nerv === 'piece-abort') {
        if (this.role === 'nervous' && typeof asked.id === 'string') this.onPiece?.(asked);
        return;
      }
      if ((value as { nerv?: unknown }).nerv === 'thinking') {
        this.onThinking?.((value as { entries?: unknown }).entries);
        return;
      }
      if ((value as { nerv?: unknown }).nerv === 'began') {
        attempt.pending.get(String((value as { id?: unknown }).id))?.began?.();
        return;
      }
      if ((value as { nerv?: unknown }).nerv === READY.nerv) {
        attempt.isReady = true;
        this.startFailures = 0;
        settle(true);
        return;
      }
      const reply = value as Record<string, unknown>;
      if (reply.jsonrpc !== '2.0' || typeof reply.id !== 'string') return;
      const pending = attempt.pending.get(reply.id);
      if (!pending) return;
      attempt.pending.delete(reply.id);
      // B-189: a tools reply may carry a whole structured MCP answer (~1.6 MB work_graph); other roles keep the frame.
      const replyBound = this.role === 'tools' ? MAX_TOOL_REPLY_BYTES : MAX_FRAME_BYTES;
      if (Buffer.byteLength(JSON.stringify(reply)) > replyBound) {
        pending.reject(new RpcFault(-32005, 'Child response exceeds IPC bound.'));
        return;
      }
      if ('error' in reply) {
        const e = reply.error as { code?: number; message?: string };
        pending.reject(new RpcFault(e?.code ?? -32603, e?.message ?? 'Child error.'));
      } else if ('result' in reply) pending.resolve(reply.result);
      else pending.reject(new Error('Invalid child response.'));
    });
    let startHandled = false;
    const fail = (error?: Error) => {
      if (error && !attempt.isReady && !attempt.startError) attempt.startError = error.message;
      attempt.closed = true;
      settle(false);
      for (const p of attempt.pending.values())
        p.reject(new RpcFault(PROCESS_GONE, `${this.role} process unavailable.`));
      attempt.pending.clear();
      if (!startHandled && !attempt.isReady) {
        startHandled = true;
        this.retryAfterFailedStart(attempt);
      }
    };
    child.once('exit', () => fail());
    // B-586-T03: each one: a later error (a signal that could not be sent) must not go unheard either.
    child.on('error', (error) => fail(error));
    child.once('disconnect', () => fail());
    if (syncError) fail(syncError);
    return attempt;
  }
  /** B-586-T04: retries only a failed start (never a process that became ready), with growing pauses up to the limit. */
  private retryAfterFailedStart(attempt: ChildAttempt): void {
    if (!this.retryPausesMs.length || this.closing) return;
    const pauseMs = this.retryPausesMs[this.startFailures];
    this.startFailures++;
    const why =
      attempt.startError ??
      (attempt.child.signalCode
        ? `signal ${attempt.child.signalCode}`
        : attempt.child.exitCode !== null
          ? `exit ${attempt.child.exitCode}`
          : 'did not become ready');
    if (pauseMs === undefined) {
      this.log(`${this.role} process could not start after ${this.startFailures} attempts (${why}); giving up.`);
      return;
    }
    const maxAttempts = this.retryPausesMs.length + 1;
    this.log(
      `${this.role} process could not start (${why}); trying again in ${pauseMs} ms (attempt ${this.startFailures + 1} of ${maxAttempts}).`,
    );
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.closing) return;
      if (attempt.child.pid !== undefined && attempt.child.exitCode === null && attempt.child.signalCode === null)
        killChild(attempt.child, 'SIGTERM');
      this.current = this.startAttempt();
    }, pauseMs);
  }
  async call(
    method: Method,
    params: Record<string, unknown> = {},
    timeoutMs = this.timeoutMs,
    model?: ModelCall,
  ): Promise<unknown> {
    authorize('coordinator', this.role, method);
    validateParams(method, params);
    if (!SHARED_READS.has(method)) return this.send(method, params, timeoutMs, model);
    // B-436-T01: pollers asking the same while a read is in flight join it (with its timeout) and get their own copy.
    const key = `${method} ${JSON.stringify(params)}`;
    let read = this.reads.get(key);
    if (!read) {
      read = this.readWithRetry(method, params, timeoutMs).finally(() => this.reads.delete(key));
      this.reads.set(key, read);
    }
    return structuredClone(await read);
  }
  /** B-436-T01: a read that timed out (-32001) or was refused (-32004) is asked once more; the log warns once a minute. */
  private async readWithRetry(method: Method, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    try {
      return await this.send(method, params, timeoutMs);
    } catch (e) {
      if (!(e instanceof RpcFault) || (e.code !== -32001 && e.code !== -32004) || this.closing || this.current.closed)
        throw e;
      this.warnLate(method, e.message);
      await new Promise((done) => setTimeout(done, READ_RETRY_MS));
      return this.send(method, params, timeoutMs);
    }
  }
  private warnLate(method: Method, reason: string) {
    const now = Date.now();
    const last = this.warned.get(method);
    if (last && now - last.atMs < READ_WARN_EVERY_MS) {
      last.quiet++;
      return;
    }
    const more = last?.quiet ? ` (${last.quiet} more since the last warning)` : '';
    console.warn(`${this.role} ${method} late, retrying once: ${reason}${more}`);
    this.warned.set(method, { atMs: now, quiet: 0 });
  }
  private async send(
    method: Method,
    params: Record<string, unknown>,
    timeoutMs: number,
    model?: ModelCall,
  ): Promise<unknown> {
    const attempt = this.current;
    if (this.closing || attempt.closed || !attempt.child.connected)
      throw new RpcFault(PROCESS_GONE, `${this.role} process unavailable.`);
    const key = this.role === 'nervous' && JOINED_READS.has(method) ? `${method} ${JSON.stringify(params)}` : '';
    const join = () => {
      const same = this.unanswered.get(key);
      return same && this.inTime(same, method, timeoutMs).then((v) => structuredClone(v));
    };
    const joined = join();
    if (joined) return joined;
    if (this.waiting + attempt.pending.size >= MAX_CHILD_REQUESTS) throw new RpcFault(-32004, 'Process queue is full.');
    this.waiting++;
    let sent = false;
    try {
      if (!attempt.isReady) {
        let timer: NodeJS.Timeout | undefined;
        const ok = await Promise.race([
          attempt.ready,
          new Promise<false>((done) => {
            timer = setTimeout(() => done(false), this.startupMs);
          }),
        ]);
        clearTimeout(timer);
        if (!ok)
          throw new RpcFault(
            -32006,
            `${this.role} process not ready; nothing was sent. ${await this.whyNotReady(attempt)}`,
          );
        if (this.closing || attempt.closed || !attempt.child.connected)
          throw new RpcFault(PROCESS_GONE, `${this.role} process unavailable.`);
        // Asked while the child was starting: another caller may have sent the same read since.
        const started = join();
        if (started) return await started;
      }
      const id = randomUUID(),
        request = { jsonrpc: '2.0', id, method, params };
      if (Buffer.byteLength(JSON.stringify(request)) > MAX_FRAME_BYTES) throw new RpcFault(-32600, 'Frame too large.');
      // The child answers a stopped call as failed; one that has ended knows the id no more.
      const stop = () =>
        attempt.child.connected &&
        attempt.child.send({ nerv: 'cancel', id, ...(model?.signal.reason === SLOW ? { reason: SLOW } : {}) });
      const answer = new Promise<unknown>((resolve, reject) => {
        attempt.pending.set(id, { resolve, reject, ...(model ? { began: () => model.began() } : {}) });
        sent = true;
        this.waiting--;
        attempt.child.send(request, (error) => {
          if (error) {
            const p = attempt.pending.get(id);
            if (p) {
              attempt.pending.delete(id);
              // B-542-T03: the child never got it, so nothing ran.
              p.reject(new RpcFault(-32006, `${this.role} process unavailable; nothing was sent. ${error.message}`));
            }
          }
        });
        if (model?.signal.aborted) stop();
        else model?.signal.addEventListener('abort', stop, { once: true });
      });
      if (key) {
        this.unanswered.set(key, answer);
        const answered = () => void this.unanswered.delete(key);
        answer.then(answered, answered);
      }
      // Nobody waits any more after a model call's limit: it must not reach the model later.
      const value = await this.inTime(answer, method, timeoutMs, model && stop);
      return key ? structuredClone(value) : value;
    } finally {
      if (!sent) this.waiting--;
    }
  }
  /** Each caller's own limit on an answer. The request keeps its place in the child until it is answered. */
  private async inTime(
    answer: Promise<unknown>,
    method: Method,
    timeoutMs: number,
    late?: () => void,
  ): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        answer,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            late?.();
            reject(
              new RpcFault(
                -32001,
                `${this.role} ${method} timed out after ${timeoutMs} ms; outcome may be unknown.`,
                answer,
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  /** B-126-T02: how the child stands when it did not become ready: its exit code and signal, or that it is still
     running at the deadline, with the last lines of its error output. */
  private async whyNotReady(attempt: ChildAttempt): Promise<string> {
    const waited = Date.now() - attempt.startedAt;
    const brief = (ms: number) => new Promise<void>((done) => setTimeout(done, ms).unref());
    // A child that ended says so on 'disconnect' before 'exit' sets its code; its last output may still be in the pipe.
    if (attempt.closed) {
      if (attempt.child.exitCode === null && attempt.child.signalCode === null && attempt.child.pid !== undefined)
        await Promise.race([once(attempt.child, 'exit'), brief(1000)]);
      await Promise.race([attempt.stderrDone, brief(500)]);
    }
    const exited = attempt.child.exitCode !== null || attempt.child.signalCode !== null;
    const state = attempt.startError
      ? `It did not start after ${waited} ms (${attempt.startError})`
      : exited
        ? `It ${attempt.child.signalCode ? `was ended by signal ${attempt.child.signalCode}` : `exited with code ${attempt.child.exitCode}`} after ${waited} ms`
        : attempt.child.pid === undefined
          ? `It did not start after ${waited} ms`
          : attempt.closed
            ? `It closed its channel after ${waited} ms; still running (pid ${attempt.child.pid})`
            : `It sent no READY after ${this.startupMs} ms; still running (pid ${attempt.child.pid})`;
    const lines = attempt.stderrTail
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^(at |\^+$|Node\.js v|node:internal|\{$|\}$)/.test(l))
      .slice(-STDERR_TAIL_LINES);
    const output = lines.length ? lines.join(' | ') : 'none';
    const step = attempt.lastStep
      ? `last start-up step: ${attempt.lastStep.step}, reported ${attempt.lastStep.atMs} ms after start`
      : 'no start-up step reported';
    return `${state}; ${step}; last error output: ${output}${output.endsWith('.') ? '' : '.'}`;
  }
  /** B-608-T04: ends a coding session that is being resumed, beside the rest of the closing; `now`: kills it at once. */
  stopResumes(now = false): void {
    if (this.current.child.connected) this.current.child.send({ nerv: 'stop-resumes', now }, () => undefined);
  }
  /**
   * SIGTERM, SIGKILL after 2 s; resolves on exit, or 2 s after SIGKILL at the latest (B-118: never waits forever).
   * B-608: SIGKILL after 4.5 s while a resumed session runs, which ends in 3 s. macOS kills the service 5 s after its
   * signal (launchd's default; NERV's definition names no other time): what is left then is ended at the next start.
   */
  async close(): Promise<void> {
    this.closing = true;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    const attempt = this.current;
    if (attempt.child.exitCode !== null || attempt.child.signalCode !== null || attempt.child.pid === undefined) return;
    await new Promise<void>((resolve) => {
      let last: NodeJS.Timeout | undefined;
      const kill = () => {
        killChild(attempt.child, 'SIGKILL');
        last = setTimeout(resolve, 2000);
      };
      let timer = setTimeout(() => {
        if (attempt.resuming) timer = setTimeout(kill, RESUME_END_MS);
        else kill();
      }, END_MS);
      attempt.child.once('exit', () => {
        clearTimeout(timer);
        clearTimeout(last);
        resolve();
      });
      killChild(attempt.child, 'SIGTERM');
    });
  }
}
