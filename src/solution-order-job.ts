/**
 * F-150: the node side of the solution order — runs the coordinator's reorder job (`tools/reorder.mjs propose`) from
 * the checkout named by config.json `solution.checkout`, against the order as origin has it now (F-164-T15: the card
 * reads the order from the live index, which can trail a merge), and opens the reorder PR. Decision (b): the job
 * validates and rewrites only; NERV commits the proposal in a temporary worktree and opens the PR with its own PR
 * tool, behind the approved Orange gate (`solution.reorder_pr`), never merging and never touching the primary
 * checkout's working tree.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { gitCommandEnv, pushBranchAndOpenPr, type CodingJobPrOpener } from './coding-job.ts';
import {
  isStaleOrderMessage,
  readOrderProposeAnswer,
  type OrderProposal,
  type ReorderMove,
  type ReorderRequest,
} from './solution-order.ts';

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
  (checkout: string): ReorderJobRun =>
  (args) => {
    try {
      return execFileSync(process.execPath, [join(checkout, 'tools', 'reorder.mjs'), ...args], {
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
  const orderFile = typeof manifest.order === 'string' && manifest.order ? manifest.order : 'docs/solution-order.md';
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
  options: { checkout: string; run?: ReorderJobRun; baseBranch?: string } & ReorderRequest,
): OrderProposal {
  const baseBranch = options.baseBranch ?? 'main';
  git(['-C', options.checkout, 'fetch', '-q', 'origin', baseBranch]);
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

const git = (args: string[]) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
    env: gitCommandEnv(),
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
    git(['-C', checkout, 'fetch', '-q', 'origin', baseBranch]);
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
        branch,
        baseBranch,
        title: proposal.title,
        body: `Reorder of the solution order, approved by the owner on the NERV live index card.\nMoves: ${proposal.moves.map((m) => (m.from === null ? `add ${m.ref} at ${m.to}` : `${m.ref} ${m.from}→${m.to}`)).join(', ')}`,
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
