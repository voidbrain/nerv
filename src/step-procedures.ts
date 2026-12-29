import { repoGit } from './coding-job.ts';

/** B-523-T01: the most procedure files a step job is told to read. */
const PROCEDURES_MAX = 6;

/** B-523-T01: which of `files` are regular files in `commit` (a link or folder is not). */
async function committedFiles(repoPath: string, commit: string, files: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!files.length) return found;
  for (const entry of (await repoGit(repoPath, 'ls-tree', '-z', commit, '--', ...files)).split('\0')) {
    const m = /^100(?:644|755) blob ([0-9a-f]+)\t(.+)$/.exec(entry);
    if (m) found.set(m[2]!, m[1]!);
  }
  return found;
}

/** B-523-T01: a regular file's text as committed in `commit`; null when it is missing, a link or a folder. */
export async function committedFile(repoPath: string, commit: string, file: string): Promise<string | null> {
  try {
    const blob = (await committedFiles(repoPath, commit, [file])).get(file);
    return blob ? await repoGit(repoPath, 'cat-file', 'blob', blob) : null;
  } catch {
    return null;
  }
}

/** A backlog step's task file as committed at the job's start; undefined without a step, or a file that reads as one. */
export async function stepTask(
  repoPath: string,
  start: string | undefined,
  stepId: string | undefined,
): Promise<unknown> {
  if (!start || !stepId || !/^[A-Z]-\d{3}-T\d{2}$/.test(stepId)) return undefined;
  try {
    const task: unknown = JSON.parse((await committedFile(repoPath, start, `docs/work/tasks/${stepId}.json`)) ?? '');
    return task ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * B-523-T01: the procedure files a backlog step triggers, from its task file's resources and AGENTS.md as committed at
 * the job's start: the backlog rules for a record (`docs/work/`), each row of AGENTS.md's procedure table whose trigger
 * names a folder the resources reach (the style guide with the Angular rules), and the coverage guide for `test/`. Only
 * relative regular files under `docs/` in that commit, at most PROCEDURES_MAX; the prompt is unchanged when the step
 * has no task file or triggers none.
 */
export async function withStepProcedures(
  prompt: string,
  repoPath: string,
  start: string | undefined,
  agentsMd: string | null,
  task: unknown,
): Promise<string> {
  const resources = (task as { resources?: unknown } | undefined)?.resources;
  if (!start || !Array.isArray(resources)) return prompt;
  const reaches = (folder: string) => resources.some((r) => typeof r === 'string' && r.startsWith(folder));
  const files = reaches('docs/work/') ? ['docs/BACKLOG-RULES.md'] : [];
  for (const [, trigger, file] of (agentsMd ?? '').matchAll(/^\|([^|]+)\|\s*\[[^\]]+\]\(([^)\s]+)\)/gm))
    if ([...trigger!.matchAll(/`([^`]+\/)`/g)].some(([, folder]) => reaches(folder!))) {
      files.push(file!);
      if (file === 'docs/agents/angular.md') files.push('docs/STYLE-GUIDE.md');
    }
  if (reaches('test/')) files.push('docs/agents/coverage-guide.md');
  // Review of #2344: AGENTS.md is the repository's text, so a named file must be a relative regular file under docs/
  // (no `..`, no link), and at most PROCEDURES_MAX are named.
  const named = [...new Set(files)].filter((f) => /^docs\/[\w./-]+$/.test(f) && !f.split('/').includes('..'));
  const regular = await committedFiles(repoPath, start, named).catch(() => new Map<string, string>());
  const found = named.filter((f) => regular.has(f)).slice(0, PROCEDURES_MAX);
  return found.length
    ? `${prompt}\n\nProcedures this step triggers (from its task file's resources; AGENTS.md, "Procedures: read before the task"): read ${found.join(', ')} before you change files.`
    : prompt;
}
