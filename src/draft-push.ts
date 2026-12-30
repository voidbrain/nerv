/**
 * B-651-T05 (owner, 2026-12-30: "yes open draft without asking"): a finished job's push with files that the harness
 * lists goes out under its queue's standing approval when it opens the pull request as a draft. The draft becomes ready
 * and lands only on the approval of a model that did not build it (src/review-jobs.ts, src/review-gate.ts). Plain
 * TypeScript.
 */
import { isAgyFolder } from './coding-job.ts';
import type { GhRun } from './released-prerequisites.ts';
import { prReviewClass } from './review-class.ts';

const OWNER = 'voidbrain';

/**
 * Whether each of these guarded files (`protectedPushFiles`) is one the harness only lists. The rest asks: a changed
 * workflow runs on GitHub at once, also from a draft; `.harness.json` says what is guarded and how a change is read;
 * the settings and agy's folders name programs that run outside a job. So does a file whose change needs no strong
 * reader, such as a record: its draft would become ready with nobody's approval.
 */
const onlyListed = (guarded: readonly string[]): boolean =>
  guarded.every(
    (f) =>
      !f.startsWith('.github/') &&
      f !== '.harness.json' &&
      f !== '.claude/settings.json' &&
      !isAgyFolder(f) &&
      ['design', 'security'].includes(prReviewClass([f])),
  );

/**
 * Whether a push with these guarded files goes out as a draft with no card: they are only listed ones, it opens the pull
 * request of a job's own branch, GitHub has drafts for the repository (every public one; of another it is not certain),
 * and no open pull request of the branch is anything else. What GitHub does not answer asks.
 */
export async function draftCovers(
  gh: GhRun,
  repo: string,
  push: { branch: string; existingPrUrl?: string },
  guarded: readonly string[],
): Promise<boolean> {
  if (!onlyListed(guarded) || push.existingPrUrl !== undefined || !push.branch.startsWith('coding/')) return false;
  try {
    return await onlyDrafts(gh, repo, push.branch);
  } catch {
    return false;
  }
}

async function onlyDrafts(gh: GhRun, repo: string, branch: string): Promise<boolean> {
  if ((await gh(['api', `repos/${OWNER}/${repo}`, '--jq', '.visibility'])).trim() !== 'public') return false;
  const query = `state=open&head=${OWNER}:${encodeURIComponent(branch)}`;
  const open: unknown = JSON.parse(await gh(['api', `repos/${OWNER}/${repo}/pulls?${query}`]));
  return Array.isArray(open) && open.every((p) => (p as { draft?: unknown } | null)?.draft === true);
}
