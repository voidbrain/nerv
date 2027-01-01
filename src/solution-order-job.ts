/**
 * F-150: the node side of the solution order — runs the coordinator's reorder job (`tools/reorder.mjs propose`) from
 * the checkout named by config.json `solution.checkout`, against the order as origin has it now (F-164-T15: the card
 * reads the order from the live index, which can trail a merge), and opens the reorder PR. Decision (b): the job
 * validates and rewrites only; NERV commits the proposal in a temporary worktree and opens the PR with its own PR
 * tool, behind the approved Orange gate (`solution.reorder_pr`), never merging and never touching the primary
 * checkout's working tree.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { besideJobsGitEnv, branchHead, pushBranchAndOpenPr, type CodingJobPrOpener } from './coding-job.ts';
import { runRemoteGitSync } from './remote-git.ts';
import {
  isStaleOrderMessage,
  readOrderProposeAnswer,
  type OrderProposal,
  type ReorderMove,
  type ReorderRequest,
} from './solution-order.ts';
import {
  isStalePositionsMessage,
  readProposeAnswer,
  readShowAnswers,
  type PositionsProposal,
  type PositionsRequest,
  type PositionsView,
} from './workshop-positions.ts';
import { areaEditArgs, readAreaEditAnswer, type AreaEditProposal, type AreaEditRequest } from './area-edit.ts';
import { noteEvidence, type NotesPrRequest } from './step-notes.ts';
import { withRunner, type RunnerPrRequest } from './step-runner.ts';
import { draftRecord, nextRecordId, type NewRecordRequest } from './new-record.ts';

/** Harness 18.6.0: check:pr-record asks this of each pull request that changes more than records. */
const NO_REPAIR = 'No repair: a change of the plan that the owner approved in NERV.';

/** config.json `solution`: the coordinator checkout the reorder job runs against. */
export interface SolutionConfig {
  checkout: string;
}

export function validateSolutionConfig(value: unknown): SolutionConfig {
  const v = value as Record<string, unknown>;
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => k !== 'checkout') ||
    typeof v.checkout !== 'string' ||
    !isAbsolute(v.checkout)
  )
    throw new Error('Invalid solution: {"checkout": "/absolute/path/to/the/coordinator/checkout"}.');
  return { checkout: v.checkout };
}

/** One run of the coordinator job: its stdout, also when it exits 1 on a refusal (the answer is on stdout). */
export type ReorderJobRun = (args: string[]) => string;

const jobRun =
  (checkout: string, tool = 'reorder.mjs'): ReorderJobRun =>
  (args) => {
    try {
      return execFileSync(process.execPath, [join(checkout, 'tools', tool), ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30_000,
      });
    } catch (e) {
      const out = (e as { stdout?: string }).stdout;
      if (typeof out === 'string' && out.trim()) return out;
      throw e;
    }
  };

/** The job's `propose`: validates the new order against the loaded base and the dependency edges, read-only on git. */
export function proposeSolutionOrder(
  options: { checkout: string; orderDir?: string; run?: ReorderJobRun } & ReorderRequest,
): OrderProposal {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-reorder-'));
  try {
    const refsFile = join(dir, 'refs.json');
    const depsFile = join(dir, 'deps.json');
    writeFileSync(refsFile, JSON.stringify(options.refs));
    writeFileSync(depsFile, JSON.stringify(options.deps));
    const out = (options.run ?? jobRun(options.checkout))([
      'propose',
      '--checkout',
      options.orderDir ?? options.checkout,
      '--refs-file',
      refsFile,
      '--deps-file',
      depsFile,
      '--base',
      options.base,
      ...(options.added?.length ? ['--added', options.added.join(',')] : []),
    ]);
    const answer = readOrderProposeAnswer(JSON.parse(out));
    return answer.ok ? answer : { ok: false, message: answer.message, stale: isStaleOrderMessage(answer.message) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The coordinator's manifest and order file as `origin/<branch>` has them after a fetch: what a proposal must match. */
function orderFileOf(manifestText: string): string {
  const manifest = JSON.parse(manifestText) as { order?: unknown };
  const orderFile = typeof manifest.order === 'string' && manifest.order ? manifest.order : 'docs/solution-order.json';
  if (isAbsolute(orderFile) || relative('/c', resolve('/c', orderFile)).startsWith('..'))
    throw new Error('the solution manifest names an order file outside the checkout.');
  return orderFile;
}

/**
 * F-164-T15: proposes against the order origin has now, not the checkout's possibly older copy: fetches, writes the
 * manifest and order file of `origin/<branch>` to a temp dir and runs the job's propose there. A base the live index
 * served before a newer merge is refused as stale, and the card reloads (the existing conflict re-apply).
 */
export function proposeFromOrigin(
  options: { checkout: string; run?: ReorderJobRun; baseBranch?: string; fetchTimeoutMs?: number } & ReorderRequest,
): OrderProposal {
  const baseBranch = options.baseBranch ?? 'main';
  fetchOrigin(options.checkout, baseBranch, options.fetchTimeoutMs);
  const dir = mkdtempSync(join(tmpdir(), 'nerv-order-origin-'));
  try {
    const manifestText = git(['-C', options.checkout, 'show', `origin/${baseBranch}:.solution.json`]);
    const orderFile = orderFileOf(manifestText);
    writeFileSync(join(dir, '.solution.json'), manifestText);
    mkdirSync(dirname(join(dir, orderFile)), { recursive: true });
    writeFileSync(join(dir, orderFile), git(['-C', options.checkout, 'show', `origin/${baseBranch}:${orderFile}`]));
    return proposeSolutionOrder({ ...options, orderDir: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface ReorderPrResult {
  prUrl: string;
  branch: string;
  moves: ReorderMove[];
  base: string;
}

const FETCH_TIMEOUT_MS = 60_000;

const git = (args: ['-C', string, ...string[]]) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: FETCH_TIMEOUT_MS,
    env: besideJobsGitEnv(args[1]),
  });

const fetchOrigin = (checkout: string, branch: string, timeoutMs = FETCH_TIMEOUT_MS) =>
  runRemoteGitSync(['-C', checkout, 'fetch', '-q', 'origin', branch], {
    encoding: 'utf8',
    timeoutMs,
    env: besideJobsGitEnv(checkout),
  });

/**
 * Opens the reorder PR: re-validates the proposal at run time (the base may have changed since the card loaded it),
 * commits it in a temporary worktree branched from the coordinator's default branch, pushes and opens the PR with
 * `pushBranchAndOpenPr`, then removes the worktree and the local branch. Only ever called behind the approved gate.
 */
export function openReorderPr(
  options: { checkout: string; run?: ReorderJobRun; opener?: CodingJobPrOpener; baseBranch?: string } & ReorderRequest,
): ReorderPrResult {
  const checkout = resolve(options.checkout);
  const baseBranch = options.baseBranch ?? 'main';
  const tmp = mkdtempSync(join(tmpdir(), 'nerv-reorder-pr-'));
  const worktreePath = join(tmp, 'wt');
  const branch = `reorder/${Date.now()}`;
  try {
    // F-164-T15: branch from origin as it is now and propose against that copy, so a base the live index served
    // before a newer merge is refused as stale here, before any commit.
    fetchOrigin(checkout, baseBranch);
    git(['-C', checkout, 'worktree', 'add', '-b', branch, worktreePath, `origin/${baseBranch}`]);
    const proposal = proposeSolutionOrder({ ...options, orderDir: worktreePath });
    if (!proposal.ok) throw new Error(proposal.message);
    if (!proposal.title || proposal.moves.length === 0)
      throw new Error('the proposed order matches the current order; nothing to reorder.');
    const orderFile = orderFileOf(readFileSync(join(worktreePath, '.solution.json'), 'utf8'));
    writeFileSync(join(worktreePath, orderFile), proposal.content);
    git(['-C', worktreePath, 'add', orderFile]);
    git(['-C', worktreePath, 'commit', '-m', proposal.title]);
    const pushed = pushBranchAndOpenPr(
      {
        worktreePath,
        repoPath: checkout,
        branch,
        // F-191-T19: the commit NERV just made from the approved card.
        head: branchHead(worktreePath, branch),
        baseBranch,
        title: proposal.title,
        body: `Reorder of the solution order, approved by the owner on the NERV live index card.\nMoves: ${proposal.moves.map((m) => (m.from === null ? `add ${m.ref} at ${m.to}` : `${m.ref} ${m.from}→${m.to}`)).join(', ')}\n\n${NO_REPAIR}`,
      },
      options.opener,
    );
    return { prUrl: pushed.prUrl, branch, moves: proposal.moves, base: proposal.base };
  } finally {
    // The worktree and branch are NERV's own temporaries: remove them even when the push or PR failed.
    try {
      git(['-C', checkout, 'worktree', 'remove', '--force', worktreePath]);
    } catch {
      /* already gone */
    }
    try {
      git(['-C', checkout, 'branch', '-D', branch]);
    } catch {
      /* never created */
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** F-164-T26: the coordinator files the positions job reads (coordinator:F-035-T06, F-035-T08). */
const POSITIONS_FILE = 'docs/solution-positions.json';
const AREAS_FILE = 'docs/solution-areas.json';

/** Writes the manifest, area order and positions file (when origin has one) of `origin/<branch>` to `dir`. */
function copyPositionsFromOrigin(checkout: string, baseBranch: string, dir: string): void {
  fetchOrigin(checkout, baseBranch);
  mkdirSync(join(dir, 'docs'), { recursive: true });
  for (const file of ['.solution.json', AREAS_FILE, POSITIONS_FILE]) {
    let text: string;
    try {
      text = git(['-C', checkout, 'show', `origin/${baseBranch}:${file}`]);
    } catch (e) {
      if (file === POSITIONS_FILE) continue; // no positions yet: the job places by area only
      throw e;
    }
    writeFileSync(join(dir, file), text);
  }
}

/** F-164-T26: the positions and the area order as origin has them now, with the bases a commit is checked against. */
export function showPositionsFromOrigin(options: {
  checkout: string;
  run?: ReorderJobRun;
  baseBranch?: string;
}): PositionsView {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-positions-'));
  try {
    copyPositionsFromOrigin(options.checkout, options.baseBranch ?? 'main', dir);
    const run = options.run ?? jobRun(options.checkout);
    return readShowAnswers(
      JSON.parse(run(['show-positions', '--checkout', dir])),
      JSON.parse(run(['show-areas', '--checkout', dir])),
    );
  } catch (e) {
    return { state: 'failed', reason: e instanceof Error ? e.message.slice(0, 300) : 'the reorder job failed' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs the job's propose-positions and propose-areas in `dir`: the files that change, or the refusal. */
function proposePositionsIn(
  dir: string,
  request: PositionsRequest,
  run: ReorderJobRun,
):
  | { ok: true; title: string; files: { path: string; content: string }[] }
  | { ok: false; message: string; stale: boolean } {
  const no = (message: string) => ({ ok: false as const, message, stale: isStalePositionsMessage(message) });
  const files: { path: string; content: string }[] = [];
  const titles: string[] = [];
  const tmp = mkdtempSync(join(tmpdir(), 'nerv-positions-args-'));
  try {
    if (request.positions) {
      const file = join(tmp, 'positions.json');
      writeFileSync(file, JSON.stringify(request.positions));
      const r = readProposeAnswer(
        JSON.parse(
          run(['propose-positions', '--checkout', dir, '--positions-file', file, '--base', request.positionsBase!]),
        ),
      );
      if (!r.ok) return no(r.message);
      const current = join(dir, POSITIONS_FILE);
      const was = existsSync(current) ? readFileSync(current, 'utf8') : '{"now": [], "areas": {}}';
      if (JSON.stringify(JSON.parse(was)) !== JSON.stringify(JSON.parse(r.content))) {
        files.push({ path: POSITIONS_FILE, content: r.content });
        titles.push(r.title ?? 'Reorder solution positions and Now pins');
      }
    }
    if (request.areaOrder) {
      const file = join(tmp, 'areas.json');
      writeFileSync(file, JSON.stringify(request.areaOrder));
      const r = readProposeAnswer(
        JSON.parse(run(['propose-areas', '--checkout', dir, '--refs-file', file, '--base', request.areasBase!])),
      );
      if (!r.ok) return no(r.message);
      if (r.title) {
        files.push({ path: AREAS_FILE, content: r.content });
        titles.push(r.title);
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  if (!files.length) return no('nothing to change: the positions and area order are as on main');
  return { ok: true, title: titles.join('; '), files };
}

/** F-164-T26: checks a positions change against origin as it is now, without writing anything. */
export function proposePositionsFromOrigin(
  options: { checkout: string; run?: ReorderJobRun; baseBranch?: string } & PositionsRequest,
): PositionsProposal {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-positions-'));
  try {
    copyPositionsFromOrigin(options.checkout, options.baseBranch ?? 'main', dir);
    const r = proposePositionsIn(dir, options, options.run ?? jobRun(options.checkout));
    return r.ok ? { ok: true, title: r.title } : r;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * F-164-T26: opens one PR with the positions and/or area order rewrite, as openReorderPr does for the order: a temp
 * worktree from origin, the job re-validates at run time, commit, push, PR; never merges. Only behind the Orange gate.
 */
export function openPositionsPr(
  options: {
    checkout: string;
    run?: ReorderJobRun;
    opener?: CodingJobPrOpener;
    baseBranch?: string;
  } & PositionsRequest,
): { prUrl: string; branch: string; title: string } {
  const checkout = resolve(options.checkout);
  const baseBranch = options.baseBranch ?? 'main';
  const tmp = mkdtempSync(join(tmpdir(), 'nerv-positions-pr-'));
  const worktreePath = join(tmp, 'wt');
  const branch = `positions/${Date.now()}`;
  try {
    fetchOrigin(checkout, baseBranch);
    git(['-C', checkout, 'worktree', 'add', '-b', branch, worktreePath, `origin/${baseBranch}`]);
    const r = proposePositionsIn(worktreePath, options, options.run ?? jobRun(checkout));
    if (!r.ok) throw new Error(r.message);
    for (const f of r.files) writeFileSync(join(worktreePath, f.path), f.content);
    git(['-C', worktreePath, 'add', ...r.files.map((f) => f.path)]);
    git(['-C', worktreePath, 'commit', '-m', r.title]);
    const pushed = pushBranchAndOpenPr(
      {
        worktreePath,
        repoPath: checkout,
        branch,
        // F-191-T19: the commit NERV just made from the approved card.
        head: branchHead(worktreePath, branch),
        baseBranch,
        title: r.title,
        body: `Solution positions and area order, approved by the owner in the NERV Workshop.\nFiles: ${r.files.map((f) => f.path).join(', ')}\n\n${NO_REPAIR}`,
      },
      options.opener,
    );
    return { prUrl: pushed.prUrl, branch, title: r.title };
  } finally {
    try {
      git(['-C', checkout, 'worktree', 'remove', '--force', worktreePath]);
    } catch {
      /* already gone */
    }
    try {
      git(['-C', checkout, 'branch', '-D', branch]);
    } catch {
      /* never created */
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** F-164-T27: the local checkout of a repository of the solution: the coordinator's, or its manifest path from it. */
function repoCheckout(
  checkout: string,
  solution: { id?: string; repositories?: { id: string; path?: string }[] },
  repo: string,
) {
  if (repo === (solution.id ?? 'solution')) return checkout;
  const entry = solution.repositories?.find((r) => r.id === repo);
  if (!entry?.path) throw new Error(`unknown repository ${repo}`);
  return resolve(checkout, entry.path);
}

/** Extracts `paths` of `origin/<branch>` of the repository at `src` into `dir`; a path origin lacks is skipped. */
function extractFromOrigin(src: string, branch: string, paths: string[], dir: string): void {
  fetchOrigin(src, branch);
  mkdirSync(dir, { recursive: true });
  for (const path of paths) {
    let tar: Buffer;
    try {
      tar = execFileSync('git', ['-C', src, 'archive', `origin/${branch}`, path], {
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 64 * 1024 * 1024,
        env: besideJobsGitEnv(src),
      });
    } catch {
      continue; // not on origin: the job reports what it misses
    }
    execFileSync('tar', ['-x', '-C', dir], { input: tar });
  }
}

/** Runs the area-edit job on copies of origin: the coordinator's files, and the owning project's at its manifest path. */
function areaEditIn(options: { checkout: string; run?: ReorderJobRun; baseBranch?: string } & AreaEditRequest) {
  const baseBranch = options.baseBranch ?? 'main';
  const checkout = resolve(options.checkout);
  const tmp = mkdtempSync(join(tmpdir(), 'nerv-area-edit-'));
  try {
    const coordinator = join(tmp, 'c', 'coordinator');
    extractFromOrigin(checkout, baseBranch, ['.solution.json', AREAS_FILE, POSITIONS_FILE], coordinator);
    const solution = JSON.parse(readFileSync(join(coordinator, '.solution.json'), 'utf8')) as {
      id?: string;
      repositories?: { id: string; path?: string }[];
    };
    const project = repoCheckout(coordinator, solution, options.repo);
    extractFromOrigin(
      repoCheckout(checkout, solution, options.repo),
      baseBranch,
      ['docs/areas.json', 'docs/work/tasks'],
      project,
    );
    const answer = readAreaEditAnswer(
      JSON.parse((options.run ?? jobRun(checkout, 'area-edit.mjs'))(areaEditArgs(options, coordinator))),
    );
    return { answer, solution };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** F-164-T27: checks an area edit against origin as it is now and names the repositories it would change. */
export function proposeAreaEditFromOrigin(
  options: { checkout: string; run?: ReorderJobRun; baseBranch?: string } & AreaEditRequest,
): AreaEditProposal {
  const { answer } = areaEditIn(options);
  if (!answer.ok) return answer;
  return { ok: true, title: answer.title, repos: [...new Set(answer.changes.map((c) => c.repo))] };
}

/**
 * F-164-T27: opens the area edit's PRs, one per repository touched, each from a temporary worktree of that
 * repository's origin; the job re-validates at run time. Never merges; only behind the approved Orange gate.
 */
export function openAreaEditPrs(
  options: { checkout: string; run?: ReorderJobRun; opener?: CodingJobPrOpener; baseBranch?: string } & AreaEditRequest,
): { prUrl: string; prUrls: string[]; branch: string; title: string } {
  const baseBranch = options.baseBranch ?? 'main';
  const { answer, solution } = areaEditIn(options);
  if (!answer.ok) throw new Error(answer.message);
  const branch = `areas/${Date.now()}`;
  const prUrls: string[] = [];
  for (const repo of [...new Set(answer.changes.map((c) => c.repo))]) {
    const local = repoCheckout(resolve(options.checkout), solution, repo);
    const tmp = mkdtempSync(join(tmpdir(), 'nerv-area-edit-pr-'));
    const worktreePath = join(tmp, 'wt');
    try {
      fetchOrigin(local, baseBranch);
      git(['-C', local, 'worktree', 'add', '-b', branch, worktreePath, `origin/${baseBranch}`]);
      const files = answer.changes.filter((c) => c.repo === repo);
      for (const f of files) {
        mkdirSync(dirname(join(worktreePath, f.path)), { recursive: true });
        writeFileSync(join(worktreePath, f.path), f.content);
      }
      git(['-C', worktreePath, 'add', ...files.map((f) => f.path)]);
      git(['-C', worktreePath, 'commit', '-m', answer.title]);
      const pushed = pushBranchAndOpenPr(
        {
          worktreePath,
          repoPath: local,
          branch,
          // F-191-T19: the commit NERV just made from the approved card.
          head: branchHead(worktreePath, branch),
          baseBranch,
          title: answer.title,
          body: `Area edit, approved by the owner in the NERV Workshop (one PR per repository touched).\nFiles: ${files.map((f) => f.path).join(', ')}\n\n${NO_REPAIR}`,
        },
        options.opener,
      );
      prUrls.push(pushed.prUrl);
    } catch (e) {
      const opened = prUrls.length ? ` Already opened: ${prUrls.join(', ')}.` : '';
      throw new Error(`${e instanceof Error ? e.message : String(e)} (${repo}).${opened}`);
    } finally {
      try {
        git(['-C', local, 'worktree', 'remove', '--force', worktreePath]);
      } catch {
        /* already gone */
      }
      try {
        git(['-C', local, 'branch', '-D', branch]);
      } catch {
        /* never created */
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return { prUrl: prUrls[0]!, prUrls, branch, title: answer.title };
}

/** F-169-T04: the solution manifest as origin has it, for the repositories' checkouts. */
function solutionAtOrigin(checkout: string, baseBranch: string) {
  fetchOrigin(checkout, baseBranch);
  return JSON.parse(git(['-C', checkout, 'show', `origin/${baseBranch}:.solution.json`])) as {
    id?: string;
    repositories?: { id: string; path?: string }[];
  };
}

/**
 * F-169-T04, F-185-T03: each item's repository, local checkout and step file, checked against that repository's origin.
 */
function stepsByRepo<T extends { ref: string }>(checkout: string, baseBranch: string, items: readonly T[]) {
  const solution = solutionAtOrigin(checkout, baseBranch);
  const repos = new Map<string, { local: string; items: (T & { path: string })[] }>();
  for (const item of items) {
    const [repo, id] = item.ref.split(':') as [string, string];
    let entry = repos.get(repo);
    if (!entry) {
      const local = repoCheckout(resolve(checkout), solution, repo);
      if (local !== resolve(checkout)) fetchOrigin(local, baseBranch);
      entry = { local, items: [] };
      repos.set(repo, entry);
    }
    const path = `docs/work/tasks/${id}.json`;
    try {
      git(['-C', entry.local, 'cat-file', '-e', `origin/${baseBranch}:${path}`]);
    } catch {
      throw new Error(`${repo} has no step ${id} on ${baseBranch}`);
    }
    entry.items.push({ ...item, path });
  }
  return repos;
}

/**
 * F-169-T04, F-185-T03: edits step files, one PR per repository from a temporary worktree of its origin; every edit is
 * tried on origin's file first, so a refused step stops the request before any PR. Never another repository's
 * backlog, never the working copy; never merges; only behind the approved Orange gate.
 */
function stepFilePrs<T extends { ref: string }>(options: {
  checkout: string;
  opener?: CodingJobPrOpener;
  baseBranch: string;
  items: readonly T[];
  prefix: string;
  title: (items: readonly T[]) => string;
  body: (items: readonly T[]) => string;
  edit: (taskJson: string, item: T) => string;
}): { prUrls: string[]; branch: string; committed: T[] } {
  const { baseBranch } = options;
  const repos = stepsByRepo(options.checkout, baseBranch, options.items);
  for (const { local, items } of repos.values())
    for (const item of items) options.edit(git(['-C', local, 'show', `origin/${baseBranch}:${item.path}`]), item);
  const branch = `${options.prefix}/${Date.now()}`;
  const prUrls: string[] = [];
  const committed: T[] = [];
  for (const [repo, { local, items }] of repos) {
    const tmp = mkdtempSync(join(tmpdir(), `nerv-${options.prefix}-pr-`));
    const worktreePath = join(tmp, 'wt');
    const title = options.title(items);
    try {
      git(['-C', local, 'worktree', 'add', '-b', branch, worktreePath, `origin/${baseBranch}`]);
      for (const item of items) {
        const file = join(worktreePath, item.path);
        writeFileSync(file, options.edit(readFileSync(file, 'utf8'), item));
      }
      git(['-C', worktreePath, 'add', ...items.map((i) => i.path)]);
      git(['-C', worktreePath, 'commit', '-m', title]);
      const pushed = pushBranchAndOpenPr(
        {
          worktreePath,
          repoPath: local,
          branch,
          baseBranch,
          title,
          body: options.body(items),
          head: branchHead(worktreePath, branch),
        },
        options.opener,
      );
      prUrls.push(pushed.prUrl);
      committed.push(...options.items.filter((i) => items.some((x) => x.ref === i.ref)));
    } catch (e) {
      const opened = prUrls.length ? ` Already opened: ${prUrls.join(', ')}.` : '';
      throw new Error(`${e instanceof Error ? e.message : String(e)} (${repo}).${opened}`);
    } finally {
      try {
        git(['-C', local, 'worktree', 'remove', '--force', worktreePath]);
      } catch {
        /* already gone */
      }
      try {
        git(['-C', local, 'branch', '-D', branch]);
      } catch {
        /* never created */
      }
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return { prUrls, branch, committed };
}

const notesTitle = (notes: readonly { ref: string }[]) =>
  `docs(${notes.map((n) => n.ref.split(':')[1]).join(', ')}): owner notes from the NERV Workshop`;

/** F-169-T04: checks the notes against origin as it is now and names the repositories their PRs would change. */
export function proposeNotesFromOrigin(
  options: { checkout: string; baseBranch?: string } & NotesPrRequest,
): { ok: true; title: string; repos: string[] } | { ok: false; message: string } {
  try {
    const repos = stepsByRepo(options.checkout, options.baseBranch ?? 'main', options.notes);
    return { ok: true, title: notesTitle(options.notes), repos: [...repos.keys()] };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'unexpected error' };
  }
}

/**
 * F-169-T04: writes each note into its step's task file as owner evidence (the owner's words and the date), one PR per
 * repository from a temporary worktree of its origin; never another repository's backlog, never the working copy.
 * Never merges; only behind the approved Orange gate.
 */
export function openNotesPrs(
  options: { checkout: string; opener?: CodingJobPrOpener; baseBranch?: string } & NotesPrRequest,
): { prUrl: string; prUrls: string[]; branch: string; title: string; committed: NotesPrRequest['notes'] } {
  const { prUrls, branch, committed } = stepFilePrs({
    checkout: options.checkout,
    ...(options.opener ? { opener: options.opener } : {}),
    baseBranch: options.baseBranch ?? 'main',
    items: options.notes,
    prefix: 'notes',
    title: notesTitle,
    body: (notes) =>
      `Owner notes from the NERV Workshop, approved by the owner, added to each step's acceptance as dated owner evidence.\nSteps: ${notes.map((n) => n.ref).join(', ')}`,
    edit: (taskJson, n) => noteEvidence(taskJson, n),
  });
  return { prUrl: prUrls[0]!, prUrls, branch, title: notesTitle(options.notes), committed };
}

/**
 * F-185-T03: writes each step's runner (or removes it) in its task file, one PR per repository from a temporary
 * worktree of its origin, each PR listing the old and new runner and the evidence; never merges, only behind the
 * owner's card (`solution.runner_pr` has `card: true`).
 */
export function openRunnerPrs(
  options: { checkout: string; opener?: CodingJobPrOpener; baseBranch?: string } & RunnerPrRequest,
): { prUrl: string; prUrls: string[]; branch: string; title: string } {
  const title = (items: readonly { ref: string }[]) =>
    `docs(${items.map((n) => n.ref.split(':')[1]).join(', ')}): runner from the NERV Workshop`;
  const before = new Map<string, string>();
  const { prUrls, branch } = stepFilePrs({
    checkout: options.checkout,
    ...(options.opener ? { opener: options.opener } : {}),
    baseBranch: options.baseBranch ?? 'main',
    items: options.runners,
    prefix: 'runner',
    title,
    body: (items) =>
      [
        "Each step's runner (the harness `runner` field), chosen in the NERV Workshop and approved by the owner on its card.",
        ...items.map(
          (r) =>
            `- ${r.ref}: ${before.get(r.ref) ?? 'no runner'} -> ${r.runner ?? 'no runner'}${r.evidence ? ` (${r.evidence})` : ''}`,
        ),
      ].join('\n'),
    edit: (taskJson, r) => {
      const old = (JSON.parse(taskJson) as { runner?: unknown }).runner;
      if (typeof old === 'string') before.set(r.ref, old);
      return withRunner(taskJson, r.runner);
    },
  });
  return { prUrl: prUrls[0]!, prUrls, branch, title: title(options.runners) };
}

/**
 * F-169-T07: where a new record goes in `repo`: its checkout, fetched, and its record and task folders as origin's
 * .harness.json names them; a project that keeps no record sources is refused.
 */
function recordSourcesAt(checkout: string, baseBranch: string, repo: string) {
  const local = repoCheckout(resolve(checkout), solutionAtOrigin(checkout, baseBranch), repo);
  if (local !== resolve(checkout)) fetchOrigin(local, baseBranch);
  let items: { enabled?: boolean; records?: string; tasks?: string } | undefined;
  try {
    items = (
      JSON.parse(git(['-C', local, 'show', `origin/${baseBranch}:.harness.json`])) as { workItems?: typeof items }
    ).workItems;
  } catch {
    items = undefined;
  }
  if (!items?.enabled) throw new Error(`${repo} keeps no record sources (workItems in .harness.json)`);
  return { local, records: items.records ?? 'docs/work/records', tasks: items.tasks ?? 'docs/work/tasks' };
}

/** F-169-T07: the next free record ID in a tree: record and task file names, the ledger and archive headings. */
function nextIdIn(dir: string, records: string, tasks: string): string {
  const names = (sub: string) => (existsSync(join(dir, sub)) ? readdirSync(join(dir, sub)) : []);
  const archive = names('docs/archive')
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/archive/${f}`);
  const texts = ['docs/BACKLOG.md', ...archive]
    .filter((f) => existsSync(join(dir, f)))
    .map((f) => readFileSync(join(dir, f), 'utf8'));
  return nextRecordId([...names(records), ...names(tasks)], texts);
}

/** F-166-T18: the IDs of `n` new records from the first free one, in order. */
const idsFrom = (first: string, n: number): string[] =>
  Array.from({ length: n }, (_, i) => `F-${String(Number(first.slice(2)) + i).padStart(3, '0')}`);

/** The PR's title; F-166-T18: one PR for every accepted finding of a panel names each record. */
const newRecordTitle = (id: string, request: NewRecordRequest) => {
  const n = request.findings?.length;
  if (!n) return `docs(${id}): new record from the NERV Workshop: ${request.title}`;
  return n === 1
    ? `docs(${id}): new record from a NERV review finding`
    : `docs(${idsFrom(id, n).join(', ')}): new records from NERV review findings`;
};

/** F-169-T07: checks the project against origin as it is now and names the record's ID and the PR's title. */
export function proposeNewRecordFromOrigin(
  options: { checkout: string; baseBranch?: string } & NewRecordRequest,
): { ok: true; id: string; title: string } | { ok: false; message: string } {
  const baseBranch = options.baseBranch ?? 'main';
  try {
    const { local, records, tasks } = recordSourcesAt(options.checkout, baseBranch, options.repo);
    const tmp = mkdtempSync(join(tmpdir(), 'nerv-new-record-'));
    try {
      extractFromOrigin(local, baseBranch, [records, tasks, 'docs/BACKLOG.md', 'docs/archive'], tmp);
      const id = nextIdIn(tmp, records, tasks);
      return { ok: true, id, title: newRecordTitle(id, options) };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'unexpected error' };
  }
}

/**
 * F-169-T07: writes the draft record and its first step into the picked project as one PR from a temporary worktree
 * of its origin; never another repository, never the working copy. Never merges; only behind the approved Orange gate.
 */
export function openNewRecordPr(
  options: { checkout: string; opener?: CodingJobPrOpener; baseBranch?: string } & NewRecordRequest,
): { prUrl: string; branch: string; id: string; ids: string[]; title: string } {
  const baseBranch = options.baseBranch ?? 'main';
  const { local, records, tasks } = recordSourcesAt(options.checkout, baseBranch, options.repo);
  const branch = `new-record/${Date.now()}`;
  const tmp = mkdtempSync(join(tmpdir(), 'nerv-new-record-pr-'));
  const worktreePath = join(tmp, 'wt');
  try {
    git(['-C', local, 'worktree', 'add', '-b', branch, worktreePath, `origin/${baseBranch}`]);
    const id = nextIdIn(worktreePath, records, tasks);
    const title = newRecordTitle(id, options);
    const date = new Date().toISOString().slice(0, 10);
    // F-190-T01: a project whose records are JSON and prose (harness 12.4.0) gets its new records in that form too.
    const recordsDir = join(worktreePath, records);
    const asJson = existsSync(recordsDir) && readdirSync(recordsDir).some((f) => /^[BF]-\d{3}\.json$/.test(f));
    // F-166-T18: a record per accepted finding, with consecutive IDs, all in this one PR.
    const accepted = options.findings;
    const ids = idsFrom(id, accepted?.length ?? 1);
    const drafts = accepted
      ? accepted.map((f, i) => ({
          id: ids[i]!,
          ...draftRecord(ids[i]!, f.text, date, f.evidence ?? undefined, { review: f.review, text: f.text }, asJson),
        }))
      : [{ id, ...draftRecord(id, options.title, date, options.gap?.evidence, undefined, asJson) }];
    const files: string[] = [];
    for (const d of drafts)
      for (const [f, text] of [
        [`${records}/${d.id}.md`, d.record],
        ...(d.json === undefined ? [] : [[`${records}/${d.id}.json`, d.json] as const]),
        [`${tasks}/${d.id}-T01.json`, d.step],
      ] as const) {
        mkdirSync(dirname(join(worktreePath, f)), { recursive: true });
        writeFileSync(join(worktreePath, f), text);
        files.push(f);
      }
    git(['-C', worktreePath, 'add', ...files]);
    git(['-C', worktreePath, 'commit', '-m', title]);
    const what = accepted
      ? [
          'New records drafted from review findings the owner accepted in one NERV Summary panel, approved by the owner.',
          ...accepted.map((f, i) => `- ${ids[i]} (${f.review}): ${f.text}`),
        ].join('\n')
      : `${options.gap ? 'A new record drafted from a NERV Gap review proposal' : 'A new record drafted from the NERV Workshop search (it found no open work with these words)'}, approved by the owner.`;
    const pushed = pushBranchAndOpenPr(
      {
        worktreePath,
        repoPath: local,
        branch,
        baseBranch,
        title,
        body: `${what}\nFiles: ${files.join(', ')}`,
        // F-191-T19: the commit NERV just made from the approved card.
        head: branchHead(worktreePath, branch),
      },
      options.opener,
    );
    return { prUrl: pushed.prUrl, branch, id, ids, title };
  } catch (e) {
    throw new Error(`${e instanceof Error ? e.message : String(e)} (${options.repo}).`);
  } finally {
    try {
      git(['-C', local, 'worktree', 'remove', '--force', worktreePath]);
    } catch {
      /* already gone */
    }
    try {
      git(['-C', local, 'branch', '-D', branch]);
    } catch {
      /* never created */
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}
