/** A queue's run changed from its ⋯ menu: its agent, model, length or projects. Plain TypeScript. */
import {
  modelChoice,
  parseQueueRuns,
  queueName,
  queueRun,
  QueueRunError,
  RUNNERS,
  type QueueRun,
  type Runner,
  type RunSettings,
  type RunUntil,
} from './queue-runs.ts';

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
  parseQueueRuns([changed], [run.model]);
  return { ...settings, runs: (settings.runs ?? []).map((r) => (r === run ? changed : r)) };
}

/** F-185-T78: the projects a queue takes steps of, changed from its ⋯ menu; none: every project. Its batch stays. */
export function changeQueueProjects<S extends RunSettings>(
  settings: S,
  queue: number,
  projects: readonly string[] | undefined,
  now: number,
): S & { runs: QueueRun[] } {
  const run = queueRun(settings, queue, now);
  if (!run) throw new Error(`${queueName(queue)} has no runner of its own: its runner is config queueRunner.`);
  const { projects: _was, ...rest } = run;
  const changed: QueueRun = projects ? { ...rest, projects: [...projects] } : rest;
  parseQueueRuns([changed], [run.model]);
  return { ...settings, runs: (settings.runs ?? []).map((r) => (r === run ? changed : r)) };
}
