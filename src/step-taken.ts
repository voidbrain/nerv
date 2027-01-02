/**
 * B-516-T01: what holds a repository's steps now, asked of GitHub just before a queue starts one. The live index reads a
 * step's PRs from its record on main, which does not name an open job PR yet, and picks a claim up only when something
 * else in the repository changed; a step free in the graph may be in a PR or claimed. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { branchStep } from './coding-job.ts';
import { PR_WORKER_MS } from './executors.ts';
import type { StepClaim, WorkGraphNode } from './live-index.ts';
import { shippedSteps, type ShippedWork } from './queues.ts';
import { ghLaterAs, type GhRun } from './released-prerequisites.ts';
import { filesUnread, ShippedReader } from './shipped-work.ts';

/** B-638: the statuses with no work left to start; a verify-and-close step still starts on `implemented`. */
const FINISHED: ReadonlySet<string> = new Set(['implemented', 'verified', 'closed']);

export interface TakenSteps {
  /** The open PRs, by the words that name their steps (`shippedSteps`). */
  prs: readonly ShippedWork[];
  /** The active claims of the repository's registry (docs/agents/claims.md), by step (repo:ID). */
  claims: ReadonlyMap<string, StepClaim>;
  /** B-638: a step's status as its file on the default branch has it now, null when it has no file (absent: not asked). */
  onMain?(step: string): Promise<string | null>;
}

/** Why GitHub was not read, for the queue to say in the owner's language: no answer in time, an HTTP error, or neither. */
export class TakenUnread extends Error {
  readonly timedOut: boolean;
  /** The HTTP status GitHub answered with, when it did. */
  readonly status: string | undefined;
  /** B-516-T04: GitHub answered, and the repository has more open PRs than this, the most NERV reads. */
  readonly cut: number | undefined;
  constructor(detail: string, timedOut = false, cut?: number) {
    super(detail);
    this.cut = cut;
    this.status = /HTTP (\d{3})/.exec(detail)?.[1];
    this.timedOut = timedOut;
  }
}

/** The open PRs and claims of voidbrain/`repo`; rejects with TakenUnread when either cannot be read whole. */
export async function readTaken(repo: string, gh: GhRun = ghLaterAs('taken steps')): Promise<TakenSteps> {
  // A reader of its own: the freeze's keeps an answer for ten minutes, too long for a PR just opened, and passes over
  // docs-only PRs. Its deadline comes before gh's own 10 s limit, so a slow list reads as a timeout.
  const [open, claims] = await Promise.all([
    new ShippedReader(gh, { deadlineMs: 8_000, docsToo: true }).readOpen([repo]),
    readClaims(repo, gh),
  ]);
  const unread = open.unread[0];
  if (unread) throw new TakenUnread(unread.why, unread.why.includes('did not answer'), unread.cut);
  return { prs: open.sources, claims, onMain: (step) => statusOnMain(step, gh) };
}

/** B-638: asked of GitHub, since the checkout the index reads, and its origin ref, may be older than the last merge. */
async function statusOnMain(step: string, gh: GhRun): Promise<string | null> {
  const [repo, id] = step.split(':');
  const text = await readFile(`repos/voidbrain/${repo}/contents/docs/work/tasks/${id}.json`, gh);
  if (text === null) return null;
  try {
    return String((JSON.parse(text) as { status?: unknown }).status).toLowerCase();
  } catch {
    return null; // a broken file says nothing, and asking again would not help: the index's word stands
  }
}

/** A file as GitHub has it now, null when it is not there; rejects with TakenUnread when it cannot be read. */
async function readFile(path: string, gh: GhRun): Promise<string | null> {
  try {
    return await gh(['api', path, '-H', 'Accept: application/vnd.github.raw']);
  } catch (e) {
    const { stderr, message, killed } = e as { stderr?: string; message: string; killed?: boolean };
    const why = String(stderr || message).split('\n')[0]!;
    if (why.includes('HTTP 404')) return null;
    throw new TakenUnread(why.slice(0, 120), killed);
  }
}

async function readClaims(repo: string, gh: GhRun): Promise<Map<string, StepClaim>> {
  const text = await readFile(`repos/voidbrain/${repo}/contents/.harness-claims.json?ref=harness/claims-v1`, gh);
  if (text === null) return new Map(); // no claims branch: nothing is claimed
  const { claims } = JSON.parse(text) as {
    claims: { task: string; owner: string; branch?: string; state: string; expires: number }[];
  };
  return new Map(
    claims
      .filter((c) => c.state === 'active')
      .map((c) => [
        `${repo}:${c.task}`,
        { owner: c.owner, branch: c.branch ?? null, since: null, expires: new Date(c.expires).toISOString() },
      ]),
  );
}

/** B-516-T06: the open PR that may do `step`, its file list cut before the step's file; none when the step is held. */
export function unreadPr(step: string, { prs, claims }: TakenSteps): number | undefined {
  if (claims.has(step) || shippedSteps([step], prs).has(step)) return undefined;
  const pr = filesUnread(step, prs);
  return pr && Number(pr.ref.slice('PR #'.length));
}

/**
 * B-638: why a queue does not start `step` although no open PR and no claim is known: a PR with a cut file list may do it,
 * or main already has it as finished and the live index is behind (right after a merge). Null: nothing speaks against it.
 */
export async function unsureStart(
  nodes: readonly WorkGraphNode[],
  step: string,
  taken: TakenSteps,
  cutText: (step: string, pr: number) => string,
  language: 'en' | 'it',
): Promise<string | null> {
  const cut = unreadPr(step, taken);
  if (cut) return cutText(step, cut);
  // An open PR holds it already (withTaken): main is not asked. A claim may have ended.
  if (shippedSteps([step], taken.prs).has(step)) return null;
  const status = await taken.onMain?.(step);
  if (!status || !FINISHED.has(status) || status === nodes.find((n) => n.id === step)?.status.toLowerCase())
    return null;
  return language === 'it'
    ? `${step} su main è già «${status}» e l’indice di NERV è rimasto indietro: non riparte`
    : `${step} is already ${status} on main and NERV's index is behind: it does not start again`;
}

/** F-185-T48: a step the work graph has no work for is asked of main at most this often. */
const MAIN_ASK_MS = 10 * 60_000;
/**
 * F-185-T48: how main has a step the work graph has no work for, when it is finished there; null when it is not, is not
 * found or cannot be read. F-185-T49: an answer asked just now (`asked`) is kept with its time, and stands until it is old.
 */
export async function finishedOnMain(
  read: ((repo: string) => Promise<TakenSteps>) | undefined,
  step: string,
  asked: Map<string, { at: number; status: string | null }>,
  now: Date,
): Promise<string | null> {
  if (!read) return null;
  const last = asked.get(step);
  if (last && now.getTime() - last.at < MAIN_ASK_MS) return last.status;
  asked.set(step, { at: now.getTime(), status: null });
  try {
    const status = await (await read(step.slice(0, step.indexOf(':')))).onMain?.(step);
    const finished = status && FINISHED.has(status) ? status : null;
    asked.set(step, { at: now.getTime(), status: finished });
    return finished;
  } catch {
    return null;
  }
}

/** F-185-T49: GitHub is asked about a finished step that is held beside other work at most this often. */
const HELD_READ_MS = 30_000;
/** F-185-T49: the open PRs and claims of `repo`, read again only when the last read (`kept`) is older than a short pause. */
export async function readHeld(
  read: (repo: string) => Promise<TakenSteps>,
  repo: string,
  kept: Map<string, { at: number; taken: TakenSteps }>,
  now: Date,
): Promise<TakenSteps> {
  const last = kept.get(repo);
  if (last && now.getTime() - last.at < HELD_READ_MS) return last.taken;
  const taken = await read(repo);
  kept.set(repo, { at: now.getTime(), taken });
  return taken;
}

/** B-516-T03: a finished job's Open PR card that waits for the owner: its approval id and the job. */
export interface WaitingJobCard {
  approval: string;
  job: string;
  /** It is approved, and its push has not said yet how it ended. */
  opening?: boolean;
}

/**
 * B-516-T03: the steps (repo:ID) whose job ended with a commit and whose `coding.push_pr` card is still open: work that
 * is only on this Mac, which GitHub cannot name. B-436-T03: also an approved one until its push has succeeded or
 * failed. After a restart, or when its time was over, nobody knows: it holds for as long as a push may take, and then
 * GitHub names the PR if there is one. A rejected or expired card holds nothing. The repository is the
 * folder the job's worktree belongs to.
 */
export function waitingJobCards(db: DatabaseSync, now: Date): Map<string, WaitingJobCard> {
  const rows = db
    .prepare(
      `SELECT a.id AS id, a.decision AS decision, x.args AS args FROM approvals a JOIN actions x ON x.id = a.action_id
   WHERE x.tool = 'coding.push_pr' AND ((a.decision IS NULL AND a.expires > ?) OR (a.decision = 'approve'
    AND EXISTS (SELECT 1 FROM grants g WHERE g.action_id = x.id AND g.revoked IS NULL
     AND (g.used > ? OR (g.used IS NULL AND (a.source LIKE 'grant:%' OR g.expires > ?))))
    AND NOT EXISTS (SELECT 1 FROM events e WHERE e.sortie_id = x.sortie_id AND e.action_id = x.id
     AND e.kind IN ('action.done','action.failed') AND json_extract(e.payload,'$.unknown') IS NULL)))`,
    )
    .all(now.toISOString(), new Date(now.getTime() - PR_WORKER_MS).toISOString(), now.toISOString()) as {
    id: string;
    decision: string | null;
    args: string;
  }[];
  const cards = new Map<string, WaitingJobCard>();
  for (const r of rows) {
    const { branch, worktreePath } = JSON.parse(r.args) as { branch: string; worktreePath: string };
    const step = branchStep(branch);
    // A card for a folder that is no job's worktree names no repository. On Windows the separator is a backslash.
    const repo = /([^\\/]+)\.worktrees[\\/]job-[^\\/]+$/.exec(worktreePath)?.[1]?.toLowerCase();
    if (!step || !repo) continue;
    cards.set(`${repo}:${step}`, {
      approval: r.id,
      job: branch.slice('coding/'.length),
      ...(r.decision ? { opening: true } : {}),
    });
  }
  return cards;
}

/** The step's node with its open PR and its claim as GitHub has them now. */
export function withTaken(n: WorkGraphNode, taken: TakenSteps): WorkGraphNode {
  const ref = shippedSteps([n.id], taken.prs).get(n.id);
  return {
    ...n,
    prs: ref ? [...(n.prs ?? []), { number: Number(ref.slice('PR #'.length)), state: 'open', ci: null }] : n.prs,
    claim: taken.claims.get(n.id) ?? null,
  };
}
