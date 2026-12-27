/**
 * F-185-T39 (owner 2026-12-19, F-185-T38: no approval card): the nervous side of the closing sweep's records-only PR.
 * It closes the steps `SweepPrs` holds for a repository, each only as the remote's main has it at that moment, in one
 * commit built with no worktree. Then it goes the way of a job's PR: the gate, the Ledger, the bound commit and
 * `coding.push_pr`, approved with the owner's decision as its source. It never merges, and automatic landing takes no
 * such source (src/auto-land.ts). Plain TypeScript.
 */
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { refWriteGitEnvAsync } from './coding-job-git-env.ts';
import { gitCommandEnv, standingPushRefusal, type AllowedCodingRepo } from './coding-job.ts';
import { readConfig } from './config.ts';
import { DRAFT_PR_CAP, OPEN_PR_LIMIT } from './queues.ts';
import { landFailure } from './queue-land.ts';
import { checkWordsIn, openOwnerQuestions, SWEEP_KEEP_CATEGORIES } from './queue-sweep.ts';
import { SWEEP_PR_STEPS, SweepPrs, type SweepRow } from './queue-sweep-prs.ts';
import { runRemoteGitAsync } from './remote-git.ts';
import { RpcFault } from './rpc.ts';
import { transaction } from './sqlite-transaction.ts';
import { OWNER_SOURCE, settledOutcome, type Store } from './store.ts';

/** The approval's source: the step that holds the owner's answer. */
export const SWEEP_SOURCE = 'decision:F-185-T38';
/** NERV's own sweep PRs, and the closing PRs the coordinator opens: one of them open holds the next. */
const SWEEP_BRANCH = /^(sweep\/|bot\/close-steps-)/;
const STEP = /^[A-Z]-\d{3,}-T\d{2,}$/;
/** Words with which a record says that something is left to see after the merge. */
const LEFT_TO_SEE = /kept implemented|\bleft:|still to see|not verified|live service/i;
const FETCH_MS = 60_000;

/** `why`: what it waits for; the next look may find it gone. */
export type SweepPrResult =
  { state: 'opened'; pr: number; steps: string[] } | { state: 'none' } | { state: 'waits'; why: string };

export type SweepPrHost = Pick<
  Store,
  'db' | 'ledger' | 'home' | 'codingJobs' | 'queues' | 'sweepGh' | 'assertActiveCoordinator' | 'decide'
>;

/** A reason in NERV's own words, which may leave this process. */
class SweepError extends Error {}
/** An answer over RPC whose failure is a reason in fixed words: never what git or gh said. */
export const inFixedWords = <T>(answer: Promise<T>): Promise<T> =>
  answer.catch((e: unknown) => {
    throw new RpcFault(-32603, e instanceof SweepError ? e.message : landFailure(e));
  });

const taskFile = (id: string): string => `docs/work/tasks/${id}.json`;
const idOf = (step: string): string => step.slice(step.indexOf(':') + 1);

/** The first path that is not the task file of one of `ids`, if any: such a commit is never pushed. */
export function strayFile(files: readonly string[], ids: readonly string[]): string | undefined {
  const allowed = new Set(ids.map(taskFile));
  return files.find((f) => !allowed.has(f));
}

type Closing = { text: string } | { left: string } | { waits: number };

/** The step's task file, closed on its merged PR; or why a person closes it; or the PR of it that is still open. */
export function closeTask(raw: string, id: string, pr: number, openPrs: ReadonlySet<number>, date: string): Closing {
  let task: Record<string, unknown>;
  try {
    task = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { left: 'its file is not JSON' };
  }
  if (task?.id !== id || !Array.isArray(task.acceptance)) return { left: 'its file is not a step of that ID' };
  if (task.status !== 'implemented') return { left: `${String(task.status).slice(0, 20)} on main` };
  const acceptance = task.acceptance.map(String);
  const effort = (task.effort ?? {}) as { ownerHours?: unknown; ownerKind?: unknown };
  if ((SWEEP_KEEP_CATEGORIES as readonly unknown[]).includes(task.category) || Number(effort.ownerHours) > 0)
    return { left: 'its check is not an agent’s' };
  if (acceptance.some((a) => checkWordsIn(a) !== null || LEFT_TO_SEE.test(a)))
    return { left: 'it names a check a merge cannot prove' };
  const ownerKind = task.ownerKind ?? effort.ownerKind;
  if (openOwnerQuestions({ acceptance, ...(typeof ownerKind === 'string' ? { ownerKind } : {}) }).length)
    return { left: 'it asks the owner something' };
  const prs = Array.isArray(task.prs) ? (task.prs as { pr?: unknown }[]) : [];
  const still = prs.find((p) => typeof p?.pr === 'number' && openPrs.has(p.pr))?.pr as number | undefined;
  if (still !== undefined) return { waits: still };
  const line = `${date}, closed by NERV (closing sweep, F-185-T39): #${pr} merged; CI on main passed on the first attempt`;
  const closed = {
    ...task,
    status: 'closed',
    acceptance: [...task.acceptance, line],
    ...('agentHours' in effort ? { effort: { ...effort, agentHours: 0 } } : {}),
  };
  return { text: `${JSON.stringify(closed, null, 2)}\n` };
}

interface GhPr {
  number: number;
  isDraft?: boolean;
  headRefName: string;
}

const gh = (args: string[]): Promise<string> =>
  new Promise((done, fail) =>
    execFile('gh', args, { encoding: 'utf8', env: gitCommandEnv(), timeout: 30_000, maxBuffer: 8 << 20 }, (e, out) =>
      e ? fail(e) : done(out),
    ),
  );

async function listPrs(host: SweepPrHost, repo: string, ...which: string[]): Promise<GhPr[]> {
  const args = ['pr', 'list', '--repo', `voidbrain/${repo}`, ...which, '--limit', '1000'];
  const list: unknown = JSON.parse(await (host.sweepGh ?? gh)([...args, '--json', 'number,isDraft,headRefName']));
  if (!Array.isArray(list)) throw new Error('gh answered something that is not a list of PRs');
  return list as GhPr[];
}

/** What of the repository's open PRs holds a new one, or null. */
function held(host: SweepPrHost, open: readonly GhPr[]): string | null {
  const sweep = open.find((p) => SWEEP_BRANCH.test(p.headRefName));
  if (sweep) return `the sweep PR #${sweep.number} is open`;
  const limit = (host.home ? readConfig(host.home).queueOpenPrLimit : undefined) ?? OPEN_PR_LIMIT;
  const drafts = open.filter((p) => p.isDraft === true).length;
  if (open.length - drafts >= limit) return `${open.length - drafts} PRs are open (limit ${limit})`;
  return drafts >= DRAFT_PR_CAP ? `${drafts} draft PRs are open (cap ${DRAFT_PR_CAP})` : null;
}

/** Git in the repository's own checkout, whose files and branches stay as they are. */
async function ownGit(repo: AllowedCodingRepo) {
  const cwd = resolve(repo.localPath);
  const env = await refWriteGitEnvAsync(cwd);
  return (args: string[], extra: NodeJS.ProcessEnv = {}, input?: string): string =>
    execFileSync('git', args, {
      cwd,
      env: { ...env, ...extra },
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 30_000,
      ...(input === undefined ? {} : { input }),
    });
}
type Git = Awaited<ReturnType<typeof ownGit>>;

/** The remote's default branch as it is now. */
async function fetchBase(repo: AllowedCodingRepo, git: Git): Promise<string> {
  const cwd = resolve(repo.localPath);
  const r = await runRemoteGitAsync(['fetch', '-q', 'origin', repo.defaultBranch], {
    cwd,
    env: await refWriteGitEnvAsync(cwd),
    timeoutMs: FETCH_MS,
  });
  if (r.status !== 0) throw new Error(`git fetch failed: ${(r.spawnError ?? r.err).trim().split('\n')[0]}`);
  return git(['rev-parse', '--verify', `refs/remotes/origin/${repo.defaultBranch}^{commit}`]).trim();
}

/** The file as `base` has it; null when it is missing or no plain file. */
function plainFile(git: Git, base: string, path: string): string | null {
  return git(['ls-tree', base, '--', path]).startsWith('100644 blob ') ? git(['show', `${base}:${path}`]) : null;
}

function commitFiles(git: Git, base: string, files: ReadonlyMap<string, string>, message: string): string {
  const scratch = mkdtempSync(join(tmpdir(), 'nerv-sweep-pr-'));
  try {
    const index = { GIT_INDEX_FILE: join(scratch, 'index') };
    git(['read-tree', base], index);
    for (const [path, text] of files)
      git(
        ['update-index', '--cacheinfo', `100644,${git(['hash-object', '-w', '--stdin'], index, text).trim()},${path}`],
        index,
      );
    const who = { NAME: 'NERV', EMAIL: 'nerv@users.noreply.invalid' };
    return git(['commit-tree', git(['write-tree'], index).trim(), '-p', base, '-m', message], {
      GIT_AUTHOR_NAME: who.NAME,
      GIT_AUTHOR_EMAIL: who.EMAIL,
      GIT_COMMITTER_NAME: who.NAME,
      GIT_COMMITTER_EMAIL: who.EMAIL,
    }).trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const dropBranch = (git: Git, branch: string): void => {
  try {
    git(['update-ref', '-d', `refs/heads/${branch}`]);
  } catch {
    // it is not here
  }
};

/** A PR whose opening did not answer (a stop, a time limit): GitHub says whether it is there, before anything opens. */
async function askUnanswered(
  host: SweepPrHost,
  prs: SweepPrs,
  repo: string,
  git: Git,
  now: Date,
): Promise<string | null> {
  for (const { branch, approval, due } of prs.unanswered(repo, now)) {
    if (!due) return 'its last PR has not answered yet';
    const [found] = await listPrs(host, repo, '--head', branch, '--state', 'all');
    if (found) prs.opened(branch, found.number, now);
    else prs.back(branch, now);
    const sortie = host.db
      .prepare('SELECT x.sortie_id AS id FROM approvals a JOIN actions x ON x.id = a.action_id WHERE a.id = ?')
      .get(approval) as { id: string } | undefined;
    if (sortie) host.ledger.spear(sortie.id, 'its sweep PR did not answer; GitHub was asked');
    dropBranch(git, branch);
  }
  return null;
}

/**
 * The nervous RPC `queue.openSweepPr`: one records-only PR that closes the repository's waiting steps. Nothing opens
 * while another sweep PR is open, at the limit of open PRs, or when GitHub does not answer. A failure rejects and its
 * steps wait for the next look.
 */
export async function openSweepPr(host: SweepPrHost, repoId: string, now = new Date()): Promise<SweepPrResult> {
  const repo = host.codingJobs?.repo(repoId);
  if (!repo) throw new SweepError(`${repoId} is not in the owner's coding repositories.`);
  host.assertActiveCoordinator();
  host.queues();
  const prs = new SweepPrs(host.db);
  const git = await ownGit(repo);
  const unanswered = await askUnanswered(host, prs, repoId, git, now);
  if (unanswered) return { state: 'waits', why: unanswered };
  const waiting = prs.waiting(repoId);
  if (!waiting.length) return { state: 'none' };
  const open = await listPrs(host, repoId, '--state', 'open');
  const why = held(host, open);
  if (why) return { state: 'waits', why };

  const base = await fetchBase(repo, git);
  const numbers = new Set(open.map((p) => p.number));
  const files = new Map<string, string>();
  const closes: SweepRow[] = [];
  const left: (SweepRow & { why: string })[] = [];
  let stillOpen: number | undefined;
  for (const row of waiting) {
    if (closes.length === SWEEP_PR_STEPS) break;
    const id = idOf(row.step);
    const raw = STEP.test(id) ? plainFile(git, base, taskFile(id)) : null;
    const r =
      raw === null
        ? { left: 'main has no file of it' }
        : closeTask(raw, id, row.pr, numbers, now.toISOString().slice(0, 10));
    if ('waits' in r) stillOpen = r.waits;
    else if ('left' in r) left.push({ ...row, why: r.left });
    else {
      files.set(taskFile(id), r.text);
      closes.push(row);
    }
  }
  if (left.length) prs.left(left, now);
  if (!closes.length)
    return stillOpen === undefined ? { state: 'none' } : { state: 'waits', why: `#${stillOpen} of its step is open` };

  const ids = closes.map((r) => idOf(r.step));
  const title = `Closing sweep: ${ids.length} ${ids.length === 1 ? 'step' : 'steps'} closed on merged PRs`;
  const lines = closes.map((r) => `- ${idOf(r.step)}: #${r.pr} merged; CI on main passed on the first attempt`);
  const head = commitFiles(git, base, files, `${title}\n\n${lines.join('\n')}`);
  const stray = strayFile(
    git(['diff', '--no-renames', '--name-only', '-z', base, head, '--']).split('\0').filter(Boolean),
    ids,
  );
  if (stray !== undefined) throw new SweepError(`the sweep would change ${stray}: nothing was pushed.`);

  const branch = `sweep/${randomBytes(4).toString('hex')}`;
  const path = resolve(repo.localPath);
  const args = {
    // The push reads the repository's folder from a job's worktree path; no such worktree is made.
    worktreePath: join(dirname(path), `${basename(path)}.worktrees`, `job-${branch.replace('/', '-')}`),
    branch,
    baseBranch: repo.defaultBranch,
    title,
    body: `Opened by NERV when the queues' batches closed (F-185-T39; the owner's answer in F-185-T38). Records only: each step below read implemented on main and changes only its own task file.\n\n${lines.join('\n')}`,
    head,
    diffSummary: `${files.size} task files in docs/work/tasks`,
  };
  const refusal = standingPushRefusal(args);
  if (refusal) throw new SweepError('the push guard refused it: nothing was pushed.');
  git(['update-ref', `refs/heads/${branch}`, head, '']);
  // Kept while the push may still need it, and when the PR is not named in its steps yet (the PR poller tries again).
  let done = true;
  try {
    // One write transaction, so a Stop is either seen here or comes after.
    const approval = transaction(host.db, () => {
      const sortie = host.ledger.openSortie(OWNER_SOURCE, `NERV: ${title}`, 'trusted');
      const p = host.ledger.propose(sortie, { tool: 'coding.push_pr', stage: 'production', args });
      if (p.ballot.outcome !== 'approval' || !p.approvalId)
        throw new SweepError(`the gate answered ${p.ballot.outcome}: ${p.ballot.reason}`);
      if (!prs.opening(closes, branch, p.approvalId, now))
        throw new SweepError('its steps changed meanwhile: nothing was pushed.');
      host.ledger.decide(p.approvalId, 'approve', SWEEP_SOURCE);
      return p.approvalId;
    });
    const out = await settledOutcome(host.decide(approval, 'approve', SWEEP_SOURCE));
    const pr = Number(
      /\/pull\/(\d+)\/?$/.exec(String((out.result as { prUrl?: unknown } | undefined)?.prUrl ?? ''))?.[1],
    );
    if (out.error && !out.unknown && !('elsewhere' in out)) {
      prs.back(branch, now);
      throw new SweepError('the PR did not open; the Ledger has why. Its steps wait for the next look.');
    }
    // It may be open: GitHub is asked at a later look.
    if (!pr) {
      done = false;
      throw new SweepError('the push gave no PR: GitHub is asked for it later.');
    }
    prs.opened(branch, pr, now);
    done = Boolean((out.result as { namedHead?: unknown }).namedHead);
    return { state: 'opened', pr, steps: closes.map((r) => r.step) };
  } finally {
    if (done) dropBranch(git, branch);
  }
}
