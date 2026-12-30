/**
 * F-241-T01: the review class of a PR, from its changed files. Plain TypeScript.
 * none = the records of the backlog only (docs/work, docs/archive), which land unread, but not new hours (`newHours`); quick = a lockfile, which needs an
 * approval of a middle model; design = everything else, pages for people and agents included: a procedure, a decision or
 * a list that rules read steers what agents do; security = a risk-sensitive area (strongest model). Risk is
 * `.harness.json` `verification` `risk`, the list tools/verification.mjs (run by tools/plan-verification.mjs) reads.
 */
import { readFileSync } from 'node:fs';

export type ReviewClass = 'none' | 'quick' | 'design' | 'security';

export interface ReviewGlobs {
  risk: readonly string[];
  documentation: readonly string[];
}

/** Mechanical: lockfiles, which a dependency bump regenerates. */
const MECHANICAL = ['package-lock.json', '*/package-lock.json'];
/** F-258-T10: a proposal of new hours, and the review it was written with: another reads them before they land. */
const HOURS = /^docs\/work\/hours-/;
/** The records of the backlog, the one thing that lands unread; never a path that leads out of them. */
export const isRecord = (file: string): boolean =>
  /^docs\/(?:work|archive)\//.test(file) && !HOURS.test(file) && !file.split('/').includes('..');

/** A changed file as GitHub lists it. */
export interface ChangedFile {
  filename: string;
  status?: string;
  changes?: number;
  /** What changed in it; absent when GitHub does not show it. */
  patch?: string | null;
}
const STEP = /^docs\/work\/tasks\/[^/]+\.json$/;
export const isStep = (file: string): boolean => STEP.test(file);
/** A pull request may change the hours of so many steps and still be records. */
export const MOST_NEW_HOURS = 5;

/** The steps whose hours a pull request changes. A new step has its first hours, and one that closes has none left. */
export function hoursChanged(files: readonly ChangedFile[]): number {
  const hours = (patch: string, sign: '-' | '+') =>
    patch
      .split('\n')
      .filter((l) => l.startsWith(sign))
      .flatMap((l) =>
        [...l.matchAll(/"(agentHours|estimateAgentHours)":\s*([\d.]+|null)/g)].map((m) => `${m[1]} ${m[2]}`),
      )
      .sort();
  return files.filter(({ filename, status, changes, patch }) => {
    if (!STEP.test(filename) || status === 'added' || status === 'removed' || changes === 0) return false;
    if (typeof patch !== 'string') return true;
    const now = hours(patch, '+');
    if (now.join() === hours(patch, '-').join()) return false;
    return !(/^\+.*"status":\s*"closed"/m.test(patch) && now.every((h) => h === 'agentHours 0'));
  }).length;
}

/** An approval counts for its own class and those below. */
export const RANK: Record<ReviewClass, number> = { none: 0, quick: 1, design: 2, security: 3 };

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

/** The class of one file: mechanical first (a lockfile alone is no risk area), then risk, then records. */
export function fileReviewClass(file: string, g: ReviewGlobs): ReviewClass {
  const any = (globs: readonly string[]) => globs.some((glob) => globMatches(file, glob));
  if (any(MECHANICAL)) return 'quick';
  if (file === '.harness.json' || file.startsWith('.github/workflows/') || any(g.risk)) return 'security';
  return isRecord(file) ? 'none' : 'design'; // what no list names is reviewed as behaviour, never waved through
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
