import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A backlog step's file, from the repository's own checkout; undefined when it cannot be read. */
export function stepFile(
  repoPath: string,
  stepId: string,
): { title?: unknown; goal?: unknown; resources?: unknown } | undefined {
  if (!/^[A-Z]-\d{3}-T\d{2}$/.test(stepId)) return undefined;
  try {
    return JSON.parse(readFileSync(join(repoPath, 'docs/work/tasks', `${stepId}.json`), 'utf8')) as object;
  } catch {
    return undefined;
  }
}

/** F-216-T13: a backlog step's title and goal, as one text; null without a step, or when it cannot be read. */
export function stepGoal(repoPath: string, stepId: string | null | undefined): string | null {
  const step = stepId ? stepFile(repoPath, stepId) : undefined;
  return [step?.title, step?.goal].filter((part) => typeof part === 'string').join('. ') || null;
}

/** B-450: a backlog step's title; undefined when it cannot be read. */
export function stepTitle(repoPath: string, stepId: string): string | undefined {
  const title = stepFile(repoPath, stepId)?.title;
  return typeof title === 'string' ? title : undefined;
}

/** B-551-T01: the files a backlog step names; none when it cannot be read. */
export function stepResources(repoPath: string, stepId: string): string[] {
  const resources = stepFile(repoPath, stepId)?.resources;
  return Array.isArray(resources) ? resources.filter((r) => typeof r === 'string') : [];
}
