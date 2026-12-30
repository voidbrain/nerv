/**
 * F-256-T16: the steps and the pages of every project's main, from the live index's clones: the keepers look in them
 * for a yes with nothing behind it, and the researcher for what is known already. Reads only. Plain TypeScript.
 */
import { inClone, mainOf } from './keeper-clones.ts';
import type { Reading } from './keeper.ts';
import { APPROVAL_PAGES, planStep, unbuiltApprovals, type PlanPage, type PlanStep } from './unbuilt-approvals.ts';

export interface Plan {
  steps: PlanStep[];
  pages: PlanPage[];
}
const TASKS = 'docs/work/tasks/';

/** Read once for each commit of a main, and let go when nobody asked for a while: together they are large. */
const plans = new Map<string, { main: string; plan: Promise<Plan> }>();
const KEEP_MS = 5 * 60_000;
let letGo: NodeJS.Timeout | undefined;

/** A project's steps and pages; null when its clone cannot be read. */
export async function planOf(clones: string, project: string): Promise<Plan | null> {
  const main = await mainOf(clones, project);
  if (!main) return null;
  clearTimeout(letGo);
  letGo = setTimeout(() => plans.clear(), KEEP_MS).unref();
  const key = `${clones}/${project}`;
  const kept = plans.get(key);
  if (kept?.main === main) return kept.plan;
  const plan = readPlan(clones, project, main);
  plans.set(key, { main, plan });
  plan.catch(() => plans.delete(key));
  return plan;
}

async function readPlan(clones: string, project: string, main: string): Promise<Plan> {
  // One read of Git gives every line of every file, each after the file's name.
  const said = await inClone(clones, project, 'grep', '-z', '-n', '-I', '-e', '', main, '--', TASKS, ...APPROVAL_PAGES)
    // It ends with 1 when the project has none of these folders.
    .catch((e: { code?: unknown }) => (e.code === 1 ? '' : Promise.reject(e as Error)));
  const files = new Map<string, string[]>();
  for (const line of said.split('\n')) {
    const [name, , ...rest] = line.split('\0');
    if (!name || !rest.length) continue;
    const path = name.slice(main.length + 1);
    const lines = files.get(path);
    if (lines) lines.push(rest.join('\0'));
    else files.set(path, [rest.join('\0')]);
  }
  const steps: PlanStep[] = [];
  const pages: PlanPage[] = [];
  for (const [path, lines] of files) {
    const text = lines.join('\n');
    if (path.startsWith(TASKS)) {
      const step = path.endsWith('.json') ? planStep(project, JSON.parse(text)) : null;
      if (step) steps.push(step);
    } else if (path.endsWith('.md')) pages.push({ project, path, text });
  }
  return { steps, pages };
}

/** The yeses of a project with nothing behind them. The step may be in any project, so all of them must be readable. */
export async function approvalReading(clones: string, project: string, projects: readonly string[]): Promise<Reading> {
  const all = [...new Set([project, ...projects])];
  const read = await Promise.all(all.map((p) => planOf(clones, p).catch(() => null)));
  const silent = all.filter((_, i) => !read[i]);
  if (silent.length)
    return { unread: `The steps of ${silent.join(', ')} cannot be read, and one may carry a yes out.` };
  return {
    found: unbuiltApprovals(
      project,
      read[all.indexOf(project)]!.pages,
      read.flatMap((p) => p!.steps),
    ),
  };
}
