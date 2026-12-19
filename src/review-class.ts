/**
 * F-241-T01: the review class of a PR, from its changed files. Plain TypeScript.
 * none = records, docs or notes only; quick = mechanical changes; design = behaviour code; security = a
 * risk-sensitive area (strongest model, required to land). Risk and documentation are .harness.json `verification`
 * `risk` and `documentation`, the lists tools/verification.mjs (run by tools/plan-verification.mjs) reads.
 */
import { readFileSync } from 'node:fs';

export type ReviewClass = 'none' | 'quick' | 'design' | 'security';

export interface ReviewGlobs {
  risk: readonly string[];
  documentation: readonly string[];
}

/** Mechanical: lockfiles, which a dependency bump regenerates. */
const MECHANICAL = ['package-lock.json', '*/package-lock.json'];
/** Behaviour code. */
const BEHAVIOUR = ['src/**', 'web/src/**'];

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

/** The class of one file: mechanical first (a lockfile bump is not a risk), then risk, behaviour, docs. */
export function fileReviewClass(file: string, g: ReviewGlobs): ReviewClass {
  const any = (globs: readonly string[]) => globs.some((glob) => globMatches(file, glob));
  if (any(MECHANICAL)) return 'quick';
  if (file === '.harness.json' || file.startsWith('.github/workflows/') || any(g.risk)) return 'security';
  if (any(BEHAVIOUR)) return 'design';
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
  if (!v || !list(v.risk) || !list(v.documentation)) return null;
  return { risk: v.risk, documentation: v.documentation };
}

/**
 * The class of a PR NERV opens, with this checkout's .harness.json globs: files git could not list, or globs that cannot
 * be read, are security.
 */
export function prReviewClass(files: readonly string[] | null): ReviewClass {
  if (!files) return 'security';
  let g: ReviewGlobs | null;
  try {
    const harness = JSON.parse(readFileSync(new URL('../.harness.json', import.meta.url), 'utf8')) as {
      verification?: unknown;
    };
    g = reviewGlobs(harness.verification);
  } catch {
    g = null;
  }
  return g ? reviewClass(files, g) : 'security';
}
