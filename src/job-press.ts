import type { ActionFailure } from './action-failure.ts';
import { isCodingAgent, type CodingJobAgent } from './coding-agents.ts';
import { codingJobArgs } from './coding-job-start.ts';

/**
 * F-216-T11 (owner, 2026-12-23): the owner's own press on a coding job, on the page or on a paired phone: it starts at
 * once, without an approval card. A press names a project, an agent and a step or a task, a run to try again, or a job
 * and what to change; never a tool, and nothing that only a lane or a queue may set.
 */
export type JobPress = {
  /** The page's own ID for one press: sent twice, it still starts one job. */
  press: string;
  from: 'dashboard' | 'phone';
} & JobAsk;
export type JobAsk =
  | { start: { repoId: string; agent: CodingJobAgent; model?: string } & ({ stepId: string } | { task: string }) }
  | { again: string }
  | { changes: { jobId: string; prompt: string } };

/** What a press came to: the run it started, or why nothing started. */
export interface JobPressed {
  sortieId: string;
  started?: string;
  failure?: ActionFailure;
}

/** The ledger keeps an action's arguments up to 8 KB; what is written here stays under it with the rest. */
export const MAX_TASK_BYTES = 7 * 1024;
const PRESS = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const STEP = /^[A-Z]-\d{3}-T\d{2}$/;

function fields(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object.');
  const given = Object.entries(value);
  if (given.some(([k]) => !required.includes(k) && !optional.includes(k)) || required.some((k) => !(k in value)))
    throw new Error(
      `Expected ${required.join(', ')}${optional.length ? ` and optionally ${optional.join(', ')}` : ''}.`,
    );
  for (const [k, v] of given) {
    if (typeof v !== 'string' || !v.trim()) throw new Error(`${k} must be text.`);
    const words = k === 'task' || k === 'prompt';
    if (words ? Buffer.byteLength(JSON.stringify(v)) > MAX_TASK_BYTES : v.length > 200)
      throw new Error(`${k} is too long.`);
  }
  return value as Record<string, string>;
}

/** Reads a press as the page sends it; anything else in it refuses the whole press. */
export function readJobPress(body: Record<string, unknown>, from: JobPress['from']): JobPress {
  const { press, ...ask } = body;
  if (typeof press !== 'string' || !PRESS.test(press)) throw new Error('press must be the ID of one press.');
  const [kind, ...more] = Object.keys(ask);
  if (more.length || !kind) throw new Error('A press is one of start, again and changes.');
  if (kind === 'again') return { press, from, again: fields(ask, ['again']).again! };
  if (kind === 'changes') {
    const { jobId, prompt } = fields(ask.changes, ['jobId', 'prompt']);
    return { press, from, changes: { jobId: jobId!, prompt: prompt! } };
  }
  if (kind !== 'start') throw new Error('A press is one of start, again and changes.');
  const { repoId, agent, model, stepId, task } = fields(ask.start, ['repoId', 'agent'], ['model', 'stepId', 'task']);
  if (!isCodingAgent(agent!)) throw new Error('This agent does no coding jobs.');
  if ((stepId === undefined) === (task === undefined)) throw new Error('A job needs a step or a task, one of them.');
  if (stepId !== undefined && !STEP.test(stepId)) throw new Error('The step must be a backlog step ID.');
  const base = { repoId: repoId!, agent, ...(model ? { model } : {}) };
  return { press, from, start: stepId !== undefined ? { ...base, stepId } : { ...base, task: task! } };
}

/** The action of a press, the same one that its approval card would show. */
export function pressAction(
  ask: JobAsk,
  startedWith: (run: string) => object | undefined,
): { tool: 'coding.start_job' | 'coding.followup_job'; args: Record<string, unknown> } {
  if ('changes' in ask) return { tool: 'coding.followup_job', args: { ...ask.changes } };
  if ('again' in ask) {
    const first = startedWith(ask.again);
    if (!first) throw new Error('NERV no longer knows what this job was started with: start a new job.');
    return { tool: 'coding.start_job', args: { ...first } };
  }
  const { start } = ask;
  if ('stepId' in start) return { tool: 'coding.start_job', args: { ...codingJobArgs(start) } };
  const { task, ...rest } = start;
  return { tool: 'coding.start_job', args: { ...rest, prompt: task } };
}
