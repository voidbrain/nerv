/**
 * F-185-T10: a queue the owner adds with its runner, model, start time and length (the river's + Queue form). Kept
 * with the forecast settings (F-170-T10); it stays a plan until 𖣂 NERV:F-185-T04 starts and stops agents. Plain
 * TypeScript.
 */
import { CLOUD_MODELS } from './cloud-models.ts';

/** The runners F-185-T03 names. */
export const RUNNERS = ['claude', 'antigravity', 'codex', 'opencode-local'] as const;
export type Runner = (typeof RUNNERS)[number];

/**
 * Each runner's models, a pick list, never free text: "default" is the runner's own configured default. Claude and
 * Antigravity list their models by name; the others their default alone.
 */
const MODELS: Record<Runner, readonly string[]> = {
  claude: ['default', ...CLOUD_MODELS],
  // Owner 2026-12-13 (F-185-T24): Hydrogen (fast), Neon (middle), Carbon (deep reasoning); agy models prints each with
  // an effort level, the medium one is listed (assumed).
  antigravity: ['default', 'gemini-4-hydrogen-medium', 'gemini-4-neon-medium', 'gemini-4-carbon-medium'],
  codex: ['default'],
  'opencode-local': ['default'],
};

export function runnerModels(runner: Runner): readonly string[] {
  return MODELS[runner];
}

/** A queue's length: endless when absent, else a number of steps or until a time (epoch ms). */
export type RunUntil = { steps: number } | { at: number };

export interface QueueRun {
  runner: Runner;
  model: string;
  /** "now", or when it starts (epoch ms). */
  start: 'now' | number;
  until?: RunUntil;
}

/** At most this many queues run in parallel (the forecast settings' range). */
export const MAX_QUEUES = 8;

/**
 * The model a new queue of this runner uses: the named one when the runner offers it, else the one that runner used
 * last, else its default. A named model the runner does not offer is refused with the list.
 */
export function modelChoice(runner: Runner, runs: readonly QueueRun[], named?: string): string {
  const models = runnerModels(runner);
  if (named !== undefined) {
    if (!models.includes(named)) throw new Error(`${runner} offers: ${models.join(', ')}.`);
    return named;
  }
  return [...runs].reverse().find((r) => r.runner === runner)?.model ?? 'default';
}

const isTime = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

const RUN_KEYS = new Set(['runner', 'model', 'start', 'until']);

function parseRun(value: unknown): QueueRun {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !RUN_KEYS.has(k)))
    throw new Error('A queue run takes runner, model, start and until.');
  if (!RUNNERS.includes(v.runner as Runner)) throw new Error(`runner is one of ${RUNNERS.join(', ')}.`);
  const runner = v.runner as Runner;
  if (typeof v.model !== 'string') throw new Error('model is a name from the runner’s list.');
  modelChoice(runner, [], v.model);
  if (v.start !== 'now' && !isTime(v.start)) throw new Error('start is "now" or a time in epoch milliseconds.');
  const run: QueueRun = { runner, model: v.model, start: v.start };
  if (v.until !== undefined) {
    const u = v.until as Record<string, unknown> | null;
    const keys = u && typeof u === 'object' ? Object.keys(u) : [];
    if (
      keys.length === 1 &&
      keys[0] === 'steps' &&
      Number.isInteger(u!.steps) &&
      (u!.steps as number) >= 1 &&
      (u!.steps as number) <= 1000
    )
      run.until = { steps: u!.steps as number };
    else if (keys.length === 1 && keys[0] === 'at' && isTime(u!.at) && (v.start === 'now' || u!.at > v.start))
      run.until = { at: u!.at as number };
    else throw new Error('until is a number of steps, from 1 to 1000, or a time after the start.');
  }
  return run;
}
/** The saved runs, checked: at most {@link MAX_QUEUES}. */
export function parseQueueRuns(value: unknown): QueueRun[] {
  if (!Array.isArray(value) || value.length > MAX_QUEUES)
    throw new Error(`runs lists at most ${MAX_QUEUES} queue runs.`);
  return value.map(parseRun);
}

interface RunSettings {
  queues?: number;
  runs?: readonly QueueRun[];
}

/** A queue added: one that starts now joins the queues in parallel at once; a later one waits as a planned queue. */
export function addRun<S extends RunSettings>(settings: S, run: QueueRun): S & { queues: number; runs: QueueRun[] } {
  const queues = settings.queues ?? 1;
  if (run.start === 'now' && queues >= MAX_QUEUES) throw new Error(`At most ${MAX_QUEUES} queues run in parallel.`);
  return {
    ...settings,
    queues: run.start === 'now' ? queues + 1 : queues,
    runs: [...(settings.runs ?? []), run].slice(-MAX_QUEUES),
  };
}

/**
 * The queues set for a later time that has not come yet: the river draws them as planned lanes. One whose time passed
 * is no longer drawn: no agent starts it until F-185-T04.
 */
export function laterRuns(settings: RunSettings, now: number): QueueRun[] {
  return (settings.runs ?? []).filter((r) => r.start !== 'now' && r.start > now);
}

/** F-181-T17: one queue of a Run block row, with the run + Queue added for it, if any. */
export interface RunAgent {
  queue: number;
  run: QueueRun | null;
}

/** F-181-T17: a Run block row: the queues that run now, or one queue set for a later time. */
export interface RunRow {
  start: 'now' | number;
  agents: RunAgent[];
}

/**
 * F-181-T17: the Run block's rows: first the queues in parallel, which run now, the last of them the ones + Queue added
 * to start now (addRun counts them in); then each queue set for later, numbered after them as the river draws it.
 */
export function runRows(settings: RunSettings, now: number): RunRow[] {
  const queues = settings.queues ?? 1;
  const added = (settings.runs ?? []).filter((r) => r.start === 'now').slice(-queues);
  const first = queues - added.length;
  return [
    {
      start: 'now',
      agents: Array.from({ length: queues }, (_, i) => ({ queue: i + 1, run: i < first ? null : added[i - first]! })),
    },
    ...laterRuns(settings, now).map((run, i) => ({
      start: run.start,
      agents: [{ queue: queues + i + 1, run }],
    })),
  ];
}
