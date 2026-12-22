/**
 * B-516-T01: what holds a repository's steps now, asked of GitHub just before a queue starts one. The live index reads a
 * step's PRs from its record on main, which does not name an open job PR yet, and picks a claim up only when something
 * else in the repository changed; a step free in the graph may be in a PR or claimed. Plain TypeScript.
 */
import type { StepClaim, WorkGraphNode } from './live-index.ts';
import { shippedSteps, type ShippedWork } from './queues.ts';
import { ghLater, type GhRun } from './released-prerequisites.ts';
import { filesUnread, ShippedReader } from './shipped-work.ts';

export interface TakenSteps {
  /** The open PRs, by the words that name their steps (`shippedSteps`). */
  prs: readonly ShippedWork[];
  /** The active claims of the repository's registry (docs/agents/claims.md), by step (repo:ID). */
  claims: ReadonlyMap<string, StepClaim>;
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
export async function readTaken(repo: string, gh: GhRun = ghLater): Promise<TakenSteps> {
  // A reader of its own: the freeze's keeps an answer for ten minutes, too long for a PR just opened, and passes over
  // docs-only PRs. Its deadline comes before gh's own 10 s limit, so a slow list reads as a timeout.
  const [open, claims] = await Promise.all([
    new ShippedReader(gh, { deadlineMs: 8_000, docsToo: true }).readOpen([repo]),
    readClaims(repo, gh),
  ]);
  const unread = open.unread[0];
  if (unread) throw new TakenUnread(unread.why, unread.why.includes('did not answer'), unread.cut);
  return { prs: open.sources, claims };
}

async function readClaims(repo: string, gh: GhRun): Promise<Map<string, StepClaim>> {
  let text: string;
  try {
    text = await gh([
      'api',
      `repos/voidbrain/${repo}/contents/.harness-claims.json?ref=harness/claims-v1`,
      '-H',
      'Accept: application/vnd.github.raw',
    ]);
  } catch (e) {
    const { stderr, message, killed } = e as { stderr?: string; message: string; killed?: boolean };
    const why = String(stderr || message).split('\n')[0]!;
    if (why.includes('HTTP 404')) return new Map(); // no claims branch: nothing is claimed
    throw new TakenUnread(why.slice(0, 120), killed);
  }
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

/** The step's node with its open PR and its claim as GitHub has them now. */
export function withTaken(n: WorkGraphNode, taken: TakenSteps): WorkGraphNode {
  const ref = shippedSteps([n.id], taken.prs).get(n.id);
  return {
    ...n,
    prs: ref ? [...(n.prs ?? []), { number: Number(ref.slice('PR #'.length)), state: 'open', ci: null }] : n.prs,
    claim: taken.claims.get(n.id) ?? null,
  };
}
