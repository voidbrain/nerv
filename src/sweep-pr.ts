/**
 * F-185-T39 (owner 2026-12-19, F-185-T38: no approval card): the nervous side of the closing sweep's records-only PR.
 * It closes the steps `SweepPrs` holds for a repository, each only as the remote's main has it at that moment, in one
 * commit built with no worktree. Then it goes the way of a job's PR: the gate, the Ledger, the bound commit and
 * `coding.push_pr`, approved with the owner's decision as its source. It never merges: the
 * lander role does (src/landing-duty.ts), while the PR changes the backlog only. Plain TypeScript.
 */
import { decisionsIn } from './step-decisions.ts';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { refWriteGitEnvAsync } from './coding-job-git-env.ts';
import { gitCommandEnv, protectedPushFiles, type AllowedCodingRepo } from './coding-job.ts';
import { readConfig } from './config.ts';
import { recordsOnly } from './open-prs.ts';
import { DRAFT_PR_CAP, NOTE_PR_CAP, OPEN_ABOVE_LIMIT, OPEN_PR_LIMIT } from './open-pr-limit.ts';
import { landFailure } from './queue-land.ts';
import { checkWordsIn, openOwnerQuestions, SWEEP_KEEP_CATEGORIES } from './queue-sweep.ts';
import { SWEEP_PR_STEPS, SweepPrs, type SweepRow } from './queue-sweep-prs.ts';
import { runRemoteGitAsync } from './remote-git.ts';
import { RpcFault } from './rpc.ts';
import { transaction } from './sqlite-transaction.ts';
import { stillDrafts } from './still-drafts.ts';
import { OWNER_SOURCE, settledOutcome, type Store } from './store.ts';
import { changedPaths, folderAt, rootFile, verifiedObject, type GitRead } from './verified-git.ts';

/** The approval's source: the owner's standing answer of 2026-12-19 (F-185-T38). */
export const SWEEP_SOURCE = 'decision:closing-sweep-pr';
/** NERV's own sweep PRs, and the closing PRs the coordinator opens: one of them open holds the next. */
export const SWEEP_BRANCH = /^(sweep\/|bot\/close-steps-)/;
const STEP = /^[A-Z]-\d{3,}-T\d{2,}$/;
/**
 * The one thing that lets NERV close a step: its last dated line ends with this sentence, which whoever built it writes
 * (src/batch-brief.ts, docs/guides/agent-queue.md). Words that warn are endless, so a record that does not say it waits
 * for a person.
 */
const FINISHED = /^\d{4}-\d{2}-\d{2}\b.*[.:;)] Nothing is left to check\.$/s;
/** And a record that says so beside one of these contradicts itself. */
const LEFT_TO_SEE = /kept implemented|\bleft( open)?[:,]|\bstill to\b|\bnot (done|verified|built|met)\b|live service/i;
const FETCH_MS = 60_000;
/** For all the reads of one check together. */
const READ_MS = 60_000;
const TASKS = 'docs/work/tasks';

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

const taskFile = (id: string): string => `${TASKS}/${id}.json`;
const idOf = (step: string): string => step.slice(step.indexOf(':') + 1);

/** The first path that is not the task file of one of `ids`, if any: such a commit is never pushed. */
export function strayFile(files: readonly string[], ids: readonly string[]): string | undefined {
  const allowed = new Set(ids.map(taskFile));
  return files.find((f) => !allowed.has(f));
}

type Closing = { text: string } | { left: string } | { waits: number } | { closed: true };

/** The step's task file, closed on its merged PR; or why a person closes it; or the PR of it that is still open. */
export function closeTask(raw: string, id: string, pr: number, openPrs: ReadonlySet<number>, date: string): Closing {
  let task: Record<string, unknown>;
  try {
    task = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { left: 'its file is not JSON' };
  }
  if (task?.id !== id || !Array.isArray(task.acceptance)) return { left: 'its file is not a step of that ID' };
  if (task.status === 'closed') return { closed: true };
  if (task.status !== 'implemented') return { left: `${String(task.status).slice(0, 20)} on main` };
  const acceptance = task.acceptance.map(String);
  const effort = (task.effort ?? {}) as { ownerHours?: unknown; ownerKind?: unknown };
  if ((SWEEP_KEEP_CATEGORIES as readonly unknown[]).includes(task.category) || Number(effort.ownerHours) > 0)
    return { left: 'its check is not an agent’s' };
  if (acceptance.some((a) => checkWordsIn(a) !== null || LEFT_TO_SEE.test(a)))
    return { left: 'it names a check a merge cannot prove' };
  if (decisionsIn(acceptance).length) return { left: 'a decision of the owner stands only in its text' };
  const ownerKind = task.ownerKind ?? effort.ownerKind;
  if (openOwnerQuestions({ acceptance, ...(typeof ownerKind === 'string' ? { ownerKind } : {}) }).length)
    return { left: 'it asks the owner something' };
  if (!FINISHED.test(acceptance.at(-1) ?? ''))
    return { left: 'its last line does not say that nothing is left to check' };
  const prs = Array.isArray(task.prs) ? (task.prs as { pr?: unknown }[]) : [];
  if (!prs.some((p) => p?.pr === pr)) return { left: `its record does not name #${pr}` };
  if (`${JSON.stringify(task, null, 2)}\n` !== raw) return { left: 'its file would not come back as it was written' };
  const still = prs.find((p) => typeof p?.pr === 'number' && openPrs.has(p.pr))?.pr as number | undefined;
  if (still !== undefined) return { waits: still };
  const line = `${date}, closed by NERV (closing sweep): #${pr} merged; CI on main passed on the first attempt`;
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
  isCrossRepository?: boolean;
  changedFiles?: number;
  files?: { path?: unknown }[];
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
  const list: unknown = JSON.parse(
    await (host.sweepGh ?? gh)([...args, '--json', 'number,isDraft,isCrossRepository,headRefName,changedFiles,files']),
  );
  if (!Array.isArray(list)) throw new Error('gh answered something that is not a list of PRs');
  return list as GhPr[];
}

/** What of the repository's open PRs holds a new one, or null. */
function held(host: SweepPrHost, repo: string, open: readonly GhPr[], now: Date): string | null {
  const sweep = open.find((p) => !p.isCrossRepository && SWEEP_BRANCH.test(p.headRefName));
  if (sweep) return `the sweep PR #${sweep.number} is open`;
  const limit = (host.home ? readConfig(host.home).queueOpenPrLimit : undefined) ?? OPEN_PR_LIMIT;
  const all = open.filter((p) => p.isDraft === true);
  const still = stillDrafts(host.db, repo, now);
  const ready = open.filter((p) => p.isDraft !== true && !still.has(p.number)).length;
  if (ready >= limit) return `${ready} PRs are open (limit ${limit})`;
  if (open.length >= limit + OPEN_ABOVE_LIMIT)
    return `${open.length} PRs are open in all (limit ${limit + OPEN_ABOVE_LIMIT})`;
  const live = all.filter((p) => !still.has(p.number));
  const notes = live.filter(recordsOnly).length;
  if (notes >= NOTE_PR_CAP) return `${notes} record-only draft PRs are open (cap ${NOTE_PR_CAP})`;
  const drafts = live.length - notes;
  return drafts >= DRAFT_PR_CAP ? `${drafts} draft PRs are open (cap ${DRAFT_PR_CAP})` : null;
}

/**
 * Git in the repository's own checkout, whose files and branches stay as they are. Each call is waited for off the
 * event loop: 25 steps need a hundred of them. A job writes that Git folder, so its replace refs are ignored.
 */
async function ownGit(repo: AllowedCodingRepo) {
  const cwd = resolve(repo.localPath);
  const env = { ...(await refWriteGitEnvAsync(cwd)), GIT_NO_REPLACE_OBJECTS: '1' };
  return (args: string[], extra: NodeJS.ProcessEnv = {}, input = ''): Promise<string> =>
    new Promise((done, fail) => {
      const child = execFile(
        'git',
        args,
        { cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 << 20 },
        (e, out) => (e ? fail(e) : done(out)),
      );
      child.stdin?.on('error', () => {}); // git may end before it reads
      child.stdin?.end(input);
    });
}
type Git = Awaited<ReturnType<typeof ownGit>>;

/** The remote's default branch as the remote names it now: what the fetch writes here, a job could write too. */
async function fetchBase(repo: AllowedCodingRepo, git: Git): Promise<string> {
  const cwd = resolve(repo.localPath);
  const env = await refWriteGitEnvAsync(cwd);
  const ask = async (...args: string[]): Promise<string> => {
    const r = await runRemoteGitAsync(args, { cwd, env, timeoutMs: FETCH_MS });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.spawnError ?? r.err).trim().split('\n')[0]}`);
    return r.out;
  };
  const ref = `refs/heads/${repo.defaultBranch}`;
  const tip = (await ask('ls-remote', '--', 'origin', ref))
    .split('\n')
    .map((l) => l.split('\t'))
    .find((p) => p[1] === ref)?.[0];
  if (!tip || !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(tip)) throw new Error(`the remote has no ${repo.defaultBranch}`);
  await ask('fetch', '-q', 'origin', repo.defaultBranch);
  await git(['cat-file', '-e', `${tip}^{commit}`]);
  return tip;
}

async function commitFiles(
  git: Git,
  base: string,
  files: ReadonlyMap<string, string>,
  message: string,
): Promise<string> {
  const scratch = mkdtempSync(join(tmpdir(), 'nerv-sweep-pr-'));
  try {
    const index = { GIT_INDEX_FILE: join(scratch, 'index') };
    await git(['read-tree', base], index);
    for (const [path, text] of files) {
      const blob = (await git(['hash-object', '-w', '--stdin'], index, text)).trim();
      await git(['update-index', '--cacheinfo', `100644,${blob},${path}`], index);
    }
    const who = { NAME: 'NERV', EMAIL: 'nerv@users.noreply.invalid' };
    const tree = (await git(['write-tree'], index)).trim();
    const commit = await git(['commit-tree', tree, '-p', base, '-m', message], {
      GIT_AUTHOR_NAME: who.NAME,
      GIT_AUTHOR_EMAIL: who.EMAIL,
      GIT_COMMITTER_NAME: who.NAME,
      GIT_COMMITTER_EMAIL: who.EMAIL,
    });
    return commit.trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** B-436-T16: git reads that are certain (src/verified-git.ts); any that is not ends the sweep, in fixed words. */
async function certain<T>(repo: AllowedCodingRepo, read: (git: GitRead) => Promise<T>): Promise<T> {
  const cwd = resolve(repo.localPath);
  try {
    return await read({ cwd, env: await refWriteGitEnvAsync(cwd), signal: AbortSignal.timeout(READ_MS) });
  } catch {
    throw new SweepError('what main holds is not certain: nothing was pushed.');
  }
}

/** The text of each step's task file as `base` has it; a step whose file is missing or no plain file is not in it. */
async function taskTexts(git: GitRead, base: string, ids: readonly string[]): Promise<Map<string, string>> {
  const folder = await folderAt(git, base, TASKS);
  const texts = new Map<string, string>();
  for (const id of ids) {
    const entry = folder.get(`${id}.json`);
    if (entry?.mode === '100644') texts.set(id, (await verifiedObject(git, 'blob', entry.id)).toString('utf8'));
  }
  return texts;
}

/** A step's record: its ID without the step number. */
const recordOf = (id: string): string => id.slice(0, id.lastIndexOf('-T'));

/**
 * F-185-T47: whether each step of the records of `ids` is closed, as `base` has it (the files `STEP` names, `-T` and its
 * number after the record). A file that cannot be read counts as open.
 */
async function closedSteps(git: GitRead, base: string, ids: readonly string[]): Promise<Map<string, boolean>> {
  const records = new Set(ids.map(recordOf));
  const out = new Map<string, boolean>();
  for (const [name, entry] of await folderAt(git, base, TASKS)) {
    const id = name.replace(/\.json$/, '');
    if (!name.endsWith('.json') || !STEP.test(id) || !records.has(recordOf(id))) continue;
    let closed = false;
    if (entry.mode === '100644') {
      try {
        closed =
          (JSON.parse((await verifiedObject(git, 'blob', entry.id)).toString('utf8')) as { status?: unknown })
            .status === 'closed';
      } catch {
        // not JSON: it stays open
      }
    }
    out.set(id, closed);
  }
  return out;
}

/**
 * The rule of a push under a standing approval (`standingPushRefusal`), against the remote's own tip: no guard or
 * harness file, and beyond it no path but the closed steps' own files.
 */
async function pushRefusal(git: GitRead, base: string, head: string, ids: readonly string[]): Promise<string | null> {
  const files = await changedPaths(git, base, head);
  const stray = strayFile(files, ids);
  if (stray !== undefined) return `the sweep would change ${stray}: nothing was pushed.`;
  const harness = await rootFile(git, base, '.harness.json');
  return protectedPushFiles(files, harness).length ? 'the push guard refused it: nothing was pushed.' : null;
}

const dropBranch = async (git: Git, branch: string): Promise<void> => {
  try {
    await git(['update-ref', '-d', `refs/heads/${branch}`]);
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
    const found = (await listPrs(host, repo, '--head', branch, '--state', 'all')).find((p) => !p.isCrossRepository);
    if (found) prs.opened(branch, found.number, now);
    else prs.back(branch, now);
    const sortie = host.db
      .prepare('SELECT x.sortie_id AS id FROM approvals a JOIN actions x ON x.id = a.action_id WHERE a.id = ?')
      .get(approval) as { id: string } | undefined;
    if (sortie) host.ledger.spear(sortie.id, 'its sweep PR did not answer; GitHub was asked');
    await dropBranch(git, branch);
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
  const why = held(host, repoId, open, now);
  if (why) return { state: 'waits', why };

  const base = await fetchBase(repo, git);
  const numbers = new Set(open.map((p) => p.number));
  const files = new Map<string, string>();
  const closes: SweepRow[] = [];
  const left: (SweepRow & { why: string })[] = [];
  let stillOpen: number | undefined;
  const steps = waiting.map((r) => idOf(r.step)).filter((id) => STEP.test(id));
  const texts = await certain(repo, (g) => taskTexts(g, base, steps));
  const settled = await certain(repo, (g) => closedSteps(g, base, steps));
  const closing = new Set<string>();
  for (const row of waiting) {
    if (closes.length === SWEEP_PR_STEPS) break;
    const id = idOf(row.step);
    const raw = texts.get(id);
    const r =
      raw === undefined
        ? { left: 'main has no file of it' }
        : closeTask(raw, id, row.pr, numbers, now.toISOString().slice(0, 10));
    if ('closed' in r) prs.closed([row], now);
    else if ('waits' in r) stillOpen = r.waits;
    else if ('left' in r) left.push({ ...row, why: r.left });
    else if (
      ![...settled].some(
        ([other, done]) => other !== id && recordOf(other) === recordOf(id) && !done && !closing.has(other),
      )
    )
      left.push({ ...row, why: 'the last open step of its record' });
    else {
      files.set(taskFile(id), r.text);
      closes.push(row);
      closing.add(id);
    }
  }
  if (left.length) prs.left(left, now);
  if (!closes.length)
    return stillOpen === undefined ? { state: 'none' } : { state: 'waits', why: `#${stillOpen} of its step is open` };

  const ids = closes.map((r) => idOf(r.step));
  const title = `Closing sweep: ${ids.length} ${ids.length === 1 ? 'step' : 'steps'} closed on merged PRs`;
  const lines = closes.map((r) => `- ${idOf(r.step)}: #${r.pr} merged; CI on main passed on the first attempt`);
  const head = await commitFiles(git, base, files, `${title}\n\n${lines.join('\n')}`);
  const refusal = await certain(repo, (g) => pushRefusal(g, base, head, ids));
  if (refusal) throw new SweepError(refusal);

  const branch = `sweep/${randomBytes(4).toString('hex')}`;
  const path = resolve(repo.localPath);
  const args = {
    // The push reads the repository's folder from a job's worktree path; no such worktree is made.
    worktreePath: join(dirname(path), `${basename(path)}.worktrees`, `job-${branch.replace('/', '-')}`),
    branch,
    baseBranch: repo.defaultBranch,
    title,
    body: `Opened by NERV when the queues' batches closed (the owner's decision of 2026-12-19). Records only: each step below read implemented on main and changes only its own task file.\n\n${lines.join('\n')}`,
    head,
    diffSummary: `${files.size} task files in docs/work/tasks`,
  };
  await git(['update-ref', `refs/heads/${branch}`, head, '']);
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
    if (done) await dropBranch(git, branch);
  }
}
