/**
 * B-467: a step a queue job cannot finish, read from its task file before a freeze: it waits on an owner decision or
 * approval, needs a browser, visual, live, device or printer check a job cannot make, or needs a new package or a
 * Bricks part first. Such a step is left out of the freeze (QueueStore.next), with the reason in the freeze note, so no
 * job spends credit on it. The rule reads the task file as it is: the step stays out until its task file changes (an
 * owner's answer, a finished check, the dependency named). Kept narrow: a plain code step with ordinary tests, browser
 * tests run in CI included, still freezes. Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { besideJobsGitEnv } from './coding-job.ts';

/** What a job cannot do itself. */
export type UndoableNeed = 'owner' | 'check' | 'package';

/** The task file fields the rule reads. */
export interface TaskText {
  title?: unknown;
  category?: unknown;
  acceptance?: unknown;
  notes?: unknown;
  validation?: unknown;
}

/** The freeze note's words for each need. */
export const UNDOABLE_WORDS: Record<UndoableNeed, string> = {
  owner: 'needs an owner decision or approval first',
  check: 'needs a browser, visual, live, device or printer check a job cannot make',
  package: 'needs a new package or a Bricks part first',
};

const OWNER_CATEGORIES = new Set(['owner-check', 'purchase', 'night-run']);
// An open owner question, or an approval or check only the owner gives; a line that says it was answered is not one.
const OWNER = [/\bowner question\b/i, /\bapproval is the owner's\b/i, /\bstep waits (for|on) the owner\b/i];
const ANSWERED = /\banswered\b/i;
// "not yet answered", "never answered", "hasn't been answered", "still to be answered": the question is open.
const NOT_ANSWERED = /\b(?:(?:not|never|\w+n['’]t)\s+(?:(?:yet|been|fully)\s+)*|be\s+)answered\b/i;
const answered = (l: string): boolean => ANSWERED.test(l) && !NOT_ANSWERED.test(l);
// Evidence a queue job cannot make: no browser, no live service, no device in a job.
const CHECK = [
  /\bbrowser automation\b/i,
  /^live check\b/i,
  /\bthe live service\b/i,
  /\b(checked|tested|verified|tried) on (a|the) (real )?(phone|device|printer)\b/i,
  /\bphysical device\b/i,
  /\b(beside|against) the approved mock\b/i,
  /\bcompared? (side by side )?(with|to) the approved (mock|design)\b/i,
  /\bCI runs of browser/i,
];
const BROWSER_CHECK = /\bbrowser check\b/i;
// The one exception (B-467-T05): a code step's browser check is a browser test CI runs when its line says it is
// committed, or when the step asks for tests too. Never when the line names what no test in CI can reach (the live
// index is a part of NERV, not a live check), or when the step also needs an iPhone, an iPad or a simulator.
const COMMITTED = /\b(committed|CI runs? it|run in CI)\b/i;
const ASKS_TESTS = /\btests?\b/i;
const OUT_OF_CI =
  /\b(not committed|by hand|manual(ly)?|live(?! index)|real|phone|device|printer|mock|approved design|Safari|Android|tablet|with the owner|VoiceOver|in production|on NERV-\d+)\b/i;
const IOS = /\b(iPhone|iPad|simulator)\b/i;
// A screenshot as the evidence counts for a step that is not code (a code step's screenshot is a PR extra).
const SCREENSHOT = /\bscreenshot/i;
const PACKAGE = [/NERV-PACKAGE-REQUEST/, /\bnew (npm )?(package|dependency)\b/i];
// "Bricks first" with no Bricks step named: the part is not even recorded, so nothing in dependsOn waits for it.
const BRICKS_FIRST = /\bBricks first\b/i;
const BRICKS_STEP = /\bbricks:[BF]-\d{3}/i;

const lines = (v: unknown): string[] =>
  typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** B-467: what the step's task file says a job cannot do, or undefined for a step a job can finish. */
export function undoableNeed(task: TaskText): UndoableNeed | undefined {
  const category = typeof task.category === 'string' ? task.category : '';
  if (OWNER_CATEGORIES.has(category)) return 'owner';
  if (category === 'hardware') return 'check';
  const text = [...lines(task.title), ...lines(task.acceptance), ...lines(task.notes), ...lines(task.validation)];
  if (text.some((l) => !answered(l) && OWNER.some((re) => re.test(l)))) return 'owner';
  const asksTests = lines(task.acceptance).some((l) => ASKS_TESTS.test(l));
  const ios = text.some((l) => IOS.test(l));
  const inCi = (l: string): boolean =>
    category === 'code' && !ios && (asksTests || COMMITTED.test(l)) && !OUT_OF_CI.test(l);
  const check = (l: string): boolean => CHECK.some((re) => re.test(l)) || (BROWSER_CHECK.test(l) && !inCi(l));
  if (text.some((l) => check(l) || (category !== 'code' && SCREENSHOT.test(l)))) return 'check';
  if (text.some((l) => PACKAGE.some((re) => re.test(l)) || (BRICKS_FIRST.test(l) && !BRICKS_STEP.test(l))))
    return 'package';
  return undefined;
}

/** B-467: each of `steps` (repo:ID) whose task file in `tasks` a job cannot finish, with why. */
export function undoableSteps(
  steps: readonly string[],
  tasks: ReadonlyMap<string, TaskText>,
): Map<string, UndoableNeed> {
  const out = new Map<string, UndoableNeed>();
  for (const step of steps) {
    const task = tasks.get(step);
    const need = task && undoableNeed(task);
    if (need) out.set(step, need);
  }
  return out;
}

const STEP_ID = /^[A-Z]-\d{3}-T\d{2}$/;
const DEADLINE_MS = 3_000;

/** Runs `git cat-file --batch` in `cwd` with `input`; its output, or '' when git fails. */
export type CatFile = (cwd: string, input: string) => Promise<string>;

const catFile: CatFile = (cwd, input) =>
  new Promise((done) => {
    const child = execFile(
      'git',
      ['-C', cwd, 'cat-file', '--batch'],
      { env: besideJobsGitEnv(cwd, process.env), timeout: DEADLINE_MS, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' },
      (e, out) => done(e ? '' : out),
    );
    // A git that ends before it has read the list closes the pipe (EPIPE); the callback above already answers ''.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });

/**
 * B-467: the task files of `steps` (repo:ID) on each configured repository's origin default branch, one `git cat-file`
 * per repository. A step whose repository is not configured, or whose file cannot be read, is absent: it freezes as
 * before.
 */
export async function readTaskTexts(
  repos: readonly { id: string; localPath: string; defaultBranch: string }[],
  steps: readonly string[],
  run: CatFile = catFile,
): Promise<Map<string, TaskText>> {
  const byRepo = new Map<string, string[]>();
  for (const step of steps) {
    const at = step.indexOf(':');
    const [repo, id] = [step.slice(0, at), step.slice(at + 1)];
    if (STEP_ID.test(id)) byRepo.set(repo, [...(byRepo.get(repo) ?? []), id]);
  }
  const out = new Map<string, TaskText>();
  await Promise.all(
    [...byRepo].map(async ([repo, ids]) => {
      const r = repos.find((c) => c.id === repo);
      if (!r) return;
      const raw = await run(
        r.localPath,
        ids.map((id) => `origin/${r.defaultBranch}:docs/work/tasks/${id}.json\n`).join(''),
      );
      const buf = Buffer.from(raw, 'utf8');
      let at = 0;
      for (const id of ids) {
        const nl = buf.indexOf(10, at);
        if (nl < 0) return;
        const head = buf.subarray(at, nl).toString('utf8').split(' ');
        at = nl + 1;
        if (head[1] !== 'blob') continue;
        const size = Number(head[2]);
        const body = buf.subarray(at, at + size).toString('utf8');
        at += size + 1;
        try {
          out.set(`${repo}:${id}`, JSON.parse(body) as TaskText);
        } catch {
          // Not JSON: the step freezes as before.
        }
      }
    }),
  );
  return out;
}
