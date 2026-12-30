/**
 * F-238-T02: a batch card's landing: its steps' PRs counted by what each waits on (src/step-landing.ts reads them), apart
 * from its steps. Plain TypeScript with no Node import, so the River uses it in the browser.
 */
import type { PrLanding } from './step-landing.ts';
import { landsAt, type ForecastItem } from './forecast.ts';
/**
 * A batch's PRs counted by what each waits on, for its card's landing line (owner 2026-12-17: "put some
 * loaders or the hand emoji to show waiting"). Only the PRs read count (review of #1885: the status comes from what was
 * read): `finished` when every PR read merged.
 */
export interface BatchLanding {
  finished: boolean;
  merged: number;
  /** Checks passed, waiting for a review or the lander (green, or from a fork). */
  review: number;
  /** F-241-T03: of those with their checks passed, approved on its head, or reviewed before its head moved. */
  approved: number;
  outdated: number;
  /** Checks still running: the PRs, and their checks passed of all, summed. */
  checks: { count: number; passed: number; total: number };
  /** A draft (owner rule), or one whose review asks for changes. */
  sentBack: number;
  failed: number;
  conflict: number;
  behind: number;
  closed: number;
  /** The newest open or landed train that carries one of its PRs. */
  train: { repo: string; number: number } | null;
}

/**
 * A batch's steps with their PRs ("repo:ID"), against the PRs read (null: not read); null when none of its PRs was read
 * (no PR, the landings not read, or every PR outside its repository's recent list): it then says nothing.
 */
export function batchLanding(
  steps: readonly { step: string; state: string; pr?: number | null }[],
  prs: readonly PrLanding[] | null,
): BatchLanding | null {
  const byKey = new Map((prs ?? []).map((p) => [`${p.repo}#${p.number}`, p]));
  const l: BatchLanding = {
    finished: true,
    merged: 0,
    review: 0,
    approved: 0,
    outdated: 0,
    checks: { count: 0, passed: 0, total: 0 },
    sentBack: 0,
    failed: 0,
    conflict: 0,
    behind: 0,
    closed: 0,
    train: null,
  };
  let read = 0;
  for (const s of steps) {
    if (s.state !== 'done' || typeof s.pr !== 'number' || !s.step.includes(':')) continue;
    const p = byKey.get(`${s.step.slice(0, s.step.indexOf(':'))}#${s.pr}`);
    if (!p) continue;
    read++;
    if (p.train && (!l.train || p.train > l.train.number)) l.train = { repo: p.repo, number: p.train };
    const status = p.status;
    if (status === 'merged') l.merged++;
    else if (p.sentBack && status !== 'closed') l.sentBack++;
    else if (status === 'green' && (p.reviewed === 'approved' || p.reviewed === 'outdated')) l[p.reviewed]++;
    else if (status === 'green' || status === 'fork') l.review++;
    else if (status === 'pending') {
      l.checks.count++;
      l.checks.passed += p.checks.passed;
      l.checks.total += p.checks.total;
    } else if (status === 'draft') l.sentBack++;
    else l[status]++;
    if (status !== 'merged') l.finished = false;
  }
  return read ? l : null;
}

/**
 * The words of a landing line: each with {n}, the checks' with {passed} and {total} too; "one|many" when the word
 * changes with the count ("{n} PR checks …|{n} PRs checks …").
 */
export interface LandingWords {
  review: string;
  approved: string;
  outdated: string;
  checks: string;
  sentBack: string;
  failed: string;
  conflict: string;
  behind: string;
  closed: string;
  merged: string;
}

/** A batch's landing line, part by part, what waits first ("1 PR checks 9/14 ⏳", "1 sent back ✋"); none with no count. */
export function landingParts(l: BatchLanding, words: LandingWords): string[] {
  const counts: [keyof LandingWords, number][] = [
    ['review', l.review],
    ['outdated', l.outdated],
    ['checks', l.checks.count],
    ['sentBack', l.sentBack],
    ['failed', l.failed],
    ['conflict', l.conflict],
    ['behind', l.behind],
    ['closed', l.closed],
    ['approved', l.approved],
    ['merged', l.merged],
  ];
  return counts
    .filter(([, n]) => n > 0)
    .map(([k, n]) =>
      (words[k].split('|')[n === 1 ? 0 : 1] ?? words[k])
        .replace('{n}', String(n))
        .replace('{passed}', String(l.checks.passed))
        .replace('{total}', String(l.checks.total)),
    );
}

/** A PR's own state in words; `rvPrChecks` with {passed} and {total}. */
export interface PrStateWords {
  rvPrChecks: string;
  rvCheckWaiting: string;
  rvCheckPassed: string;
  rvPrSentBack: string;
  rvPrChecksFailed: string;
  rvPrConflict: string;
  rvPrBehind: string;
  rvPrClosed: string;
  rvPrMerged: string;
  rvPrFork: string;
}

/** One PR's state in words ("checks 9/14", "sent back"); a PR with no check yet says its checks wait. */
export function prStateText(p: PrLanding, words: PrStateWords): string {
  switch (p.status) {
    case 'pending':
      return p.checks.total
        ? words.rvPrChecks.replace('{passed}', String(p.checks.passed)).replace('{total}', String(p.checks.total))
        : words.rvCheckWaiting;
    case 'green':
      return words.rvCheckPassed;
    case 'draft':
      return words.rvPrSentBack;
    case 'failed':
      return words.rvPrChecksFailed;
    case 'conflict':
      return words.rvPrConflict;
    case 'behind':
      return words.rvPrBehind;
    case 'closed':
      return words.rvPrClosed;
    case 'merged':
      return words.rvPrMerged;
    case 'fork':
      return words.rvPrFork;
  }
}

/** F-238-T03: a tick's words on its step's PR ("PR #18: checks 9/14"); only the PR when it was not read. */
export function stepPrLine(pr: number, landing: PrLanding | undefined, words: PrStateWords): string {
  return `PR #${pr}` + (landing ? `: ${prStateText(landing, words)}` : '');
}

/** F-258-T10: when a step on a River card lands: its batch's own time and its project's wait, else as the forecast says. */
export const riverCardLands = (
  time: { end: number } | undefined,
  item: ForecastItem | undefined,
  landingHours: number,
): number | undefined => (time ? time.end + landingHours * 3_600_000 : item && landsAt(item));
