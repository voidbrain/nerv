/**
 * F-192-T17: which role takes an open pull request next, by the reason why it does not go on. Every reason that the
 * reviewer, the review gate and the lander give is here: test/pr-next-role.test.ts reads them out of the code and refuses
 * one with no role. Plain TypeScript.
 */

/** A role of the Roles table, or whoever opened it, who has a day. */
export type NextRole = 'reviewer' | 'lander' | 'project-keeper' | 'owner' | 'maker';

/** The branch of a coding job of NERV, with the job. */
export const JOB_BRANCH = /^coding\/([A-Za-z0-9._-]{1,80})$/;
/** What src/job-pr.ts writes on a draft whose step's record does not fit the job's result. */
export const MISFIT = "**The step's record does not fit this result**";
/** F-239-T11: what src/job-pr.ts writes on a draft that changed a file another running job names, then a line for each. */
export const WAITS_FOR_JOB = '**It waits for another running job**';
/** F-239-T11: whether one of the jobs that the text names still runs; what cannot be read counts as running. */
export function waitsForJob(body: string, running: () => readonly string[]): boolean {
  const [, ...lists] = body.replace(/\r/g, '').split(WAITS_FOR_JOB);
  if (!lists.length) return false;
  const named = lists.flatMap((text) => /^\n\n([^]*?)(?:\n\n|\s*$)/.exec(text)?.[1]!.split('\n') ?? ['']);
  const ends = named.map((line) => /^- job ([0-9a-f]{8})\b/.exec(line)?.[1]);
  try {
    const jobs = running();
    return ends.some((end) => !end || jobs.some((job) => job.includes(`-${end}`)));
  } catch {
    return true;
  }
}
/** Before the reason that holds the draft of a finished job. */
export const DRAFT = 'it is a draft: ';

const NEXT: readonly (readonly [NextRole, RegExp])[] = [
  ['owner', /^(?:waits for the owner's answer|not ours|it comes from another copy|.+ opened it: NERV has it not read)/],
  ['maker', /^(?:it is a draft$|a draft its author|it goes to |.*whoever opened it has a day)/],
  // What is wrong with the pull request itself is repaired.
  [
    'project-keeper',
    /^(?:it conflicts with |a check is red|check failed|changes requested|the record of its step does not fit|not all the files it changes|it changes )/,
  ],
  [
    'reviewer',
    /^(?:no check has run|it waits for GitHub’s runners|its checks still run|its newest commit has no review|its approval is of another|its review |it was read as |it waits for another job|it is approved, and NERV makes it ready|it has a new commit|it has no approval)/,
  ],
  ['lander', /^(?:it is a train|a train: |a check known to be unsteady|it is no longer open)/],
];

export function nextRole(why: string): NextRole | null {
  const own = why.startsWith(DRAFT) ? why.slice(DRAFT.length) : why;
  return NEXT.find(([, says]) => says.test(own))?.[0] ?? null;
}
