import { Ajv } from 'ajv';
import { methodSchemas, type Method } from './rpc-schemas.ts';
export { methodSchemas, type Method };
export const MAX_FRAME_BYTES = 65536;
/**
 * B-189: a `tools.call` reply carries the tool's whole structured answer beside its cut text. The coordinator's
 * `work_graph` for the whole solution is ~1.6 MB at 841 nodes (measured 770 KB of structuredContent on 2026-12-02),
 * far past the 64 KiB frame, so the tools child's reply bound is raised to 4 MiB. Only tools replies use it: every
 * request, the browser and worker WebSockets, and the brain/nervous replies keep MAX_FRAME_BYTES. The bound is still
 * finite and the bytes transient (parsed, served over HTTP, freed); the tools queue holds at most MAX_CHILD_REQUESTS
 * calls, and the live-index card reads one graph at a time, so a large reply is never multiplied without limit.
 */
export const MAX_TOOL_REPLY_BYTES = 4 * 1024 * 1024;
export const MAX_RPC_CONNECTIONS = 16,
  MAX_RPC_INFLIGHT = 4;
export interface RpcError {
  code: number;
  message: string;
}
export type RpcResponse =
  | { jsonrpc: '2.0'; id: string | number | null; result: unknown }
  | { jsonrpc: '2.0'; id: string | number | null; error: RpcError };
export class RpcFault extends Error {
  readonly code: number;
  /** B-436-T10: on a timeout, the answer that may still come. */
  readonly late?: Promise<unknown>;
  constructor(code: number, message: string, late?: Promise<unknown>) {
    super(message);
    this.code = code;
    if (late) this.late = late;
  }
}
/** B-424: an owner action whose gate call outlived the bus timeout; it may still finish in its sortie, so follow that. */
export class ActionStillRunning extends RpcFault {
  readonly sortieId: string;
  constructor(sortieId: string, message: string) {
    super(-32001, message);
    this.sortieId = sortieId;
  }
}
/** F-089-T06: the nervous process refused an action before its gate (a browser click it cannot bind); the message is for Misato. */
export const REFUSED_BEFORE_GATE = -32011;
/** B-542-T03: an action was granted and started, then something failed (its result could not be recorded): it may have run. */
export const MAY_HAVE_RUN = -32012;
/** B-542-T03: the child process is gone: a call it had not answered may have run, a call not yet sent did not. */
export const PROCESS_GONE = -32013;
/** F-268-T03: the queues changed since the page read them: nothing was saved. */
export const SETTING_CHANGED = -32014;
const ajv = new Ajv({ allErrors: false, strict: true });
const validators = new Map(Object.entries(methodSchemas).map(([name, schema]) => [name, ajv.compile(schema)]));
export function validateParams(method: string, params: unknown): asserts method is Method {
  const validate = validators.get(method);
  if (!validate) throw new RpcFault(-32601, 'Method not found.');
  if (!validate(params)) throw new RpcFault(-32602, 'Invalid method parameters.');
}
export type Principal = 'interface' | 'coordinator' | 'nervous' | 'brain' | 'tools';
/** Directed edges describe permission, not routing or model capability. Deny by default. */
export const communicationGraph = [
  {
    from: 'interface',
    to: 'coordinator',
    methods: [
      'runtime.ping',
      'runtime.doctor',
      'reminders.list',
      'reminders.page',
      'inbox.history',
      'dashboard.history',
      'reminders.pending',
      'reminders.add',
      'reminders.update',
      'reminders.cancel',
      'lists.show',
      'lists.toggle',
      'lists.setDone',
      'batteries.cards',
      'batteries.register',
      'push.key',
      'push.subscribe',
      'push.unsubscribe',
      'push.status',
      'inbox.list',
      'inbox.page',
      'approvals.pending',
      'events.page',
      'sorties.list',
      'sorties.get',
    ],
  },
  {
    from: 'coordinator',
    to: 'nervous',
    methods: [
      'watch.poll',
      'watch.recover',
      'watch.claim',
      'watch.get',
      'watch.plan',
      'watch.finish',
      'context.intake',
      'instrumentality.claim',
      'instrumentality.finish',
      'instrumentality.latest',
      'dashboard.revision',
      'events.cursors',
      'usage.begin',
      'usage.finish',
      'usage.page',
      'usage.cloudSpend',
      'orchestration.modelReply',
      'coding.modelLeases',
      'coding.list',
      'coding.runs',
      'coding.output',
      'coding.actions',
      'coding.runInfo',
      'lanes.next',
      'lanes.propose',
      'queue.startStep',
      'queue.coverBatch',
      'queue.saveSetting',
      'queue.goOn',
      'policy.setSyncThreshold',
      'policy.syncThreshold',
      'queue.landGreen',
      'landing.mayMerge',
      'queue.openSweepPr',
      'queue.stopJob',
      'runtime.ping',
      'runtime.doctor',
      'reminders.list',
      'reminders.page',
      'inbox.history',
      'dashboard.history',
      'reminders.pending',
      'reminders.add',
      'reminders.update',
      'reminders.cancel',
      'reminders.done',
      'prs.watch',
      'lists.show',
      'lists.toggle',
      'lists.setDone',
      'batteries.cards',
      'batteries.register',
      'push.key',
      'push.subscribe',
      'push.unsubscribe',
      'push.forgetDevice',
      'push.status',
      'deliveries.record',
      'deliveries.state',
      'deliveries.unread',
      'deliveries.fallback',
      'push.opened',
      'inbox.read',
      'inbox.answer',
      'inbox.list',
      'inbox.brief',
      'inbox.lastBrief',
      'inbox.notice',
      'alerts.ingest',
      'alerts.reads',
      'inbox.page',
      'approvals.pending',
      'approvals.pendingIds',
      'sorties.kept',
      'approvals.hold',
      'approvals.expired',
      'approvals.decide',
      'events.page',
      'sorties.list',
      'sorties.get',
      'actions.finished',
      'actions.authorizeApproved',
      'worker.refuseApproval',
      'pilots.unmatched',
      'actions.shadowVote',
      'sorties.closedSince',
      'sorties.timings',
      'sorties.explain',
      'sorties.spear',
      'sorties.retry',
      'sorties.open',
      'sorties.finish',
      'sorties.remoteResults',
      'actions.preview',
      'actions.act',
      'printer.pause',
      'coding.press',
      'printer.resume',
      'terminal.opened',
      'terminal.closed',
      'terminal.unknown',
      'terminal.talk',
      'terminal.selection',
      'database.used',
      'file.saved',
      'git.start',
      'git.end',
      'gitSettings.open',
      'gitSettings.answer',
      'terminal.openList',
      'terminal.openSave',
      'terminal.openForget',
      'terminal.layout',
      'terminal.saveLayout',
      'terminal.changeWindow',
      'terminal.forgetUnpaired',
      'terminal.usedCommands',
      'terminal.useCommand',
      'misato.note',
      'misato.resumable',
      'misato.interrupted',
      'misato.closeInterrupted',
      'misato.context',
      'misato.older',
      'misato.question',
      'misato.ask',
      'misato.answer',
      'misato.claim',
      'misato.said',
      'memory.recall',
      'kaji.bases',
      'documents.find',
      'documents.matches',
      'openverse.search',
      'kaji.records',
      'kaji.lastSeen',
      'kaji.main',
      'kaji.outbox',
      'kaji.outboxCancels',
      'kaji.outboxAttempt',
      'kaji.outboxHeld',
      'kaji.outboxDone',
      'kaji.outboxProgress',
      'worker.open',
      'worker.close',
      'worker.claim',
      'worker.cancel',
      'worker.finish',
      'kaji.add',
      'kaji.seen',
      'milestones.health',
      'memory.lastRequest',
      'memory.list',
      'memory.add',
      'memory.edit',
      'memory.forget',
      'memory.share',
      'memory.history',
      'memory.episodes',
      'memory.exchanges',
      'memory.known',
      'memory.saveEpisode',
    ],
  },
  { from: 'coordinator', to: 'tools', methods: ['runtime.ping', 'tools.list', 'tools.call'] },
  {
    from: 'coordinator',
    to: 'brain',
    methods: [
      'runtime.ping',
      'model.complete',
      'casper.verdict',
      'misato.step',
      'misato.picture',
      'consultant.advise',
      'models.reload',
      'models.discover',
      'model.warm',
      'instrumentality.digest',
      'orchestration.turn',
      'orchestration.abort',
    ],
  },
] as const;
export function authorize(from: Principal, to: Principal, method: string): void {
  if (
    !communicationGraph.some(
      (edge) => edge.from === from && edge.to === to && (edge.methods as readonly string[]).includes(method),
    )
  )
    throw new RpcFault(-32003, 'Communication edge denied.');
}
export type RpcHandler = (method: Method, params: Record<string, unknown>) => unknown | Promise<unknown>;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const error = (id: string | number | null, code: number, message: string): RpcResponse => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});
/** Why a model call was stopped: the model took too long. */
export const SLOW = 'slow';
/** F-216-T13: a model call its caller follows: told when the model begins, after its turn came, and stopped by `signal`. */
export interface ModelCall {
  /** Aborted with `SLOW` when the model took too long, which counts against its route; else its caller wants no more. */
  signal: AbortSignal;
  began(): void;
}
/** Sent by a child process once it handles requests; the coordinator sends nothing before it (B-007). */
export const READY = { nerv: 'ready' } as const;
/** B-126-T02: sent by a child before each start-up step, so a coordinator that waited in vain can say where it stopped. */
export const startupStep = (step: string) => ({ nerv: 'starting', step }) as const;
export async function dispatchRpc(value: unknown, handler: RpcHandler): Promise<RpcResponse | undefined> {
  if (
    !object(value) ||
    value.jsonrpc !== '2.0' ||
    typeof value.method !== 'string' ||
    Object.keys(value).some((k) => !['jsonrpc', 'method', 'params', 'id'].includes(k)) ||
    ('id' in value &&
      value.id !== null &&
      typeof value.id !== 'string' &&
      !(typeof value.id === 'number' && Number.isSafeInteger(value.id)))
  )
    return error(null, -32600, 'Invalid Request.');
  const id = value.id as string | number | null;
  const notification = !('id' in value);
  try {
    const params = value.params ?? {};
    validateParams(value.method, params);
    const result = await handler(value.method, params as Record<string, unknown>);
    return notification ? undefined : { jsonrpc: '2.0', id, result: result ?? null };
  } catch (e) {
    return notification
      ? undefined
      : error(id, e instanceof RpcFault ? e.code : -32603, e instanceof RpcFault ? e.message : 'Internal error.');
  }
}
export async function handleFrame(text: string, handler: RpcHandler): Promise<RpcResponse | RpcResponse[] | undefined> {
  if (Buffer.byteLength(text) > MAX_FRAME_BYTES) return error(null, -32600, 'Frame too large.');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return error(null, -32700, 'Parse error.');
  }
  if (Array.isArray(value)) {
    if (!value.length || value.length > 16) return error(null, -32600, 'Invalid batch.');
    const replies: RpcResponse[] = [];
    for (const item of value) {
      const response = await dispatchRpc(item, handler);
      if (response) replies.push(response);
    }
    return replies.length ? replies : undefined;
  }
  return dispatchRpc(value, handler);
}
