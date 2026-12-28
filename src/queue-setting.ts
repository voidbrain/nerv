/**
 * F-268-T03 (owner 2026-12-23 "work has to be done, dont need auth card"): the owner's saved queue setting is the queue's
 * approval. What the page sends, which queues a Save changed, and the terms an approval is bound to. Plain TypeScript.
 */
import { isDeepStrictEqual } from 'node:util';
import type { QueueGrants } from './queue-grants.ts';
import { queueName, RUNNERS, runRows, type QueueRun, type Runner, type RunnerChoice } from './queue-runs.ts';
import { tierPicks } from './step-tier.ts';

/** A Save of the queues from the owner's page or phone. */
export interface QueueSetting {
  queues: number;
  runs: readonly QueueRun[];
  /** The queues as the page last read them: an old page saves nothing. */
  seen: { queues?: number; runs?: readonly QueueRun[] };
  /** The queues whose Save the owner pressed though nothing in them changed, as the page showed them. */
  save: PressedSave[];
  /** F-185-T25: the queues whose Save said that a step's tier picks the model. */
  told?: ToldTier[];
}

/** F-185-T25: a queue on its agent's default, with the strongest model a step's tier may pick, as the page said it. */
export interface ToldTier {
  queue: number;
  model: string;
}

const isTold = (v: unknown): v is ToldTier => {
  const t = v as ToldTier | null;
  return !!t && typeof t === 'object' && Number.isInteger(t.queue) && typeof t.model === 'string';
};

/** B-604: a queue whose Save was pressed, with the latest approval its line was drawn from (null: none) and its agent then. */
export interface PressedSave {
  queue: number;
  grant: string | null;
  /** B-604-T02: config queueRunner can change after the line was drawn; null (not known) is never approved. */
  agent: Runner | null;
}

const isPressed = (v: unknown): v is PressedSave => {
  const p = v as PressedSave | null;
  return (
    !!p &&
    typeof p === 'object' &&
    Object.keys(p).every((k) => ['queue', 'grant', 'agent'].includes(k)) &&
    Number.isInteger(p.queue) &&
    (p.grant === null || typeof p.grant === 'string') &&
    (p.agent === null || RUNNERS.includes(p.agent))
  );
};

/** What a queue's approval is bound to. */
export interface QueueTerms {
  runner: Runner;
  model: string;
  /** When the queue's run ends (ISO time); null: no end. */
  until: string | null;
  /** The steps the queue's run starts; null: no count. */
  steps: number | null;
  /** The queue's own total cap on the API credit, in dollars; null: none. */
  capUsd: number | null;
}

/** A Save, checked: these keys and nothing else, so a body cannot name who sent it. Its queues and runs are checked with the settings. */
export function parseQueueSetting(value: unknown): QueueSetting {
  const v = value as Record<string, unknown> | null;
  const seen = v && typeof v === 'object' ? (v.seen as QueueSetting['seen'] | null) : null;
  if (
    !v ||
    !seen ||
    typeof seen !== 'object' ||
    Object.keys(v).some((k) => !['queues', 'runs', 'seen', 'save', 'told'].includes(k)) ||
    typeof v.queues !== 'number' ||
    !Array.isArray(v.runs) ||
    !Array.isArray(v.save) ||
    !v.save.every(isPressed) ||
    (v.told !== undefined && !(Array.isArray(v.told) && v.told.every(isTold)))
  )
    throw new Error(
      'A queue save takes queues, runs, seen and save, each queue in save with the approval and agent the page showed: reload the page.',
    );
  const told = v.told as ToldTier[] | undefined;
  return { queues: v.queues, runs: v.runs as QueueRun[], seen, save: v.save, ...(told ? { told } : {}) };
}

type Queues = { queues?: number; runs?: readonly QueueRun[] };

/** The run of a queue that runs now: null when it has none of its own, undefined for a queue above the count. */
const runOf = (settings: Queues, queue: number, now: Date): QueueRun | null | undefined =>
  queue > (settings.queues ?? 0)
    ? undefined
    : (runRows(settings, now.getTime())[0]!.agents.find((a) => a.queue === queue)?.run ?? null);

/** Whether the owner chose the queue's agent for it; without a run of its own a queue has config queueRunner's. */
export const hasOwnRun = (settings: Queues, queue: number, now: Date): boolean => !!runOf(settings, queue, now);

/** The runner, model and end of a queue: its own run's, else config queueRunner. */
export function queueTerms(
  settings: Queues,
  queue: number,
  now: Date,
  fallback: RunnerChoice,
  localModel: string | undefined,
): QueueTerms {
  const run = runOf(settings, queue, now) ?? null;
  const { runner, model } = run ?? fallback;
  return {
    runner,
    model: runner === 'opencode-local' ? (localModel ?? 'default') : model,
    until: run?.until && 'at' in run.until ? new Date(run.until.at).toISOString() : null,
    steps: run?.until && 'steps' in run.until ? run.until.steps : null,
    capUsd: run?.capUsd ?? null,
  };
}

/**
 * B-602: the jobs a queue limited to N may still start; null with no limit. A queue on opencode-local runs on no Save's
 * grant, each batch on a card of its own (B-447-T06): B-602-T03 counts the steps it started since its Save.
 */
export function jobsLeft(terms: Pick<QueueTerms, 'runner' | 'steps'>, grants: QueueGrants, queue: number, now: Date) {
  return terms.runner === 'opencode-local'
    ? grants.runJobsLeft(queue, terms.steps)
    : (grants.jobLimit(queue, terms.steps, now)?.left ?? null);
}

/** The queues that run after a Save and did not run, or ran otherwise, before it. */
export function changedQueues(before: Queues, after: Queues, now: Date): number[] {
  return Array.from({ length: after.queues ?? 0 }, (_, i) => i + 1).filter(
    (q) => !isDeepStrictEqual(runOf(before, q, now), runOf(after, q, now)),
  );
}

/** The queue.set action: a queue's approval with its limits, as the Ledger keeps it. */
export interface QueueSetAction {
  queue: number;
  runner: Runner;
  model: string;
  until?: string;
  steps?: number;
  /** F-185-T25: the strongest model a step's tier may pick, when the Save said so. */
  told?: string;
  /** The base it was saved on; null where none is configured. */
  base: string | null;
  /** The dollar limits that apply to that runner, as they were at the Save: one job's, and a day's on the API credit. */
  jobUsd: number | null;
  dayUsd: number | null;
  /** The queue's own total cap; null: this Save took it away. */
  capUsd?: number | null;
}

/** queue.set's arguments, checked. */
export function parseQueueSet(value: Record<string, unknown>): QueueSetAction {
  const v = value;
  const keys = ['queue', 'runner', 'model', 'until', 'steps', 'told', 'base', 'jobUsd', 'dayUsd', 'capUsd'];
  const usd = (n: unknown) => n === null || typeof n === 'number';
  if (
    Object.keys(v).some((k) => !keys.includes(k)) ||
    !Number.isInteger(v.queue) ||
    (v.queue as number) < 1 ||
    (v.queue as number) > 8 ||
    !RUNNERS.includes(v.runner as Runner) ||
    // B-447-T06: an unsandboxed queue asks with its own cards.
    v.runner === 'opencode-local' ||
    typeof v.model !== 'string' ||
    !v.model ||
    (v.until !== undefined && (typeof v.until !== 'string' || Number.isNaN(Date.parse(v.until)))) ||
    (v.steps !== undefined && (!Number.isInteger(v.steps) || (v.steps as number) < 1)) ||
    (v.told !== undefined && (typeof v.told !== 'string' || v.model !== 'default')) ||
    (v.base !== null && typeof v.base !== 'string') ||
    !usd(v.jobUsd) ||
    !usd(v.dayUsd) ||
    (v.capUsd !== undefined && !usd(v.capUsd))
  )
    throw new Error('queue.set takes queue, runner, model, until, steps, told, base, jobUsd, dayUsd and capUsd.');
  return v as unknown as QueueSetAction;
}

/** The one message of a Save: each queue with its agent and model. It asks nothing. */
export function queuesSetText(set: readonly QueueSetAction[], language: 'en' | 'it'): string {
  const it = language === 'it';
  const list = set
    .map((s) => {
      const limits = [
        ...(s.told ? [tierPicks(s.told, language)] : []),
        ...(s.steps
          ? [`${s.steps} ${it ? (s.steps === 1 ? 'passo' : 'passi') : s.steps === 1 ? 'step' : 'steps'}`]
          : []),
        ...(s.dayUsd === null
          ? []
          : [
              it
                ? `al massimo $${s.dayUsd.toFixed(2)} al giorno sul credito API`
                : `at most $${s.dayUsd.toFixed(2)} a day on the API credit`,
            ]),
        ...(typeof s.capUsd === 'number'
          ? [
              it
                ? `al massimo $${s.capUsd.toFixed(2)} per questa coda`
                : `at most $${s.capUsd.toFixed(2)} for this queue`,
            ]
          : s.capUsd === null
            ? [it ? 'non ha più un tetto suo' : 'no longer a cap of its own']
            : []),
      ];
      return `${queueName(s.queue)}: ${s.runner}${s.model === 'default' ? '' : ` ${s.model}`}${limits.length ? ` (${limits.join(', ')})` : ''}`;
    })
    .join(', ');
  const many = set.length > 1;
  return it
    ? `Hai salvato ${list}. Da ora ${many ? 'lavorano' : 'lavora'} senza carta, ogni job entro i suoi limiti; Pausa e Stop valgono subito.`
    : `You saved ${list}. ${many ? 'They now work' : 'It now works'} with no card, each job within its limits; Pause and Stop work at once.`;
}
