/**
 * F-185-T10: a queue the owner adds with its runner, model, start time and length (the river's + Queue form). Kept
 * with the forecast settings (F-170-T10); it stays a plan until 𖣂 NERV:F-185-T04 starts and stops agents. Plain
 * TypeScript.
 */
import { SDK_MODELS } from './cloud-models.ts';
import { claudeModels, claudeShaped } from './runner-models.ts';
import type { CodingJobSummary } from './coding-job-output.ts';

/** F-251-T01: the note of a step a Stop gave back to the order, never started by a job of the stopped queue. */
export const RELEASED_NOTE = 'released by a Stop';
/** A skipped step that no queue holds: every skip of a stopped queue, and one a Stop released, also after Resume. */
export const freeSkip = (s: { state: string; note?: string | null }, stopped: boolean): boolean =>
  s.state === 'skipped' && (stopped || s.note === RELEASED_NOTE);

/** F-185-T50: how the note of a step NERV put aside for a wait begins, in the owner's language of that moment. */
export const PUT_ASIDE = { en: 'put aside: ', it: 'messo da parte: ' } as const;

/** A skip that counts towards two in a row: what a Stop released, or NERV put aside for a wait, was never tried. */
export const realSkip = (s: { state: string; note?: string | null }): boolean =>
  s.state === 'skipped' && !freeSkip(s, false) && !Object.values(PUT_ASIDE).some((w) => s.note?.startsWith(w));

/** The runners F-185-T03 names, and claude-sdk (F-213-T04: the Agent SDK on the owner's API credit, its cost caps). */
export const RUNNERS = ['claude', 'claude-sdk', 'antigravity', 'codex', 'opencode-local'] as const;
export type Runner = (typeof RUNNERS)[number];

/**
 * Each runner's models, a pick list, never free text: "default" is the runner's own configured default. Codex lists the
 * ChatGPT models its installed CLI lists (owner 2026-12-12, "Codex chatgpt"; F-185-T24). Antigravity lists its Gemini 4
 * tiers (owner 2026-12-13, F-185-T24). Claude's come from the Models API (F-259-T03). opencode-local lists its default alone until the owner names its models.
 */
const MODELS: Record<Exclude<Runner, 'claude'>, readonly string[]> = {
  // F-213-T04: "default" is Sonnet (the job's own default); Haiku for mechanical work.
  'claude-sdk': ['default', ...SDK_MODELS],
  // Hydrogen (fast), Neon (middle), Carbon (deep reasoning), each with the effort level the owner set (2026-12-13):
  // Hydrogen and Neon at Medium, Carbon at High.
  antigravity: ['default', 'gemini-4-hydrogen-medium', 'gemini-4-neon-medium', 'gemini-4-carbon-high'],
  codex: ['default', 'gpt-6-luna', 'gpt-5.6-luna'],
  'opencode-local': ['default'],
};

export function runnerModels(runner: Runner): readonly string[] {
  return runner === 'claude' ? ['default', ...claudeModels()] : MODELS[runner];
}

/** F-185-T04: the coding job agent a runner starts; null for antigravity, which has no headless job adapter. */
export function runnerAgent(runner: Runner): 'claude' | 'claude-sdk' | 'codex' | 'opencode' | null {
  return (
    {
      claude: 'claude',
      'claude-sdk': 'claude-sdk',
      codex: 'codex',
      'opencode-local': 'opencode',
      antigravity: null,
    } as const
  )[runner];
}

/** F-185-T04: a runner and one of its models. */
export interface RunnerChoice {
  runner: Runner;
  model: string;
}

/** F-185-T04: config.json `queueRunner` when absent: the runner a queue job takes when nothing else names one. */
export const DEFAULT_QUEUE_RUNNER: RunnerChoice = { runner: 'claude', model: 'default' };

/** F-185-T04: config.json `queueRunner`, checked: a runner from the list and a model it offers. */
export function validateQueueRunner(value: unknown): RunnerChoice {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'runner' && k !== 'model'))
    throw new Error('queueRunner takes runner and model, e.g. {"runner": "claude", "model": "default"}.');
  if (!RUNNERS.includes(v.runner as Runner)) throw new Error(`queueRunner: runner is one of ${RUNNERS.join(', ')}.`);
  const runner = v.runner as Runner;
  // F-259-T03: config.json is read at every start: a name the list no longer has still reads, so NERV starts without it.
  const accepted =
    runnerModels(runner).includes(v.model as string) || (runner === 'claude' && claudeShaped(String(v.model)));
  if (typeof v.model !== 'string' || !accepted)
    throw new Error(`queueRunner: ${runner} offers: ${runnerModels(runner).join(', ')}.`);
  return { runner, model: v.model };
}

/** What a refused queue run got wrong; the + Queue form says it in the page's language (F-185-T24). */
export type QueueRunProblem = 'shape' | 'runner' | 'model' | 'start' | 'until' | 'runs' | 'parallel' | 'steps' | 'cap';

/** A refused queue run: its message in English for the API, its problem and values for the form's words. */
export class QueueRunError extends Error {
  /** The + Queue form's words for each problem (web/src/i18n.ts). */
  static readonly keys = {
    shape: 'qfErrShape',
    runner: 'qfErrRunner',
    model: 'qfErrModel',
    start: 'qfErrStart',
    until: 'qfErrUntil',
    runs: 'qfErrRuns',
    parallel: 'qfErrParallel',
    steps: 'qfErrSteps',
    cap: 'qfErrCap',
  } as const;
  readonly problem: QueueRunProblem;
  readonly values: Readonly<Record<string, string>>;
  constructor(problem: QueueRunProblem, message: string, values: Readonly<Record<string, string>> = {}) {
    super(message);
    this.problem = problem;
    this.values = values;
  }
}

/** A queue's length: endless when absent, else a number of steps or until a time (epoch ms). */
export type RunUntil = { steps: number } | { at: number };

export interface QueueRun {
  runner: Runner;
  model: string;
  /** "now", or when it starts (epoch ms). */
  start: 'now' | number;
  until?: RunUntil;
  /** F-185-T26: the steps it runs first, in their order: a bare step ID or repo:ID; then the Workshop order. */
  steps?: string[];
  /** F-185-T78: whole projects (repository ids): the queue takes every step of them an agent can start, and no other. */
  projects?: string[];
  /** F-213-T06: a claude-sdk queue's total dollar cap: once its runs together reach it, no new step starts. */
  capUsd?: number;
  /** F-213-T06: when the cap was set (epoch ms): only the spend since then counts, so a reused queue number starts at $0. */
  capSince?: number;
  /**
   * F-252-T01: a verify queue: it freezes only implemented steps whose PR or main commit merged, in Workshop order,
   * each to verify and close. It names no steps.
   */
  verify?: true;
  /**
   * B-479: the queue a "now" run belongs to, whatever the count. {@link bindRuns} sets it; a run from before has none
   * and takes its place counted from the end.
   */
  queue?: number;
}

/** F-185-T26: at most this many named steps on one queue. */
export const MAX_NAMED_STEPS = 20;
/** F-185-T78: at most this many whole projects on one queue; a project is a repository id. */
export const MAX_PROJECTS = 20;
const PROJECT_ID = /^[a-z][a-z0-9-]*$/;
const STEP_ID = /^(?:[a-z][a-z0-9-]*:)?[BF]-\d{3}-T\d{2}$/;

/** At most this many queues run in parallel (the forecast settings' range). */
export const MAX_QUEUES = 8;

/** B-448: the one name a person reads for a queue: "Q-01" for queue 1 up to "Q-08". CLI arguments and API fields keep the number. */
export function queueName(queue: number): string {
  return `Q-${String(queue).padStart(2, '0')}`;
}

/** B-448: a queue named on the command line: `1`, `Q-01` or `q-1` (case-insensitive); anything else is refused. */
export function parseQueueArg(text: string | undefined): number {
  const m = /^(?:q-)?(\d{1,2})$/i.exec(text ?? '');
  const n = m ? Number(m[1]) : 0;
  if (n < 1 || n > MAX_QUEUES)
    throw new Error(`"${text ?? ''}" is not a queue: use 1 to ${MAX_QUEUES}, or Q-01 to ${queueName(MAX_QUEUES)}.`);
  return n;
}

/**
 * The model a new queue of this runner uses: the named one when the runner offers it, else the one that runner used
 * last, else its default. A named model the runner does not offer is refused with the list.
 */
export function modelChoice(runner: Runner, runs: readonly QueueRun[], named?: string): string {
  const models = runnerModels(runner);
  if (named !== undefined) {
    if (!models.includes(named))
      throw new QueueRunError('model', `${runner} offers: ${models.join(', ')}.`, { runner, list: models.join(', ') });
    return named;
  }
  return [...runs].reverse().find((r) => r.runner === runner)?.model ?? 'default';
}

const isTime = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

const RUN_KEYS = new Set([
  'runner',
  'model',
  'start',
  'until',
  'steps',
  'projects',
  'capUsd',
  'capSince',
  'verify',
  'queue',
]);

function parseRun(value: unknown, kept: readonly string[]): QueueRun {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !RUN_KEYS.has(k)))
    throw new QueueRunError('shape', 'A queue run takes runner, model, start, until, steps and verify.');
  if (!RUNNERS.includes(v.runner as Runner))
    throw new QueueRunError('runner', `runner is one of ${RUNNERS.join(', ')}.`, { list: RUNNERS.join(', ') });
  const runner = v.runner as Runner;
  if (typeof v.model !== 'string')
    throw new QueueRunError('model', 'model is a name from the runner’s list.', {
      runner,
      list: runnerModels(runner).join(', '),
    });
  if (!(runner === 'claude' && kept.includes(v.model))) modelChoice(runner, [], v.model);
  if (v.start !== 'now' && !isTime(v.start))
    throw new QueueRunError('start', 'start is "now" or a time in epoch milliseconds.');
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
    else throw new QueueRunError('until', 'until is a number of steps, from 1 to 1000, or a time after the start.');
  }
  if (v.steps !== undefined) {
    const steps = v.steps;
    if (
      !Array.isArray(steps) ||
      steps.length < 1 ||
      steps.length > MAX_NAMED_STEPS ||
      new Set(steps).size !== steps.length ||
      steps.some((x) => typeof x !== 'string' || !STEP_ID.test(x))
    )
      throw new QueueRunError('steps', `steps lists 1 to ${MAX_NAMED_STEPS} different step IDs.`, {
        n: String(MAX_NAMED_STEPS),
      });
    run.steps = steps as string[];
  }
  if (v.projects !== undefined) {
    const p = v.projects;
    if (
      !Array.isArray(p) ||
      p.length < 1 ||
      p.length > MAX_PROJECTS ||
      new Set(p).size !== p.length ||
      p.some((x) => typeof x !== 'string' || !PROJECT_ID.test(x))
    )
      throw new QueueRunError('steps', `projects lists 1 to ${MAX_PROJECTS} different project IDs.`, {
        n: String(MAX_PROJECTS),
      });
    run.projects = p as string[];
  }
  if (v.capUsd !== undefined || v.capSince !== undefined) {
    if (
      runner !== 'claude-sdk' ||
      typeof v.capUsd !== 'number' ||
      !(v.capUsd >= 1) ||
      v.capUsd > 1000 ||
      !isTime(v.capSince)
    )
      throw new QueueRunError(
        'cap',
        'capUsd is a dollar amount from 1 to 1000 for a claude-sdk queue, with capSince (when it was set, epoch ms).',
      );
    run.capUsd = Math.round(v.capUsd * 100) / 100;
    run.capSince = v.capSince;
  }
  if (v.verify !== undefined) {
    if (v.verify !== true || run.steps || run.projects)
      throw new QueueRunError('shape', 'verify is true or left out, and a verify queue names no steps or projects.');
    run.verify = true;
  }
  if (v.queue !== undefined) {
    if (v.start !== 'now' || !isTime(v.queue) || v.queue > MAX_QUEUES)
      throw new QueueRunError('shape', `queue is a number from 1 to ${MAX_QUEUES}, on a run that starts now.`);
    run.queue = v.queue;
  }
  return run;
}
/**
 * The queue runs, checked: at most {@link MAX_QUEUES}. `kept` (F-259-T03): the Claude models the saved runs already
 * name, which stay valid when the list no longer has them; any other must be on offer.
 */
export function parseQueueRuns(value: unknown, kept: readonly string[] = []): QueueRun[] {
  if (!Array.isArray(value) || value.length > MAX_QUEUES)
    throw new QueueRunError('runs', `runs lists at most ${MAX_QUEUES} queue runs.`, { n: String(MAX_QUEUES) });
  const runs = value.map((run) => parseRun(run, kept));
  const queues = runs.flatMap((r) => r.queue ?? []);
  if (new Set(queues).size !== queues.length) throw new QueueRunError('shape', 'Each queue has one run.');
  return runs;
}

export interface RunSettings {
  queues?: number;
  runs?: readonly QueueRun[];
}

/**
 * B-479: the queue each run holds, by its place in `runs`: its own `queue`; the runs without one take the last free
 * queues, in their order. Undefined for a run set for later and for one no queue is left for.
 */
function heldQueues(runs: readonly QueueRun[], queues: number): (number | undefined)[] {
  const taken = new Set(runs.map((r) => r.queue));
  const free = Array.from({ length: queues }, (_, i) => i + 1).filter((q) => !taken.has(q));
  let unbound = runs.filter((r) => r.start === 'now' && r.queue === undefined).length;
  return runs.map((r) => {
    if (r.start !== 'now') return undefined;
    if (r.queue !== undefined) return r.queue <= queues ? r.queue : undefined;
    return free[free.length - unbound--];
  });
}

/**
 * B-479: the runs with the queue each belongs to, as they are saved, so a count change moves none. A run without one
 * that `saved` holds keeps that queue (a page from before the change). A run above the count ends with its queue.
 */
export function bindRuns(runs: readonly QueueRun[], queues: number, saved: readonly QueueRun[] = []): QueueRun[] {
  const same = (r: QueueRun) => JSON.stringify({ ...r, queue: undefined });
  const known = saved.filter((s) => s.queue !== undefined && !runs.some((r) => r.queue === s.queue));
  const named = runs.map((r) => {
    if (r.start !== 'now' || r.queue !== undefined) return r;
    const i = known.findIndex((s) => same(s) === same(r));
    return i < 0 ? r : { ...r, queue: known.splice(i, 1)[0]!.queue! };
  });
  const held = heldQueues(named, queues);
  return named.flatMap((r, i) => (r.start !== 'now' ? r : held[i] === undefined ? [] : { ...r, queue: held[i] }));
}

/** A queue added: one that starts now joins the queues in parallel at once; a later one waits as a planned queue. */
export function addRun<S extends RunSettings>(settings: S, run: QueueRun): S & { queues: number; runs: QueueRun[] } {
  const queues = settings.queues ?? 1;
  if (run.start === 'now' && queues >= MAX_QUEUES)
    throw new QueueRunError('parallel', `At most ${MAX_QUEUES} queues run in parallel.`, { n: String(MAX_QUEUES) });
  let runs = bindRuns(settings.runs ?? [], queues);
  if (runs.length >= MAX_QUEUES) {
    // B-479: the run set for the earliest time goes, never the run a queue holds now.
    const oldest = runs.filter((r) => r.start !== 'now').sort((a, b) => Number(a.start) - Number(b.start))[0];
    if (!oldest)
      throw new QueueRunError('runs', `runs lists at most ${MAX_QUEUES} queue runs.`, { n: String(MAX_QUEUES) });
    runs = runs.filter((r) => r !== oldest);
  }
  return {
    ...settings,
    queues: run.start === 'now' ? queues + 1 : queues,
    runs: [...runs, run.start === 'now' ? { ...run, queue: queues + 1 } : run],
  };
}

/**
 * The queues set for a later time that has not come yet: the river draws them as planned lanes. One whose time passed
 * is no longer drawn: no agent starts it until F-185-T04.
 */
export function laterRuns(settings: RunSettings, now: number): QueueRun[] {
  return (settings.runs ?? []).filter((r) => r.start !== 'now' && r.start > now);
}

/**
 * F-181-T39: the later queue at `index` among {@link laterRuns} (the river's dashed heads, in that order) removed from
 * the saved runs, from its queue head's ⋯ menu; every other run kept.
 */
export function removeLaterRun<S extends RunSettings>(settings: S, now: number, index: number): S {
  const later = laterRuns(settings, now);
  if (!Number.isInteger(index) || index < 0 || index >= later.length) throw new Error('index names no later queue.');
  const gone = later[index];
  return { ...settings, runs: (settings.runs ?? []).filter((r) => r !== gone) };
}

/** F-164-T93: a queue's stored control (Pause or Stop), as GET /api/queues/controls lists it. */
export interface QueueControlState {
  queue: number;
  control: 'paused' | 'stopped';
  /** F-185-T43: stopped and off the River until it is brought back. */
  removed?: true;
}
/** What a queue can be told (F-164-T93, F-185-T43). */
export type QueueControlAction = 'pause' | 'stop' | 'resume' | 'remove';

/** The control a queue has after an action; null when it runs. */
export function controlAfter(queue: number, action: QueueControlAction): QueueControlState | null {
  if (action === 'resume') return null;
  if (action === 'remove') return { queue, control: 'stopped', removed: true };
  return { queue, control: action === 'pause' ? 'paused' : 'stopped' };
}

/**
 * F-185-T24 (owner 2026-12-16, "1800 lowers"): the queue count the forecast uses: a stopped queue among those running
 * lowers it, a paused one stays counted.
 */
export function forecastQueues(queues: number, controls: readonly QueueControlState[]): number {
  return queues - controls.filter((c) => c.control === 'stopped' && c.queue <= queues).length;
}

/** B-434-T02: the numbers of the queues that run (1..queues without the stopped ones): queue 1 stopped of 3 is [2, 3]. */
export function runningQueues(queues: number, controls: readonly QueueControlState[]): number[] {
  const stopped = new Set(controls.filter((c) => c.control === 'stopped').map((c) => c.queue));
  return Array.from({ length: queues }, (_, i) => i + 1).filter((q) => !stopped.has(q));
}

/** F-185-T24: the run a queue was added with (running now or set for later), null for a queue with none. */
function queueRun(settings: RunSettings, queue: number, now: number): QueueRun | null {
  return (
    runRows(settings, now)
      .flatMap((r) => r.agents)
      .find((a) => a.queue === queue)?.run ?? null
  );
}

/** F-185-T24: what a queue's ⋯ menu offers: set for later or not, its runner's models, its control, and Stop. */
export interface QueueControls {
  later: boolean;
  /** Its runner's models; none for a queue with no run of its own (its runner is config `queueRunner`). */
  models: readonly string[];
  /** Its stored control (F-164-T93): paused or stopped offers Resume; null offers Pause. */
  control: QueueControlState['control'] | null;
  /** F-221-T04: any queue of now that is not stopped, as in its row on the Timeline. */
  stop: boolean;
  /** F-185-T43: nothing of it runs and another queue is left; above the number (B-612) only that nothing runs. */
  remove: boolean;
  /** B-612: above the number and still drawn: it starts nothing, so it offers no Pause. */
  above?: true;
}

export function queueControls(
  settings: RunSettings,
  queue: number,
  now: number,
  controls: readonly QueueControlState[],
  above = false,
  busy = false,
): QueueControls {
  const queues = settings.queues ?? 1;
  const control = controls.find((c) => c.queue === queue)?.control ?? null;
  if (above) return { later: false, models: [], control, stop: control !== 'stopped', remove: !busy, above };
  const run = queueRun(settings, queue, now);
  const later = queue > queues;
  return {
    later,
    models: run ? runnerModels(run.runner) : [],
    control,
    stop: !later && control !== 'stopped',
    remove: !later && !busy && queues - controls.filter((c) => c.removed && c.queue <= queues).length > 1,
  };
}

/** F-185-T24: a queue's model changed from its ⋯ menu; a model its runner does not offer is refused with the list. */
export function changeQueueModel<S extends RunSettings>(settings: S, queue: number, model: string, now: number): S {
  const run = queueRun(settings, queue, now);
  if (!run) throw new Error(`${queueName(queue)} has no runner of its own: its runner is config queueRunner.`);
  modelChoice(run.runner, [], model);
  return { ...settings, runs: (settings.runs ?? []).map((r) => (r === run ? { ...r, model } : r)) };
}

/**
 * F-185-T33: a queue's runner changed from its ⋯ menu, with a model that runner offers (refused with the list). The
 * queue keeps its start and length; a step already running finishes on the old runner, the next start uses the new one.
 */
export function changeQueueAgent<S extends RunSettings>(
  settings: S,
  queue: number,
  runner: Runner,
  model: string,
  now: number,
): S {
  const run = queueRun(settings, queue, now);
  if (!run) throw new Error(`queue ${queue} has no runner of its own: its runner is config queueRunner.`);
  if (!RUNNERS.includes(runner))
    throw new QueueRunError('runner', `runner is one of ${RUNNERS.join(', ')}.`, { list: RUNNERS.join(', ') });
  modelChoice(runner, [], model);
  // F-213-T06: a dollar cap belongs to a claude-sdk run; another runner drops it.
  const changed = (r: QueueRun): QueueRun => {
    if (runner === 'claude-sdk') return { ...r, runner, model };
    const { capUsd: _cap, capSince: _since, ...rest } = r;
    return { ...rest, runner, model };
  };
  return { ...settings, runs: (settings.runs ?? []).map((r) => (r === run ? changed(r) : r)) };
}

/**
 * F-185-T44: a queue's length changed from its ⋯ menu: without end (`until` left out), a number of steps, or until a
 * time still to come. The queue keeps its agent, start and named steps. The save that follows is a new approval, so a
 * number of steps counts from it.
 */
export function changeQueueLength<S extends RunSettings>(
  settings: S,
  queue: number,
  until: RunUntil | undefined,
  now: number,
): S {
  const run = queueRun(settings, queue, now);
  if (!run) throw new Error(`${queueName(queue)} has no runner of its own: its runner is config queueRunner.`);
  if (until && 'at' in until && !(until.at > now)) throw new QueueRunError('until', 'until is a time still to come.');
  const { until: _was, ...rest } = run;
  const changed: QueueRun = until ? { ...rest, until } : rest;
  parseRun(changed, [run.model]);
  return { ...settings, runs: (settings.runs ?? []).map((r) => (r === run ? changed : r)) };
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
 * F-181-T17: the Run block's rows: first the queues in parallel, which run now, each with its own run if it has one
 * (B-479: by the run's `queue`); then each queue set for later, numbered after them. `last`: the highest queue the river
 * draws, when one above the number is still there (B-612), so a later queue never takes its name.
 */
export function runRows(settings: RunSettings, now: number, last = settings.queues ?? 1): RunRow[] {
  const queues = settings.queues ?? 1;
  const runs = settings.runs ?? [];
  const held = heldQueues(runs, queues);
  return [
    {
      start: 'now',
      agents: Array.from({ length: queues }, (_, i) => ({ queue: i + 1, run: runs[held.indexOf(i + 1)] ?? null })),
    },
    ...laterRuns(settings, now).map((run, i) => ({
      start: run.start,
      agents: [{ queue: last + i + 1, run }],
    })),
  ];
}

/** F-213-T06: the total dollar cap of the run a queue number shows in any Run row, and when it was set; none if uncapped. */
export function queueCap(
  settings: RunSettings,
  now: number,
  queue: number,
): { capUsd: number; since: number } | undefined {
  const run = runRows(settings, now)
    .flatMap((row) => row.agents)
    .find((a) => a.queue === queue)?.run;
  return run?.capUsd !== undefined && run.capSince !== undefined
    ? { capUsd: run.capUsd, since: run.capSince }
    : undefined;
}

/**
 * B-368-T01: the runner that ran a queue's batch, for its head: the agent it reported (`nerv queue N start`), else the
 * newest NERV coding job on one of its steps; null with neither, and the head names the run + Queue set, if any.
 */
export function batchRunner(
  steps: readonly string[],
  jobs: readonly Pick<CodingJobSummary, 'repoId' | 'stepId' | 'agent' | 'started'>[],
  reported: string | null,
): string | null {
  if (reported) return reported;
  const ran = jobs.filter((j) => j.stepId && steps.includes(`${j.repoId}:${j.stepId}`));
  return ran.sort((a, b) => b.started.localeCompare(a.started))[0]?.agent ?? null;
}

/** F-181-T38: the words of a Run row's line (the Run block's own templates, with `{n}` and `{when}`). */
export interface RunRowWords {
  now: string;
  nowOne: string;
  later: string;
  queue: string;
}

/**
 * F-181-T38 (the approved mock's Run panel): a Run row in one line: "Run 2 agents", or a later run with its time and
 * queue, "Start 1 agent at tomorrow 01:00 · Q-03".
 */
export function runRowSummary(row: RunRow, w: RunRowWords, when: (at: number) => string): string {
  if (row.start === 'now') return row.agents.length === 1 ? w.nowOne : w.now.replace('{n}', String(row.agents.length));
  const queues = row.agents.map((a) => w.queue.replace('{n}', queueName(a.queue))).join(', ');
  return `${w.later.replace('{when}', when(row.start))} · ${queues}`;
}

/**
 * F-181-T32 (owner 2026-12-13): the Run summary, the line of the River's folded Run panel: the queues in parallel, then
 * each later run ("2 queues in parallel · Start 1 agent at tomorrow 01:00 · Q-03"). B-435-T02: a
 * stopped queue (by number) is not counted.
 */
export function runLine(
  rows: readonly RunRow[],
  w: RunRowWords & { queues: string; queuesOne: string },
  when: (at: number) => string,
  stopped: ReadonlySet<number> = new Set(),
): string {
  const n = rows[0]?.agents.filter((a) => !stopped.has(a.queue)).length ?? 0;
  return [
    n === 1 ? w.queuesOne : w.queues.replace('{n}', String(n)),
    ...rows.filter((r) => r.start !== 'now').map((r) => runRowSummary(r, w, when)),
  ].join(' · ');
}

/** F-181-T30: what a run row asks Misato about: the row and each of its agents, the chat's About line. */
export function runAbout(summary: string, agents: readonly string[]): string {
  return `${summary}: ${agents.join('; ')}`;
}
