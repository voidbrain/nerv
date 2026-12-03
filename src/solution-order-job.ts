/**
 * F-150: the node side of the solution order — runs the coordinator's reorder job (`tools/reorder.mjs show|propose`)
 * against the checkout named by config.json `solution.checkout`, and opens the reorder PR. Decision (b): the job
 * validates and rewrites only; NERV commits the proposal in a temporary worktree and opens the PR with its own PR
 * tool, behind the approved Orange gate (`solution.reorder_pr`), never merging and never touching the primary
 * checkout's working tree.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { gitCommandEnv, pushBranchAndOpenPr, type CodingJobPrOpener } from './coding-job.ts';
import {
  isStaleOrderMessage,
  readOrderProposeAnswer,
  readOrderShowAnswer,
  type OrderProposal,
  type ReorderMove,
  type ReorderRequest,
  type SolutionOrderView,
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

/** The order as the job's `show` reads it, or why it cannot be shown. */
export function readSolutionOrder(options: { checkout: string; run?: ReorderJobRun }): SolutionOrderView {
  try {
    const out = (options.run ?? jobRun(options.checkout))(['show', '--checkout', options.checkout]);
    return { state: 'ready', ...readOrderShowAnswer(JSON.parse(out)) };
  } catch (e) {
    return { state: 'failed', reason: (e instanceof Error ? e.message : 'The order could not be read.').slice(0, 300) };
  }
}

/** The job's `propose`: validates the new order against the loaded base and the dependency edges, read-only on git. */
export function proposeSolutionOrder(
  options: { checkout: string; run?: ReorderJobRun } & ReorderRequest,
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
      options.checkout,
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
  const proposal = proposeSolutionOrder(options);
  if (!proposal.ok) throw new Error(proposal.message);
  if (!proposal.title || proposal.moves.length === 0)
    throw new Error('the proposed order matches the current order; nothing to reorder.');
  const checkout = resolve(options.checkout);
  const manifest = JSON.parse(readFileSync(join(checkout, '.solution.json'), 'utf8')) as { order?: unknown };
  const orderFile = typeof manifest.order === 'string' && manifest.order ? manifest.order : 'docs/solution-order.md';
  if (isAbsolute(orderFile) || relative(checkout, resolve(checkout, orderFile)).startsWith('..'))
    throw new Error('the solution manifest names an order file outside the checkout.');
  const baseBranch = options.baseBranch ?? 'main';
  const tmp = mkdtempSync(join(tmpdir(), 'nerv-reorder-pr-'));
  const worktreePath = join(tmp, 'wt');
  const branch = `reorder/${Date.now()}`;
  try {
    git(['-C', checkout, 'worktree', 'add', '-b', branch, worktreePath, baseBranch]);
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
