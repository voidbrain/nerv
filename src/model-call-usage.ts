/**
 * Model call usage accounting: tracks brain RPCs through nervous usage records, cloud spend checks,
 * and brief settling waits for stopped or timed-out calls.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { monthStart, type CloudSpend } from './cloud-budget.ts';
import { parsePrices, type Price, type UsageObservation } from './model-usage.ts';
import type { ProcessClient } from './process-client.ts';
import type { PromptMetrics } from './prompt-samples.ts';
import { RpcFault, type Method, type ModelCall } from './rpc.ts';

/** Stopped or timed-out calls still recording usage in nervous; the next call waits briefly before reading cloudSpend. */
const settlingUsage = new WeakMap<ProcessClient, Set<Promise<void>>>();

function trackSettling(nervous: ProcessClient, work: Promise<void>): void {
  let set = settlingUsage.get(nervous);
  if (!set) {
    set = new Set();
    settlingUsage.set(nervous, set);
  }
  set.add(work);
  void work.finally(() => set.delete(work));
}

async function waitSettling(nervous: ProcessClient): Promise<void> {
  const set = settlingUsage.get(nervous);
  if (!set?.size) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([...set]),
    new Promise<void>((done) => {
      timer = setTimeout(done, 1000);
    }),
  ]).finally(() => clearTimeout(timer));
}

export async function callModelWithUsage(options: {
  home?: string;
  nervous: ProcessClient;
  brain: ProcessClient;
  method: Method;
  params: Record<string, unknown>;
  timeoutMs: number;
  /** F-216-T13: for a caller that follows its call. */
  model?: ModelCall;
  onPromptMetrics?: (metrics: PromptMetrics) => void;
  /** F-211-T03: what the route reported for this call (tokens among it), for the step that logs it. */
  onUsage?: (observation: UsageObservation | null) => void;
}): Promise<unknown> {
  await waitSettling(options.nervous);
  const id = (await options.nervous.call('usage.begin', { operation: options.method })) as string;
  // F-156: the month's estimated cloud spend goes with the call; the brain refuses a cloud call over the limit.
  const cloudSpend = (await options.nervous.call('usage.cloudSpend', { since: monthStart(new Date()) })) as CloudSpend;
  // F-090-T14: local model slots held by coding jobs (OpenCode talks to Ollama directly), counted by the brain.
  const codingLeases = (await options.nervous.call('coding.modelLeases', {}).catch(() => ({}))) as Record<
    string,
    number
  >;
  type BrainReply = {
    value?: unknown;
    failure?: string;
    accounting?: UsageObservation | null;
    /** F-158-T01: what the router decided for this call, when it decided. */
    decision?: unknown;
  };
  const finishUsage = async (reply: BrainReply): Promise<void> => {
    if (!('accounting' in reply)) return;
    let prices: Price[] = [];
    if (options.home) {
      try {
        prices = parsePrices(JSON.parse(readFileSync(join(options.home, 'model-prices.json'), 'utf8')));
      } catch {
        /* Missing/invalid rates leave cost unavailable. */
      }
    }
    const observation = reply.accounting ?? null;
    const billedModel = observation?.returnedModel ?? (observation?.estimated ? observation.requestedModel : null);
    await options.nervous.call('usage.finish', {
      id,
      observation,
      prices: prices.filter((p) => p.route === observation?.route && p.model === billedModel),
      ...(reply.decision ? { decision: reply.decision } : {}),
    });
    options.onUsage?.(observation);
  };
  let settleDone!: () => void;
  const settled = new Promise<void>((done) => {
    settleDone = done;
  });
  const onAbort = () => trackSettling(options.nervous, settled);
  options.model?.signal.addEventListener('abort', onAbort, { once: true });
  let reply: BrainReply;
  try {
    reply = (await options.brain.call(
      options.method,
      { ...options.params, cloudSpend, codingLeases },
      options.timeoutMs,
      options.model,
    )) as BrainReply;
  } catch (e) {
    if (e instanceof RpcFault && e.code === -32001 && e.late) {
      const lateFinish = e.late
        .then((late) => finishUsage(late as BrainReply))
        .catch(() => {})
        .finally(() => settleDone());
      trackSettling(options.nervous, lateFinish);
    } else {
      settleDone();
    }
    options.model?.signal.removeEventListener('abort', onAbort);
    throw e;
  }
  options.model?.signal.removeEventListener('abort', onAbort);
  if (!('accounting' in reply)) {
    settleDone();
    return reply;
  }
  const promptMetrics = (reply.value as { promptMetrics?: PromptMetrics } | undefined)?.promptMetrics;
  if (promptMetrics && options.onPromptMetrics) {
    try {
      options.onPromptMetrics(promptMetrics);
    } catch {
      /* Prompt size sampling is best-effort and never blocks planning. */
    }
  }
  try {
    await finishUsage(reply);
  } finally {
    settleDone();
  }
  if (reply.failure) throw new RpcFault(-32010, reply.failure);
  return reply.value;
}
