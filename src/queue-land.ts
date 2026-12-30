/**
 * B-441-T12: a queue held by its repository's open-PR limit (F-185-T11) is not left to wait on the owner: NERV's lander
 * (src/lander.ts) lands the repository's green, reviewed, non-draft PRs (in one run, --no-join), and the failing ones are
 * named in one message. "Reviewed" is what src/review-gate.ts says (B-472): every agent posts as the same GitHub user, so
 * a "Review verdict: APPROVE" comment lands nothing. One sent back is named, never landed; one with no approval waits, and
 * the reason is said. The repositories are public, so anyone can comment: only a verdict by the gh user NERV runs as, or by
 * an OWNER, MEMBER or COLLABORATOR of the repository, is read at all. Plain TypeScript.
 */
import { execFile, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { redactOutput } from './coding-job-output.ts';
import { exitWords, sentBackOnHead } from './lander.ts';
import { queueName } from './queue-runs.ts';
import { PR_VIEW_FIELDS, parsePrState, type PrState } from './pr-state.ts';
import type { ReviewClass } from './review-class.ts';
import type { MayLand } from './may-land.ts';

export interface LandGreenResult {
  /** The PRs this call asked the lander to land. */
  started: number[];
  /** A lander already holds the repository: nothing was requested (the lock is checked, never a second lander). */
  running: boolean;
  /** Review of #2023: a merge-when-green outside NERV holds the repository's lock: nothing was requested. */
  outside?: { pid: number; prs: number[] };
  /** F-191-T11: automatic landing is switched off: nothing was read and nothing was requested. */
  off?: true;
  failing: { pr: number; why: string }[];
  /** F-241-T06: green PRs that need a review and have no approval that counts, each with the reason. */
  unread?: { pr: number; why: string }[];
  /** B-441-T13: PRs whose known-flaky failed check NERV re-ran, once (with the record that lists the flake). */
  reran?: { pr: number; record: string }[];
}

const REVIEWERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

interface PrComment {
  body?: unknown;
  author?: { login?: unknown } | null;
  authorAssociation?: unknown;
  createdAt?: unknown;
}

/** The newest verdict in the comments, and when it was written (null when GitHub did not say). */
export interface CommentVerdict {
  verdict: 'APPROVE' | 'CHANGES';
  head: string | null;
  body: string;
  at: string | null;
}

/**
 * The latest "Review verdict:" comment by a reviewer (`viewer`, the gh user NERV runs as, or an OWNER, MEMBER or
 * COLLABORATOR): APPROVE or CHANGES, the head it names and its text; null when there is none.
 */
export function latestVerdict(
  comments: unknown,
  viewer: string | null,
  reviewers: ReadonlySet<string> = REVIEWERS,
): CommentVerdict | null {
  let found: CommentVerdict | null = null;
  for (const c of Array.isArray(comments) ? (comments as PrComment[]) : []) {
    const login = c?.author?.login;
    const trusted =
      (viewer !== null && typeof login === 'string' && login === viewer) ||
      (typeof c?.authorAssociation === 'string' && reviewers.has(c.authorAssociation));
    if (!trusted) continue;
    const body = typeof c?.body === 'string' ? c.body : '';
    // review of #2023: the verdict is the comment's first line and its head a line of its own, so a quoted older
    // verdict further down is no verdict
    const v = /^\s*Review verdict:\s*(APPROVE|CHANGES)\b/.exec(body.split('\n', 1)[0]!);
    if (v)
      found = {
        verdict: v[1] as 'APPROVE' | 'CHANGES',
        head: /^[ \t]*head[ \t]+([0-9a-f]{40})[ \t\r]*$/m.exec(body)?.[1] ?? null,
        body,
        at: typeof c.createdAt === 'string' ? c.createdAt : null,
      };
  }
  return found;
}

const OWNER_ONLY = new Set(['OWNER']);
/** The longest reason the River shows. */
const REASON = 200;
/** How much of a verdict is read for its first finding: a comment may have 65,536 characters, on the service's thread. */
const READ = 4000;

/** The newest verdict by the repository's own account in a PR row of gh's list; undefined when the comments were cut. */
function listVerdict(row: Record<string, unknown>) {
  const all = Array.isArray(row.comments) ? row.comments : [];
  return all.length < LIST_COMMENTS ? latestVerdict(all, null, OWNER_ONLY) : undefined;
}

/**
 * F-241-T08: a PR row of gh's list (PR_VIEW_FIELDS and `comments`) that was sent back: the newest verdict by the
 * repository's own account says CHANGES on its current head, or GitHub's review decision asks for changes with no such
 * approval of that head; `reason` is the verdict's first finding, null when only GitHub says so. Null when it was not.
 * gh lists a PR's first 100 comments: with that many the newest may be missing, so they are not read. GitHub's decision
 * names no commit here, so only an approval or GitHub itself ends it.
 */
export function prSentBack(row: Record<string, unknown>): { reason: string | null } | null {
  if (String(row.state).toUpperCase() !== 'OPEN') return null;
  const review = listVerdict(row) ?? null;
  const verdict = review && review.head === row.headRefOid ? review : null;
  if (verdict?.verdict === 'CHANGES') return { reason: firstFinding(verdict.body) };
  return row.reviewDecision === 'CHANGES_REQUESTED' && !verdict ? { reason: null } : null;
}

/**
 * F-241-T05 (owner decision F-241-T04): every commit after `head` merges the base branch into the PR, by its title
 * ("Merge branch 'main' into …", GitHub's Update branch), and the last one is the PR's head. False when `head` is not
 * among them. A title proves nothing, so the change is compared too (`sameChange`). The one place that says so.
 */
export function onlyBaseMerged(
  commits: readonly { oid: string; headline: string }[],
  head: string,
  last: string,
  base: string,
): boolean {
  const at = commits.findIndex((c) => c.oid === head);
  if (at < 0 || at === commits.length - 1 || commits.at(-1)?.oid !== last) return false;
  const titles = [`branch '${base}'`, `branch 'origin/${base}'`, `remote-tracking branch 'origin/${base}'`];
  return commits.slice(at + 1).every((c) => titles.some((t) => c.headline.startsWith(`Merge ${t}`)));
}

/** The same for a row of `gh pr list`, whose commits may be missing. */
function onlyMainMergesAfter(row: Record<string, unknown>, head: string): boolean {
  const commits = Array.isArray(row.commits) ? (row.commits as { oid?: unknown; messageHeadline?: unknown }[]) : [];
  return onlyBaseMerged(
    commits.map((c) => ({ oid: String(c?.oid), headline: String(c?.messageHeadline) })),
    head,
    String(row.headRefOid),
    typeof row.baseRefName === 'string' && row.baseRefName ? row.baseRefName : 'main',
  );
}

/**
 * F-241-T05: the approved commit of a PR row when only merges of its base, by their titles, came after it; else null. A
 * title proves nothing, so the approval holds only once GitHub shows the same change at both commits (`sameChange`): the
 * reader of the list asks and writes that commit into the row as `sameSince`.
 */
export function approvedBeforeMerges(row: Record<string, unknown>): string | null {
  const review = String(row.state).toUpperCase() === 'OPEN' ? listVerdict(row) : null;
  return review?.verdict === 'APPROVE' && review.head && onlyMainMergesAfter(row, review.head) ? review.head : null;
}

/**
 * Whether a PR changes the same at two of its commits, from GitHub's diff of each against the base: every file and every
 * line, added, removed or beside them. A line ends at a line feed alone, as for Git: `^` and `$` stop at other characters
 * too, and what stands after one would not be compared. Where a line stands may differ; of a file with no text, its content may not.
 */
export function sameChange(a: string, b: string): boolean {
  const own = (diff: string) =>
    diff
      .split(/(?<=^|\n)(?=diff --git )/)
      .map((f) => (/(?:^|\n)(?:Binary files |GIT binary patch)/.test(f) ? f : f.replace(/(?<=^|\n)index [^\n]*/, '')))
      .join('')
      .replace(/(?<=^|\n)@@ [^\n]*/g, '@@');
  return a !== '' && own(a) === own(b);
}

/**
 * F-241-T03: where an open PR of the same list stands with its review: approved on its current head, `outdated` when the
 * head moved after the newest verdict, `needed` when GitHub or the class NERV stored for it asks for one. Undefined when
 * it was sent back (`prSentBack`), needs none, or nothing says. That a review is running nobody writes down, so it is
 * never said.
 */
export function prReviewed(
  row: Record<string, unknown>,
  kind?: ReviewClass,
): 'needed' | 'approved' | 'outdated' | undefined {
  if (String(row.state).toUpperCase() !== 'OPEN' || prSentBack(row)) return undefined;
  const review = listVerdict(row);
  // Without all the comments an approval may be missing.
  if (review === undefined) return undefined;
  if (review?.head)
    return review.head === row.headRefOid ||
      (review.head === row.sameSince && approvedBeforeMerges(row) === review.head)
      ? 'approved'
      : 'outdated';
  if (row.reviewDecision === 'APPROVED') return 'approved';
  return row.reviewDecision === 'REVIEW_REQUIRED' || (kind && kind !== 'none') ? 'needed' : undefined;
}

/**
 * F-241-T08: the first finding of a verdict comment (tools/post-review.mjs) as one plain sentence, for a page: the first
 * item of its list, else the first sentence after the verdict in words ("Changes needed, two blockers."); null when
 * there is none. No Markdown, HTML, line break or hidden character. Only the comment's start is read, up to a space so
 * that no piece of a secret is left; its secrets are hidden before anything else is cut.
 */
export function firstFinding(body: string): string | null {
  // Cut first: hiding secrets alone takes seconds on 60,000 characters made for it.
  let start = body;
  if (body.length > READ) {
    start = body.slice(0, body.slice(0, READ).search(/\s\S*$/) + 1);
    // A quoted secret may have spaces: with a quote still open, up to that quote.
    if (start.split('"').length % 2 === 0) start = start.slice(0, start.lastIndexOf('"'));
  }
  // No "<" is left from here on, so nothing taken out below can leave a piece of HTML behind.
  const text = redactOutput(start)
    .replace(/\p{Cf}/gu, '')
    .replace(/</g, '‹')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n(?: ?\n)+/g, '\n\n')
    .replace(/‹!--[\s\S]*?-->/g, '')
    .replace(/^\s*(?:Review verdict:.*|head\s+[0-9a-f]{40}|Reviewer:.*|Findings:?)\s*$/gm, '')
    .replace(/^\s*(```|~~~)[\s\S]*?^\s*\1.*$/gm, '');
  const item = /^\s*(?:\d+[.)]|[-*+])\s+(\S[^\n]*(?:\n(?!\s*(?:\d+[.)]|[-*+])\s|\s*\n)[^\n]+)*)/m.exec(text)?.[1];
  const plain = redactOutput(
    (item ?? text)
      .split(/(`[^`]*`)/)
      .map((part, i) =>
        i % 2
          ? part.slice(1, -1)
          : part
              .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
              .replace(/‹\/?[a-z][\w-]*(?:\s[^‹>]*)?>/gi, '')
              .replace(/\*+|~~|^\s*[#>]+\s*/gm, ''),
      )
      .join('')
      .replace(/(‹[^‹>]*)>/g, '$1›')
      .replace(/[\p{Cc}\s]+/gu, ' ')
      .trim(),
  );
  const sentences = plain
    .replace(/^changes (?:needed|requested)\s*[:;]\s*/i, '')
    .split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|cf|vs)\.)\s+(?=[^\p{Ll}\s])/u);
  const said = item
    ? sentences[0]!
    : (sentences.find((s) => !/^(?:changes (?:needed|requested)\b|none\.?$)/i.test(s)) ?? '');
  if (said.length <= REASON) return said || null;
  return `${said.slice(0, REASON - 1).replace(/\s+\S*$|[\uD800-\uDBFF]$/, '')}…`;
}

/**
 * The open PRs the lander may take, the ones named as failing, and the green ones with no approval; drafts, forks and PRs
 * still checking stay quiet. A comment can only hold a PR back: `said` is what src/review-gate.ts said of each green PR, and
 * one it did not speak of does not land.
 */
export function partitionPrs(
  repo: string,
  list: unknown,
  viewer: string | null = null,
  said: ReadonlyMap<number, MayLand> = new Map(),
  /** F-192-T06: the derived closings; one behind its base lands too, the tool updates it. */
  closings: ReadonlySet<number> = new Set(),
): {
  green: { pr: number; head: string; base: string }[];
  failing: { pr: number; why: string }[];
  unread: { pr: number; why: string }[];
} {
  const green: { pr: number; head: string; base: string }[] = [];
  const failing: { pr: number; why: string }[] = [];
  const unread: { pr: number; why: string }[] = [];
  for (const raw of Array.isArray(list) ? (list as Record<string, unknown>[]) : []) {
    const number = raw?.number;
    if (typeof number !== 'number') continue;
    let state;
    try {
      state = parsePrState(repo, number, raw);
    } catch {
      continue;
    }
    if (state.state !== 'open') continue;
    const review = said.get(number);
    const back =
      latestVerdict(raw.comments, viewer)?.verdict === 'CHANGES' || raw.reviewDecision === 'CHANGES_REQUESTED';
    if (state.status === 'failed') failing.push({ pr: number, why: `check failed: ${state.failed.join(', ')}` });
    else if (state.status === 'conflict') failing.push({ pr: number, why: 'conflicts with its base' });
    const closing = closings.has(number);
    if (!ready(state, closing)) continue;
    if (back || review?.verdict === 'CHANGES') failing.push({ pr: number, why: review?.why ?? 'changes requested' });
    else if (review && review.head === state.head && review.verdict === 'APPROVE')
      green.push({ pr: number, head: state.head, base: state.base });
    else unread.push({ pr: number, why: review ? (review.why ?? 'it has a new commit') : 'its review was not read' });
  }
  return { green, failing, unread };
}

/** Whether only its review can hold a PR back. */
const ready = (pr: PrState, closing: boolean) =>
  pr.status === 'green' || (closing && pr.checks === 'passed' && pr.status === 'behind');

/** The PRs of a list that only their review can hold back. */
function greenPrs(
  repo: string,
  list: unknown,
  closings: ReadonlySet<number> = new Set(),
): { pr: number; head: string; base: string }[] {
  return (Array.isArray(list) ? (list as { number: number }[]) : []).flatMap((raw) => {
    try {
      const pr = parsePrState(repo, raw.number, raw);
      return pr.state === 'open' && ready(pr, closings.has(raw.number))
        ? [{ pr: raw.number, head: pr.head, base: pr.base }]
        : [];
    } catch {
      return [];
    }
  });
}

/**
 * B-441-T13: the PRs whose failed checks may be a known flake: at least one is a check the records list a flaky test
 * for, and each other one only reports other jobs' results (review of #2242). The failing test decides (src/flaky-rerun.ts).
 */
function maybeFlaky(
  repo: string,
  list: unknown,
  failing: readonly { pr: number }[],
  flakes: readonly { record: string; check: string }[],
  aggregates: readonly string[],
): { pr: number; head: string; record: string }[] {
  const flaky: { pr: number; head: string; record: string }[] = [];
  for (const raw of Array.isArray(list) ? (list as { number: number }[]) : []) {
    if (!failing.some((f) => f.pr === raw?.number)) continue;
    const { status, failed, head } = parsePrState(repo, raw.number, raw);
    const checks = failed.filter((name) => !aggregates.includes(name));
    const known = checks.map((name) => flakes.find((f) => f.check === name));
    if (status === 'failed' && known.length && known.every(Boolean))
      flaky.push({ pr: raw.number, head, record: known[0]!.record });
  }
  return flaky;
}

/**
 * Review of #2023: the merge-when-green lander holding voidbrain/`repo`'s lock (tools/merge-when-green.mjs, F-141-T01:
 * `<cache>/merge-when-green/voidbrain@<repo>.lock`, and the older `voidbrain-<repo>.lock`), read as the tool reads it: a
 * PID that ended or runs no merge-when-green is stale, and one whose command ps cannot read holds it; null when none
 * holds it. The folder follows the tool's rule: $XDG_CACHE_HOME when set, else ~/.cache. The service passes
 * XDG_CACHE_HOME to its children (src/process-client.ts), so a lander run with the service's environment is found; one
 * run with another XDG_CACHE_HOME than the service's is not (its own lock still refuses a second tool run).
 */
export function outsideLander(
  repo: string,
  cache = process.env.XDG_CACHE_HOME || join(homedir(), '.cache'),
): { pid: number; prs: number[] } | null {
  for (const sep of ['-', '@']) {
    let held: { pid?: unknown; prs?: unknown };
    try {
      held = JSON.parse(
        readFileSync(join(cache, 'merge-when-green', `voidbrain${sep}${repo.toLowerCase()}.lock`), 'utf8'),
      );
    } catch {
      continue;
    }
    const pid = held.pid;
    if (typeof pid !== 'number' || !Number.isInteger(pid)) continue;
    try {
      process.kill(pid, 0);
    } catch {
      continue;
    }
    let command: string | null;
    try {
      command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      command = null; // ps failed: the lock is held, as the tool reads it (F-141-T03)
    }
    if (command !== null && !/merge-when-green/.test(command)) continue;
    const prs = Array.isArray(held.prs) ? held.prs.filter((n): n is number => typeof n === 'number') : [];
    return { pid, prs };
  }
  return null;
}

/** What the landing needs of NERV's lander: its rows (the lock) and a request. */
export interface LanderLike {
  rows(): {
    repo: string;
    pr: number;
    state: string;
    head?: string;
    exit_code?: number | null;
    reason?: string | null;
  }[];
  request(target: { repo: string; pr: number; head: string }, mode: 'one', by: 'queue' | 'auto' | 'closing'): unknown;
  /** B-538-T02: the repository's open PRs, so one merged or closed outside NERV is no longer said to wait. */
  openPrs?(repo: string, open: readonly number[]): void;
  /** F-191-T23: tells the owner, once per head, that automatic landing does not ask for this PR again. */
  gaveUp?(target: { repo: string; pr: number; head: string }, tries: number | null, code: number | null): void;
}

/**
 * B-538: why a green PR is not asked for again: its last landing, on this same head, sent it back while its own checks
 * were green (its train failed or conflicts, or it needs a full run no train could give). Asking again would only
 * repeat that run every few minutes. Null when it may be asked for (a leftover train branch, exit 9, says nothing about
 * the head); the owner can always ask.
 */
function sentBack(rows: ReturnType<LanderLike['rows']>, repo: string, pr: { pr: number; head: string }): string | null {
  const last = rows.filter((r) => r.repo === repo && r.pr === pr.pr).at(-1);
  if (last?.head !== pr.head || !sentBackOnHead(last.exit_code, last.reason)) return null;
  return `did not land: ${exitWords(last.exit_code ?? null)}; NERV does not try it again until its head changes`;
}

/** F-191-T11: automatic landing tries a head this many times; the owner can always press Land. */
const AUTO_TRIES = 3;

/**
 * Why automatic landing does not ask for this head again: AUTO_TRIES runs did not land it. F-191-T22: a run over its time
 * limit and one that could not start count; a wait for another lander (exit 10) and a PR kept out before a run (no code)
 * do not.
 */
function triedOut(
  rows: ReturnType<LanderLike['rows']>,
  repo: string,
  pr: { pr: number; head: string },
): { tries: number; code: number | null } | null {
  const failed = rows.filter(
    (r) => r.repo === repo && r.pr === pr.pr && r.head === pr.head && !!r.exit_code && r.exit_code !== 10,
  );
  return failed.length < AUTO_TRIES ? null : { tries: failed.length, code: failed.at(-1)!.exit_code ?? null };
}

/**
 * Starts the repository's lander for its green PRs, each requested as 'one' by the queue. Review of #2023 (security): a
 * train of one joins every other green, non-draft PR of its base, with no verdict or fork check
 * (tools/merge-when-green.mjs, F-141-T02), so NERV never requests a train: mode 'one' runs the tool with --no-join, which
 * lands only the PRs named and joins nothing. B-562: the lander runs the queue's waiting PRs of a repository as one run
 * (src/lander.ts), with one --expect head for each. A repository whose lander still has waiting or running
 * rows gets nothing: the PRs it holds are its own, and a second request would be a second lander.
 */
export async function landGreenPrs(
  repo: string,
  deps: {
    lander: LanderLike;
    list(repo: string): Promise<unknown>;
    /** Review of #2023: a lander outside NERV holding the repository's lock (absent: none is checked). */
    outside?(repo: string): { pid: number; prs: number[] } | null;
    /** Review of #2023: the gh user NERV runs as, whose verdicts are read (absent or null: by association only). */
    viewer?(): Promise<string | null>;
    /** F-241-T06: whether a PR has the approval it needs (src/review-gate.ts); absent or failing: it does not land. */
    mayLand?(repo: string, pr: number): Promise<MayLand>;
    /** B-441-T13: the known flakes by check, the checks that only report others, and the one re-run: the record of the
     * flake it re-ran (or true), null or false when it did not. */
    flakes?: readonly { record: string; check: string }[];
    aggregates?: readonly string[];
    rerun?(target: { repo: string; pr: number; head: string }): Promise<string | boolean | null>;
    /** F-191-T11: automatic landing asks only for the PRs whose push, at this head and base, the owner approved. */
    only?(target: { pr: number; head: string; base: string }): boolean;
    /** F-192-T06: of those, the derived closings. */
    closings?: ReadonlySet<number>;
    /** F-191-T11: whether NERV may land by itself (config autoLand); absent: it may. */
    automatic?(): boolean;
  },
): Promise<LandGreenResult> {
  if (deps.automatic?.() === false) return { started: [], running: false, off: true, failing: [] };
  const held = deps.lander.rows().some((r) => r.repo === repo && (r.state === 'waiting' || r.state === 'running'));
  const list = await deps.list(repo);
  if (Array.isArray(list))
    deps.lander.openPrs?.(
      repo,
      (list as { number: number }[]).map((p) => p?.number),
    );
  const said = new Map<number, MayLand>();
  for (const { pr: number, ...at } of greenPrs(repo, list, deps.closings)) {
    if (deps.only && !deps.only({ pr: number, ...at })) continue;
    const no = { verdict: 'NONE', head: null, why: 'its review could not be read' } as const;
    said.set(number, (await deps.mayLand?.(repo, number).catch(() => no)) ?? no);
  }
  const {
    green,
    failing: allFailing,
    unread,
  } = partitionPrs(repo, list, (await deps.viewer?.()) ?? null, said, deps.closings);
  const noted = unread.length ? { unread } : {};
  // B-441-T13 (owner 2026-12-19): a known flake is re-run once, by NERV, with no card; one it does not re-run stays failing.
  const reran: { pr: number; record: string }[] = [];
  for (const f of maybeFlaky(repo, list, allFailing, deps.flakes ?? [], deps.aggregates ?? [])) {
    try {
      const did = await deps.rerun?.({ repo, pr: f.pr, head: f.head });
      if (did) reran.push({ pr: f.pr, record: did === true ? f.record : did });
    } catch {
      // gh failed: the PR stays failing; what was not decided yet is read again on the next pass
    }
  }
  const failing = allFailing.filter((f) => !reran.some((r) => r.pr === f.pr));
  if (held) return { started: [], running: true, failing, ...noted, ...(reran.length ? { reran } : {}) };
  const outside = deps.outside?.(repo);
  if (outside) return { started: [], running: true, outside, failing, ...noted, ...(reran.length ? { reran } : {}) };
  const started: number[] = [];
  for (const g of green) {
    if (deps.only && !deps.only(g)) continue;
    const rows = deps.lander.rows();
    const back = sentBack(rows, repo, g);
    const out = deps.only && !back ? triedOut(rows, repo, g) : null;
    if (back || out) {
      if (deps.only) {
        const last = rows.filter((r) => r.repo === repo && r.pr === g.pr).at(-1);
        deps.lander.gaveUp?.(
          { repo, pr: g.pr, head: g.head },
          out?.tries ?? null,
          out?.code ?? last?.exit_code ?? null,
        );
      }
      failing.push({ pr: g.pr, why: back ?? `did not land in ${out!.tries} tries: ${exitWords(out!.code)}` });
      continue;
    }
    const by = deps.closings?.has(g.pr) ? 'closing' : deps.only ? 'auto' : 'queue';
    try {
      deps.lander.request({ repo, pr: g.pr, head: g.head }, 'one', by);
      started.push(g.pr);
    } catch {
      // already waiting to land, or the repository left the allowlist: the next pass reads it again
    }
  }
  return { started, running: false, failing, ...noted, ...(reran.length ? { reran } : {}) };
}

/** B-540: why the reads failed, in fixed words: gh's own text can hold the command and paths, so it is never passed on. */
export function landFailure(error: unknown): string {
  const e = error as { killed?: unknown; stderr?: unknown } | null;
  const said = typeof e?.stderr === 'string' ? e.stderr : '';
  if (e?.killed === true || /timed out|timeout/i.test(said)) return 'gh timed out';
  if (/HTTP 401|Bad credentials|gh auth login/i.test(said)) return 'gh is not signed in';
  if (/error connecting|no such host|could not resolve|network is unreachable|connection refused/i.test(said))
    return 'no network';
  return 'other error';
}

const run = promisify(execFile);
const ghOptions = () => ({ encoding: 'utf8' as const, env: gitCommandEnv(), timeout: 30_000 });

let viewerLogin: string | undefined;
/** Review of #2023: the gh user NERV runs as (`gh api user`), cached once read; null when gh cannot say. */
export async function ghViewer(): Promise<string | null> {
  if (viewerLogin) return viewerLogin;
  try {
    const login = (await run('gh', ['api', 'user', '-q', '.login'], ghOptions())).stdout.trim();
    if (login) viewerLogin = login;
    return login || null;
  } catch {
    return null;
  }
}

/** gh's PR list returns a PR's first 100 comments only (`comments(first: 100)`). */
const LIST_COMMENTS = 100;
const LAST_COMMENTS = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewDecision
    comments(last: ${LIST_COMMENTS}) { nodes { author { login } authorAssociation body createdAt } } } } }`;

/**
 * The open PRs of voidbrain/`repo` with what a lander and the failing list need, off the service's event loop. Review
 * of #2023: a PR with 100 or more comments has its last 100 read again, so its latest verdict is among them.
 */
export async function readOpenPrList(repo: string): Promise<unknown> {
  const { stdout } = await run(
    'gh',
    [
      'pr',
      'list',
      '--repo',
      `voidbrain/${repo}`,
      '--state',
      'open',
      '--limit',
      '200',
      '--json',
      `number,comments,${PR_VIEW_FIELDS}`,
    ],
    ghOptions(),
  );
  const list = JSON.parse(stdout) as unknown;
  for (const raw of Array.isArray(list) ? (list as Record<string, unknown>[]) : []) {
    if (!Array.isArray(raw?.comments) || raw.comments.length < LIST_COMMENTS || typeof raw.number !== 'number')
      continue;
    const last = await run(
      'gh',
      [
        'api',
        'graphql',
        '-f',
        `query=${LAST_COMMENTS}`,
        '-F',
        'owner=voidbrain',
        '-F',
        `name=${repo}`,
        '-F',
        `number=${raw.number}`,
      ],
      ghOptions(),
    );
    const nodes = (
      JSON.parse(last.stdout) as { data?: { repository?: { pullRequest?: { comments?: { nodes?: unknown } } } } }
    ).data?.repository?.pullRequest?.comments?.nodes;
    if (!Array.isArray(nodes)) throw new Error(`gh returned no comments for ${repo}#${raw.number}`);
    raw.comments = nodes;
  }
  return list;
}

const list = (n: number[]) => n.map((x) => `#${x}`).join(', ');

/** The one line for the inbox and the queue log. */
export function landGreenText(queue: number, repo: string, open: number, limit: number, r: LandGreenResult): string {
  const head = `${queueName(queue)} waits on ${repo}'s ${open} open PRs (limit ${limit}): `;
  const did = r.off
    ? 'automatic landing is off (config autoLand), so NERV starts no lander; your own Land still works.'
    : r.started.length
      ? `NERV started a lander for ${list(r.started)} (green, approved on their head).`
      : r.outside
        ? `another lander (PID ${r.outside.pid}${r.outside.prs.length ? `, landing ${list(r.outside.prs)}` : ''}) holds ${repo}'s landing lock; NERV starts none.`
        : r.running
          ? 'a lander already holds the repository; NERV starts no second one.'
          : 'no PR is ready to land, so no lander started.';
  const fail = r.failing.length ? ` Failing: ${r.failing.map((f) => `#${f.pr} (${f.why})`).join(', ')}.` : '';
  const again = r.reran?.length
    ? ` NERV re-ran ${r.reran.map((x) => `${list([x.pr])} once (known flake ${x.record})`).join(', ')}.`
    : '';
  const wait = r.unread?.length ? ` Not reviewed: ${r.unread.map((f) => `#${f.pr} (${f.why})`).join(', ')}.` : '';
  return head + did + again + fail + wait;
}
