/**
 * F-241-T01: the review class of a PR, from its changed files. Plain TypeScript.
 * none = records, docs or notes only; quick = mechanical changes; design = behaviour code; security = a
 * risk-sensitive area (strongest model, required to land). The globs are .harness.json `verification`: its `risk` list
 * (the one tools/verification.mjs reads), `review.security` (the areas the review adds), `review.mechanical`,
 * `review.behaviour`, and `documentation`.
 */
export type ReviewClass = 'none' | 'quick' | 'design' | 'security';

export interface ReviewGlobs {
  risk: readonly string[];
  review: { security: readonly string[]; mechanical: readonly string[]; behaviour: readonly string[] };
  documentation: readonly string[];
}

const RANK: Record<ReviewClass, number> = { none: 0, quick: 1, design: 2, security: 3 };

/** The same glob syntax as tools/verification.mjs `matches`: `*` stays in a folder, `**` crosses folders. */
export function globMatches(file: string, glob: string): boolean {
  const expression = glob
    .split('**')
    .map((part) =>
      part
        .split('*')
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*'),
    )
    .join('.*');
  return new RegExp(`^${expression}$`).test(file);
}

/** The class of one file: the mechanical globs first (a lockfile bump is not a risk), then risk, behaviour, docs. */
export function fileReviewClass(file: string, g: ReviewGlobs): ReviewClass {
  const any = (globs: readonly string[]) => globs.some((glob) => globMatches(file, glob));
  if (any(g.review.mechanical)) return 'quick';
  if (file === '.harness.json' || file.startsWith('.github/workflows/') || any(g.risk) || any(g.review.security))
    return 'security';
  if (any(g.review.behaviour)) return 'design';
  if (any(g.documentation)) return 'none';
  return 'design'; // an unmapped file is reviewed as behaviour, never waved through
}

/** The strictest class of the changed files; no files at all is `none`. */
export function reviewClass(files: readonly string[], g: ReviewGlobs): ReviewClass {
  let best: ReviewClass = 'none';
  for (const file of files) {
    const c = fileReviewClass(file, g);
    if (RANK[c] > RANK[best]) best = c;
  }
  return best;
}

/** The globs from the parsed `.harness.json` `verification` block; null when it keeps none. */
export function reviewGlobs(verification: unknown): ReviewGlobs | null {
  const v = verification as Partial<ReviewGlobs> | null;
  const list = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === 'string');
  const r = v?.review;
  if (
    !v ||
    !list(v.risk) ||
    !list(v.documentation) ||
    !r ||
    !list(r.security) ||
    !list(r.mechanical) ||
    !list(r.behaviour)
  )
    return null;
  return { risk: v.risk, review: r, documentation: v.documentation };
}
