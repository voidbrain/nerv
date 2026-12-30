/**
 * F-238-T01: where each done queue step's work stands on GitHub, for the River's batch cards and ticks (owner
 * 2026-12-17: "the finished are finished but waiting to merge? what is their situation? how many checks done/to do?").
 * Read from the Landing zone's own gh lists (src/landing-zone.ts, kept 5 minutes): no read of its own. Plain TypeScript.
 */
import { failedChecks, outcome, parsePrState, type PrStatus } from './pr-state.ts';
import { prReviewed, prSentBack } from './queue-land.ts';
import type { ReviewClass } from './review-class.ts';

/** One PR of a repository's recent list, as a step's landing reads it. */
export interface PrLanding {
  repo: string;
  number: number;
  status: PrStatus;
  /** Checks finished with a pass, of all the PR's checks (a skipped check counts as passed, as GitHub shows it). */
  checks: { passed: number; total: number };
  /** The names of the failed checks. */
  failed: string[];
  /** F-238-T04: the failed checks whose run GitHub links; absent with none. */
  runs?: { name: string; url: string }[];
  mergedAt: string | null;
  /** The open or landed train that carries it (the train PR's number), or null. */
  train: number | null;
  /** F-238-T04: the review GitHub asks for or got; absent when gh names none. */
  review?: 'required' | 'changes' | 'approved';
  /** F-241-T08: a review sent it back on its current head, with its first finding (null: not known); absent otherwise. */
  sentBack?: { reason: string | null };
  /** F-241-T03: where it stands with its review; absent when it was sent back, needs none, or nothing says. */
  reviewed?: 'needed' | 'approved' | 'outdated';
}

const REVIEW: Record<string, PrLanding['review']> = {
  REVIEW_REQUIRED: 'required',
  CHANGES_REQUESTED: 'changes',
  APPROVED: 'approved',
};

/** A done queue step and its PR; `status` is 'unknown' when the PR is not among its repository's recent PRs. */
export interface StepLanding {
  step: string;
  pr: number;
  landing: PrLanding | { repo: string; number: number; status: 'unknown' };
}

/** A merge train's branch, train/<numbers>, naming the PRs it carries. */
export const TRAIN = /^train\/(\d+(?:-\d+)*)$/;

/** A repository's gh PR list (number, mergedAt and the PR view fields) to each PR's landing; a row not a PR is left out. */
export function prLandings(
  repo: string,
  list: unknown,
  classOf: (repo: string, pr: number) => ReviewClass | undefined = () => undefined,
  recorded: (repo: string, pr: number) => boolean = () => true,
): PrLanding[] {
  const rows = (Array.isArray(list) ? list : []).filter(
    (r): r is Record<string, unknown> => !!r && typeof r === 'object' && typeof r.number === 'number',
  );
  // Review of #1877: a closed train carries nothing; of the open or landed ones, the newest (highest number) wins.
  const trainOf = new Map<number, number>();
  for (const r of rows) {
    const m = TRAIN.exec(String(r.headRefName ?? ''));
    if (!m || String(r.state ?? '').toUpperCase() === 'CLOSED') continue;
    for (const n of m[1]!.split('-').map(Number))
      if ((trainOf.get(n) ?? 0) < (r.number as number)) trainOf.set(n, r.number as number);
  }
  return rows.flatMap((r) => {
    let pr;
    try {
      pr = parsePrState(repo, r.number as number, r);
    } catch {
      return [];
    }
    const rollup = (Array.isArray(r.statusCheckRollup) ? r.statusCheckRollup : []) as Record<string, unknown>[];
    const runs = failedChecks(pr, r).filter((c) => c.url);
    const back = prSentBack(r);
    const said = prReviewed(r, classOf(repo, pr.pr));
    // B-472: every agent posts as the same GitHub user, so an approval in a comment that NERV did not record is none.
    const reviewed = said === 'approved' && !recorded(repo, pr.pr) ? 'needed' : said;
    const passed = rollup.filter((c) => !!c && typeof c === 'object' && outcome(c) === 'passed').length;
    return [
      {
        repo,
        number: pr.pr,
        status: pr.status,
        checks: { passed, total: rollup.length },
        failed: pr.failed,
        ...(runs.length ? { runs } : {}),
        mergedAt: typeof r.mergedAt === 'string' && r.mergedAt ? r.mergedAt : null,
        train: trainOf.get(pr.pr) ?? null,
        ...(REVIEW[String(r.reviewDecision)] ? { review: REVIEW[String(r.reviewDecision)]! } : {}),
        ...(back ? { sentBack: back } : {}),
        ...(reviewed ? { reviewed } : {}),
      },
    ];
  });
}

/** Each done step with a PR ("repo:ID"), matched to its repository's recent PRs. */
export function stepLandings(
  steps: readonly { step: string; state: string; pr?: number | null }[],
  prs: readonly PrLanding[],
): StepLanding[] {
  const byKey = new Map(prs.map((p) => [`${p.repo}#${p.number}`, p]));
  const seen = new Set<string>();
  return steps.flatMap((s) => {
    // Review of #1885: a step done again in a later batch keeps each PR, so each batch finds the one its row names.
    const key = `${s.step}#${s.pr}`;
    if (s.state !== 'done' || typeof s.pr !== 'number' || !s.step.includes(':') || seen.has(key)) return [];
    seen.add(key);
    const repo = s.step.slice(0, s.step.indexOf(':'));
    const landing = byKey.get(`${repo}#${s.pr}`) ?? { repo, number: s.pr, status: 'unknown' as const };
    return [{ step: s.step, pr: s.pr, landing }];
  });
}
