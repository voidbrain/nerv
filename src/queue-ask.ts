/**
 * F-185-T31: the queue the owner asks for in chat. Misato proposes it as `queue.change`: a new queue that starts now, or
 * another agent, model or limit of one that is on. Its card shows the whole result and binds what the queue was, and an
 * approval on the signed-in page or phone saves it as the River's Save does (src/store.ts saveQueueSetting).
 */
import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_API_CREDIT_CAPS, readConfig } from './config.ts';
import { changeQueueAgent, changeQueueLength, changeQueueModel } from './queue-run-change.ts';
import {
  addRun,
  modelChoice,
  parseQueueRuns,
  queueName,
  RUNNERS,
  runRows,
  type QueueRun,
  type Runner,
  type RunUntil,
} from './queue-runs.ts';
import type { QueueChange } from './queue-save-line.ts';
import { tierTop } from './step-tier.ts';
import type { Store } from './store.ts';

export type QueueBackend = Pick<Store, 'home' | 'forecastSettings' | 'queues' | 'queueNow' | 'saveQueueSetting'>;
interface Settings {
  queues: number;
  runs: readonly QueueRun[];
}

const settingsOf = (store: QueueBackend): Settings => {
  const { queues = 0, runs = [] } = store.forecastSettings().get();
  return { queues, runs };
};
const runOf = (settings: Settings, queue: number, now: number): QueueRun | null =>
  runRows(settings, now)[0]!.agents.find((a) => a.queue === queue)?.run ?? null;

/** The limit asked for: a number of jobs, a time, none (`noLimit`), or null when nothing was said about it. */
function limitOf(args: Record<string, unknown>, now: number): { until?: RunUntil } | null {
  const said = ['jobs', 'until', 'noLimit'].filter((k) => args[k] !== undefined);
  if (said.length > 1) throw new Error('Give one limit: jobs, until or noLimit.');
  if (args.noLimit !== undefined && args.noLimit !== true) throw new Error('noLimit is true or left out.');
  if (args.jobs !== undefined) return { until: { steps: args.jobs as number } };
  if (args.until === undefined) return said.length ? {} : null;
  const at = typeof args.until === 'string' ? Date.parse(args.until) : NaN;
  if (!(at > now)) throw new Error('until is a time still to come, ISO 8601 with an offset.');
  return { until: { at } };
}

/** The settings with the change made; the same rules as + Queue and the queue's menu. */
function changed(settings: Settings, args: Record<string, unknown>, now: number): Settings & { queue: number } {
  const limit = limitOf(args, now);
  const { runner, model } = args as { runner?: Runner; model?: string };
  if (args.queue === undefined) {
    if (runner === undefined) throw new Error(`Ask which agent the new queue uses: ${RUNNERS.join(', ')}.`);
    const run = { runner, model, start: 'now', ...limit };
    // A name that is no runner is refused by parseQueueRuns, with the list.
    if (RUNNERS.includes(runner)) run.model = modelChoice(runner, settings.runs, model);
    const next = addRun(settings, parseQueueRuns([{ ...run, model: run.model ?? '' }])[0]!);
    // addRun makes room by dropping the queue set for the earliest time: never without the owner's word.
    const later = (all: readonly QueueRun[]) => all.filter((r) => r.start !== 'now').length;
    if (later(next.runs) < later(settings.runs))
      throw new Error('The list of queues is full: ask the owner to remove one set for later on the River first.');
    return { ...next, queue: next.queues };
  }
  const queue = args.queue as number;
  if (!Number.isInteger(queue) || queue < 1 || queue > settings.queues)
    throw new Error(
      settings.queues
        ? `The queues that are on: ${Array.from({ length: settings.queues }, (_, i) => queueName(i + 1)).join(', ')}.`
        : 'No queue is on: leave queue out to add one.',
    );
  if (runner === undefined && model === undefined && !limit)
    throw new Error('Ask what to change: the agent (runner), the model, or the limit (jobs, until or noLimit).');
  let next = settings;
  if (runner !== undefined && RUNNERS.includes(runner))
    next = changeQueueAgent(next, queue, runner, modelChoice(runner, next.runs, model), now);
  else if (runner !== undefined) next = changeQueueAgent(next, queue, runner, model ?? 'default', now);
  else if (model !== undefined) next = changeQueueModel(next, queue, model, now);
  if (limit) next = changeQueueLength(next, queue, limit.until, now);
  return { ...next, queue };
}

const KEYS = ['queue', 'runner', 'model', 'jobs', 'until', 'noLimit'];

/** What Misato proposed, checked against the queues now and bound for the card. A refusal here means no card. */
export function bindQueueChange(store: QueueBackend, args: Record<string, unknown>): QueueChange {
  const other = Object.keys(args).find((k) => !KEYS.includes(k));
  if (other) throw new Error(`queue.change takes ${KEYS.join(', ')}, not ${other}.`);
  const now = store.queueNow().getTime();
  const settings = settingsOf(store);
  const next = changed(settings, args, now);
  const run = runOf(next, next.queue, now)!;
  if (run.until && 'at' in run.until && run.until.at <= now)
    throw new Error(`${queueName(next.queue)} has reached its end: ask for its new limit (jobs, until or noLimit).`);
  const told = run.model === 'default' ? tierTop(run.runner) : null;
  return {
    queue: next.queue,
    runner: run.runner,
    model: run.model,
    ...(run.until && 'steps' in run.until ? { jobs: run.until.steps } : {}),
    ...(run.until && 'at' in run.until ? { until: new Date(run.until.at).toISOString() } : {}),
    ...(told ? { told } : {}),
    ...(run.capUsd === undefined ? {} : { capUsd: run.capUsd }),
    ...(run.runner === 'claude-sdk'
      ? { dayUsd: ((store.home && readConfig(store.home).apiCredit) || DEFAULT_API_CREDIT_CAPS).dayUsd }
      : {}),
    was: args.queue === undefined ? null : runOf(settings, next.queue, now),
    grant: store.queues().grants.standing(next.queue)?.id ?? null,
  };
}

/** F-257-T01: what was proposed, without what {@link bindQueueChange} added. */
export function asAsked({
  was,
  grant: _grant,
  capUsd: _cap,
  dayUsd: _day,
  told: _told,
  queue,
  ...asked
}: Record<string, unknown>) {
  const limited = asked.jobs !== undefined || asked.until !== undefined;
  return { ...asked, ...(was === null ? {} : { queue }), ...(limited ? {} : { noLimit: true }) };
}

/** The approved card: saves the queue, unless it changed since the card was made. */
export function changeQueue(store: QueueBackend, args: Record<string, unknown>): { queue: string; saved: true } {
  const { was, grant, queue, told } = args as unknown as QueueChange;
  const now = store.queueNow().getTime();
  const before = store.forecastSettings().get();
  const settings = settingsOf(store);
  const same =
    (was === null
      ? queue === settings.queues + 1
      : queue <= settings.queues && isDeepStrictEqual(runOf(settings, queue, now), was)) &&
    (store.queues().grants.standing(queue)?.id ?? null) === grant;
  if (!same) throw new Error(`${queueName(queue)} changed since this card was made: nothing was saved. Ask again.`);
  const { queues, runs } = changed(settings, asAsked(args), now);
  const { queues: seenQueues, runs: seenRuns } = before;
  store.saveQueueSetting(
    {
      queues,
      runs,
      seen: { queues: seenQueues, runs: seenRuns },
      save: [{ queue, grant, agent: (args as unknown as QueueChange).runner }],
      ...(told ? { told: [{ queue, model: told }] } : {}),
    },
    'card',
  );
  return { queue: queueName(queue), saved: true };
}
