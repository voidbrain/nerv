/**
 * F-238-T02: a batch card's landing: its steps' PRs counted by what each waits on (src/step-landing.ts reads them), apart
 * from its steps. Plain TypeScript with no Node import, so the River uses it in the browser.
 */
import type { PrLanding } from './step-landing.ts';
/**
 * A batch's PRs counted by what each waits on, for its card's landing line (owner 2026-12-17: "put some
 * loaders or the hand emoji to show waiting"). `finished` when every PR merged or none was opened.
 */
export interface BatchLanding {
  finished: boolean;
  merged: number;
  /** Checks passed, waiting for a review or the lander (green, or from a fork). */
  review: number;
  /** Checks still running: the PRs, and their checks passed of all, summed. */
  checks: { count: number; passed: number; total: number };
  /** A draft: a review sent it back (owner rule). */
  sentBack: number;
  failed: number;
  conflict: number;
  behind: number;
  closed: number;
  /** Not among its repository's recent PRs, or the landings are not read (yet). */
  unknown: number;
  /** The newest open or landed train that carries one of its PRs. */
  train: { repo: string; number: number } | null;
}

/** A batch's steps with their PRs ("repo:ID"), against the PRs read (null: not read). */
export function batchLanding(
  steps: readonly { step: string; state: string; pr?: number | null }[],
  prs: readonly PrLanding[] | null,
): BatchLanding {
  const byKey = new Map((prs ?? []).map((p) => [`${p.repo}#${p.number}`, p]));
  const l: BatchLanding = {
    finished: true,
    merged: 0,
    review: 0,
    checks: { count: 0, passed: 0, total: 0 },
    sentBack: 0,
    failed: 0,
    conflict: 0,
    behind: 0,
    closed: 0,
    unknown: 0,
    train: null,
  };
  for (const s of steps) {
    if (s.state !== 'done' || typeof s.pr !== 'number' || !s.step.includes(':')) continue;
    const p = byKey.get(`${s.step.slice(0, s.step.indexOf(':'))}#${s.pr}`);
    if (p?.train && (!l.train || p.train > l.train.number)) l.train = { repo: p.repo, number: p.train };
    const status = p?.status ?? 'unknown';
    if (status === 'merged') l.merged++;
    else if (status === 'green' || status === 'fork') l.review++;
    else if (status === 'pending') {
      l.checks.count++;
      l.checks.passed += p!.checks.passed;
      l.checks.total += p!.checks.total;
    } else if (status === 'draft') l.sentBack++;
    else l[status]++;
    if (status !== 'merged') l.finished = false;
  }
  return l;
}

/** The words of a landing line: each with {n}, the checks' with {passed} and {total} too. */
export interface LandingWords {
  review: string;
  checks: string;
  sentBack: string;
  failed: string;
  conflict: string;
  behind: string;
  closed: string;
  unknown: string;
  merged: string;
}

/** A batch's landing line, part by part, what waits first ("1 checks 9/14 ⏳", "1 sent back ✋"); none with no count. */
export function landingParts(l: BatchLanding, words: LandingWords): string[] {
  const counts: [keyof LandingWords, number][] = [
    ['review', l.review],
    ['checks', l.checks.count],
    ['sentBack', l.sentBack],
    ['failed', l.failed],
    ['conflict', l.conflict],
    ['behind', l.behind],
    ['closed', l.closed],
    ['unknown', l.unknown],
    ['merged', l.merged],
  ];
  return counts
    .filter(([, n]) => n > 0)
    .map(([k, n]) =>
      words[k]
        .replace('{n}', String(n))
        .replace('{passed}', String(l.checks.passed))
        .replace('{total}', String(l.checks.total)),
    );
}
