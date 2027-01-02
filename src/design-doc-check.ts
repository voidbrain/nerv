import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  besideJobsGitEnv,
  commitOnJobTip,
  jobBranchCommits,
  type AllowedCodingRepo,
  type CodingJobResult,
} from './coding-job.ts';

/**
 * B-464: a job that writes a design document leaves an owner-check step for it, so the owner's review is tracked and the
 * step cannot close unreviewed. The job's branch is not a PR yet when the job ends, so the step names the document and
 * the job branch; the PR is recorded on the step once it exists.
 */
const DESIGN_DOC = /^docs\/(design\/.+|decisions\/(?!README\.md$)[^/]+)\.md$/;

/** The design notes and decision documents among changed paths. */
export function designDocsIn(paths: readonly string[]): string[] {
  return paths.filter((p) => DESIGN_DOC.test(p));
}

export interface TaskRef {
  id: string;
  category?: string;
  ownerLink?: string;
  areas?: readonly string[];
}

/**
 * The owner-check task file for `docs` written by the job on `stepId`: the parent's next task number, waiting on the
 * step. Null when no document is left uncovered by an owner-check already there.
 */
export function ownerCheckFor(input: {
  stepId: string;
  docs: readonly string[];
  branch: string;
  tasks: readonly TaskRef[];
}): { id: string; file: string; content: string } | null {
  // a link may name a heading of the document (`doc.md#your-answer`): it still covers that document
  const covered = new Set(
    input.tasks.filter((t) => t.category === 'owner-check').map((t) => t.ownerLink?.split('#')[0]),
  );
  const docs = input.docs.filter((d) => !covered.has(d));
  if (!docs.length) return null;
  const parent = input.stepId.replace(/-T\d{2}$/, '');
  const taken = input.tasks.flatMap((t) => (t.id.startsWith(`${parent}-T`) ? [Number(t.id.slice(-2))] : []));
  const id = `${parent}-T${String(Math.max(0, ...taken) + 1).padStart(2, '0')}`;
  const areas = input.tasks.find((t) => t.id === input.stepId)?.areas;
  const list = docs.join(', ');
  const title = `Owner: review ${list}`;
  const task = {
    version: 1,
    id,
    parent,
    title,
    goal: title,
    status: 'planned',
    acceptance: [
      `The owner reads ${list}, written by ${input.stepId} on branch ${input.branch}, and answers ok, changes or no in chat; the answer and its date go in ${parent}'s Notes.`,
    ],
    dependsOn: [input.stepId],
    resources: ['AGENTS.md'],
    capabilities: ['bounded-edit'],
    privacy: 'Neutral content only; no secrets, tokens or personal data in Git. Fixtures are invented.',
    validation: ['The checks in AGENTS.md, "Checks before you finish"; CI'],
    escalation: ['Material scope growth or effort increase goes to the owner before adoption'],
    effort: {
      size: 'small',
      estimate: '0.25 h owner',
      basis: 'Added by NERV when the job ended. Not a measurement.',
      reviewed: new Date().toISOString().slice(0, 10),
      agentHours: 0,
      ownerHours: 0,
      ownerKind: 'decision',
    },
    category: 'owner-check',
    ...(areas?.length ? { areas } : {}),
    prs: [],
    ownerLink: docs[0],
  };
  return { id, file: `docs/work/tasks/${id}.json`, content: `${JSON.stringify(task, null, 2)}\n` };
}

/**
 * Called when a job for `stepId` has completed: reads the design documents its branch adds or changes, and commits an
 * owner-check task for them on the branch (NERV's own commit, `commitOnJobTip`). Returns the new step's id, or undefined.
 */
export async function leaveOwnerCheck(
  repo: AllowedCodingRepo,
  res: CodingJobResult,
  stepId: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const branch = await jobBranchCommits(repo, res.branch, signal);
  if (branch.count < 1) return undefined;
  const env = besideJobsGitEnv(repo.localPath, { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' });
  const { stdout } = await promisify(execFile)(
    'git',
    ['-C', resolve(repo.localPath), 'diff', '--name-only', '--diff-filter=AM', '-z', `${branch.base}...${branch.head}`],
    { encoding: 'utf8', env, signal },
  );
  const docs = designDocsIn(stdout.split('\0').filter(Boolean));
  if (!docs.length) return undefined;
  const dir = join(res.worktreePath, 'docs/work/tasks');
  const tasks: TaskRef[] = [];
  const names = existsSync(dir) ? readdirSync(dir) : [];
  for (const f of names.filter((n) => n.endsWith('.json'))) {
    try {
      tasks.push(JSON.parse(readFileSync(join(dir, f), 'utf8')) as TaskRef);
    } catch {
      tasks.push({ id: f.replace(/\.json$/, '') });
    }
  }
  const made = ownerCheckFor({ stepId, docs, branch: res.branch, tasks });
  if (!made) return undefined;
  mkdirSync(dir, { recursive: true });
  const file = join(res.worktreePath, made.file);
  writeFileSync(file, made.content);
  try {
    await commitOnJobTip(
      res.worktreePath,
      `${made.id}: owner check for ${docs.join(', ')}`,
      (add) => add('--', made.file),
      signal,
    );
  } catch (e) {
    rmSync(file, { force: true }); // never left for a later run's commit to take
    throw e;
  }
  return made.id;
}
