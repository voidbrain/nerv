import { resolve } from 'node:path';

/**
 * F-258-T05: the tools a `claude` coding job starts with. Every turn reads their descriptions again: measured
 * 2026-12-29, a start took 22,600 tokens with all of the program's tools and 8,400 with these six, and most of the
 * others are refused in a job anyway (job-commands.ts, HELPER_TOOLS).
 */
export const JOB_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash'] as const;

/** The search helper (Explore, the only one a job may start), about 2,100 tokens. */
const HELPER = ['Agent'];

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/**
 * A step's own tools, from its task file: the search helper when it reads widely, or when no task file says. Never the
 * web: a job has no leave to use it (61 of 61 searches refused in the week to 2026-12-29), so naming it only costs.
 */
export function jobTools(task: unknown): string[] {
  if (!task || typeof task !== 'object' || Array.isArray(task)) return [...JOB_TOOLS, ...HELPER];
  const step = task as Record<string, unknown>;
  const can = texts(step.capabilities);
  const wide =
    can.includes('evidence-review') ||
    can.includes('architecture-review') ||
    can.includes('security-review') ||
    (step.effort as { size?: unknown } | undefined)?.size === 'large';
  return [...JOB_TOOLS, ...(wide ? HELPER : [])];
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
