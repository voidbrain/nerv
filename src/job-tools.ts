import { resolve } from 'node:path';

/**
 * F-258-T05: the tools a `claude` coding job starts with. Every turn reads their descriptions again: measured
 * 2026-12-29, a start took 22,600 tokens with all of the program's tools and 8,400 with these six, and most of the
 * others are refused in a job anyway (job-commands.ts, HELPER_TOOLS).
 */
export const JOB_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash'] as const;

/** The search helper (Explore, the only one a job may start), about 2,100 tokens. */
const HELPER = ['Agent'];
/** About 800 tokens. */
const WEB = ['WebSearch', 'WebFetch'];

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/**
 * A step's own tools, from its task file: the search helper when it reads widely, the web when it names a page or
 * weighs evidence. Without a task file nobody can tell, so the job keeps both.
 */
export function jobTools(task: unknown): string[] {
  if (!task || typeof task !== 'object' || Array.isArray(task)) return [...JOB_TOOLS, ...HELPER, ...WEB];
  const step = task as Record<string, unknown>;
  const can = texts(step.capabilities);
  const evidence = can.includes('evidence-review');
  const wide =
    evidence ||
    can.includes('architecture-review') ||
    can.includes('security-review') ||
    (step.effort as { size?: unknown } | undefined)?.size === 'large';
  const web = evidence || [...texts(step.acceptance), ...texts(step.resources)].some((s) => /https?:\/\//.test(s));
  return [...JOB_TOOLS, ...(wide ? HELPER : []), ...(web ? WEB : [])];
}

/** The tools of each running job, by worktree: from its step as committed, never from what the job writes there. */
const running = new Map<string, string[]>();

/** Keeps a starting job's tools; the answer forgets them when it has ended. */
export function keepJobTools(worktree: string, task: unknown): () => void {
  const key = resolve(worktree);
  running.set(key, jobTools(task));
  return () => void running.delete(key);
}

export const toolsOfJob = (worktree: string): string[] => running.get(resolve(worktree)) ?? jobTools(undefined);
