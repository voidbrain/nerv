/**
 * F-185-T08 (docs/design/F-185-T08.md): `nerv mcp-queue --queue N`, an MCP server over stdio (newline-delimited
 * JSON-RPC 2.0) that an agent's own MCP client starts, so an agent with no shell reads and updates its batch the way
 * `nerv queue N` does. Three tools (F-185-T15: queue_report, and the closing sweep as queue_progress step "sweep") over the same QueueStore and its checks; the queue is fixed at start. The store is
 * opened for each call after the lifecycle checks run again, and closed after it. Queue progress is the agent reporting
 * on its own work, kept outside the Ledger as `nerv queue` is (owner decision 2026-12-11). Plain TypeScript.
 */
import type { Readable, Writable } from 'node:stream';
import {
  QUEUE_STEP_STATES,
  batchPrWait,
  queueBatchText,
  type QueueStepState,
  type QueueStore,
  type SweepState,
  type BatchEffort,
} from './queue-store.ts';
import type { OpenPrCount } from './queues.ts';
import { REPAIR_STEP } from './at-work.ts';
import { batchBrief, jobBrief } from './batch-brief.ts';
import { SAYS_TOO_BIG } from './queue-too-big.ts';

export interface QueueServerDeps {
  queue: number;
  /** B-437-T01: a job's own step (repository:ID), fixed at start like the queue: queue_progress reaches only it. */
  step?: string;
  /** A store for one call; closed after it. */
  open(): { queues(): QueueStore; close(): void };
  /** The CLI's start-up checks (promotion, root migration, lifecycle), run on initialize and before every call. */
  check(): void | Promise<void>;
  openPrs(repo: string): OpenPrCount;
  limit?: number;
}

const MAX_LINE = 1024 * 1024;
const MAX_PR = 10_000_000;
const PROTOCOL = '2025-06-18';

const TOOLS = [
  {
    name: 'queue_batch',
    description:
      "This queue's latest batch: each step with its state, PR and note, and the wait for open PRs; then the batch's brief, read before its first step.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'queue_progress',
    description:
      "Your progress on a step of this queue's batch: done (with its PR), skipped (with why in the note), or open again. " +
      'Step "sweep" is the closing sweep once every step is done or skipped: done names its PRs in the note.',
    inputSchema: {
      type: 'object',
      properties: {
        step: {
          type: 'string',
          maxLength: 201,
          description: 'A step of this batch, as repository:ID, or "sweep" for the closing sweep after the steps.',
        },
        state: { type: 'string', enum: [...QUEUE_STEP_STATES] },
        pr: { type: 'integer', minimum: 1, maximum: MAX_PR },
        note: { type: 'string', maxLength: 500, description: 'One line; required when skipped.' },
        tooBig: {
          type: 'boolean',
          description:
            'With skipped, only when no part of the step fits one job: NERV has it split the same day. The note says where it can be cut. A line that needs another reader, a real model or the owner does not make the rest too big: build the rest.',
        },
      },
      required: ['step', 'state'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'queue_report',
    description:
      "The batch report, once every step is done or skipped: plain text with the headings Landed, Failed, Waiting on the owner and Next batch; it replaces the latest batch's report.",
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 8000 },
        // F-185-T17: what the next batches' budget measures.
        hours: { type: 'number', exclusiveMinimum: 0, maximum: 24, description: 'The agent hours the batch took.' },
        contextOut: { type: 'boolean', description: "Your context ran out before the batch's end." },
      },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
];
const ARGUMENTS: Record<string, string[]> = {
  queue_batch: [],
  queue_progress: ['step', 'state', 'pr', 'note', 'tooBig'],
  queue_report: ['text', 'hours', 'contextOut'],
};

/** The progress a queue_progress call asks for, or why it is refused. */
function progressInput(args: Record<string, unknown>): {
  step: string;
  state: QueueStepState;
  pr: number | null;
  note: string | null;
  tooBig: boolean;
} {
  const { step, state, pr, note, tooBig = false } = args;
  if (typeof step !== 'string' || !step || step.length > 201)
    throw new Error('step is a step reference of this batch (repository:ID).');
  if (typeof state !== 'string') throw new Error('state is open, done or skipped.');
  if (pr !== undefined && (typeof pr !== 'number' || !Number.isInteger(pr) || pr < 1 || pr > MAX_PR))
    throw new Error(`pr is a whole number from 1 to ${MAX_PR}.`);
  if (note !== undefined && typeof note !== 'string') throw new Error('note is text.');
  if (typeof tooBig !== 'boolean') throw new Error('tooBig is true or false.');
  const repair = REPAIR_STEP.test(step);
  if (tooBig && (state !== 'skipped' || repair))
    throw new Error('tooBig goes with a skipped step of the backlog: a repair does a part and records the rest.');
  // A step set aside as too big in words alone would wait for somebody to read them.
  if (state === 'skipped' && !tooBig && !repair && step !== 'sweep' && SAYS_TOO_BIG.test(note ?? ''))
    throw new Error('a step too big for one job is skipped with tooBig: true; for anything else use other words.');
  return { step, state: state as QueueStepState, pr: (pr as number | undefined) ?? null, note: note ?? null, tooBig };
}

/** F-185-T17: a queue_report's hours done and context, both or neither; the store checks their values. */
function reportEffort(args: Record<string, unknown>): BatchEffort | undefined {
  if (args.hours === undefined && args.contextOut === undefined) return undefined;
  if (args.hours === undefined) throw new Error('contextOut goes with hours.');
  return { hours: args.hours as number, contextOut: (args.contextOut ?? false) as boolean };
}

/** Serves one MCP client until its input ends or a line is too long. */
export function serveQueueMcp(input: Readable, output: Writable, deps: QueueServerDeps): Promise<void> {
  const send = (m: object) => output.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const failure = (id: unknown, code: number, message: string) => send({ id: id ?? null, error: { code, message } });
  let initialized = false;

  async function call(params: unknown): Promise<object> {
    const { name, arguments: given = {} } = (params ?? {}) as { name?: unknown; arguments?: unknown };
    const refused = (why: string) => ({ content: [{ type: 'text', text: why }], isError: true });
    if (typeof name !== 'string' || !(name in ARGUMENTS)) return refused(`No tool ${String(name)}.`);
    if (typeof given !== 'object' || given === null || Array.isArray(given))
      return refused(`${name}'s arguments are an object.`);
    const args = given as Record<string, unknown>;
    const extra = Object.keys(args).find((k) => !ARGUMENTS[name]!.includes(k));
    if (extra) return refused(`${extra} is not an argument of ${name}.`);
    try {
      const progress = name === 'queue_progress' ? progressInput(args) : null;
      // F-185-T15: step "sweep" is the closing sweep, with the store's sweep rules; it takes no PR.
      if (progress?.step === 'sweep' && progress.pr !== null)
        throw new Error('a sweep takes no pr: name its PRs in the note.');
      if (progress && deps.step !== undefined && progress.step !== deps.step)
        throw new Error(`queue_progress reaches only your own step ${deps.step}, not ${progress.step}.`);
      await deps.check();
      const store = deps.open();
      try {
        const q = store.queues();
        if (progress?.step === 'sweep') q.sweep(deps.queue, progress.state as unknown as SweepState, progress.note);
        else if (progress) q.progress(deps.queue, progress.step, progress);
        // F-185-T15: the store checks the report (1 to 8000 characters, the four headings, after the steps).
        if (name === 'queue_report') q.report(deps.queue, args.text as string, new Date(), reportEffort(args));
        const b = q.current(deps.queue);
        const closing = q.closing(deps.queue);
        const wait = batchPrWait(b, deps.openPrs, deps.limit);
        return {
          content: [
            { type: 'text', text: queueBatchText(b, deps.queue, wait, closing) },
            // F-185-T09: the opening instructions step, for an agent with no shell to run `nerv queue N brief`.
            ...(name === 'queue_batch' && b
              ? [
                  {
                    type: 'text',
                    text: deps.step === undefined ? batchBrief(b) : `Your step: ${deps.step}.\n\n${jobBrief(b)}`,
                  },
                ]
              : []),
          ],
          ...(b ? { structuredContent: { ...b, prWait: wait, closing } } : {}),
        };
      } finally {
        store.close();
      }
    } catch (e) {
      return refused(e instanceof Error ? e.message : 'The call failed.');
    }
  }

  /** Answers one line; true when the connection closes after it. */
  async function handle(line: string): Promise<boolean> {
    let m: unknown;
    try {
      m = JSON.parse(line);
    } catch {
      failure(null, -32600, 'A request is one JSON-RPC object per line.');
      return false;
    }
    if (
      typeof m !== 'object' ||
      m === null ||
      Array.isArray(m) ||
      typeof (m as { method?: unknown }).method !== 'string'
    ) {
      failure(
        (m as { id?: unknown } | null)?.id,
        -32600,
        'A request is one JSON-RPC object per line; batches are not taken.',
      );
      return false;
    }
    const { id, method, params } = m as { id?: unknown; method: string; params?: { protocolVersion?: unknown } };
    if (id === undefined) return false;
    if (method === 'initialize') {
      try {
        await deps.check();
      } catch (e) {
        failure(id, -32603, e instanceof Error ? e.message : 'NERV cannot start.');
        return true;
      }
      initialized = true;
      send({
        id,
        result: {
          protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'nerv-queue', version: '1' },
        },
      });
    } else if (method === 'ping') send({ id, result: {} });
    else if (method !== 'tools/list' && method !== 'tools/call') failure(id, -32601, `No method ${method}.`);
    else if (!initialized) failure(id, -32600, 'Send initialize first.');
    else send({ id, result: method === 'tools/list' ? { tools: TOOLS } : await call(params) });
    return false;
  }

  return new Promise((resolve) => {
    let buffer = '';
    let chain = Promise.resolve();
    let ended = false;
    const finish = (destroy: boolean) => {
      if (ended) return;
      ended = true;
      if (destroy) input.destroy();
      void chain.then(() => resolve());
    };
    input.setEncoding('utf8');
    input.on('data', (d: string) => {
      if (ended) return;
      buffer += d;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (line.length > MAX_LINE) return finish(true);
        // One request at a time, in order.
        if (line)
          chain = chain.then(async () => {
            if (!ended && (await handle(line))) finish(true);
          });
      }
      if (buffer.length > MAX_LINE) finish(true);
    });
    input.on('end', () => finish(false));
    input.on('error', () => finish(false));
  });
}
