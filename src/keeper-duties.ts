/**
 * F-256-T12: who does what for a project, as data. The keepers look only at what this table gives to plain code, and
 * `dutyProblems` refuses a duty nobody does, one that does not say its cost, a repair reviewed by the one who made it
 * and a kind of finding no duty looks for (test/keeper-duties.test.ts, in CI). docs/design/F-256-who-does-what.md says
 * why. Plain TypeScript.
 */
export const DOERS = [
  'code',
  'local-model',
  'gemini',
  'codex',
  'claude',
  'reviewer',
  'project-checks',
  'owner',
] as const;
export type Doer = (typeof DOERS)[number];

/** What a duty may cost: nothing, this Mac's time, a share of a subscription (90 % of its window at most), or the owner. */
export const COSTS = ['nothing', 'local', 'subscription', 'owner'] as const;
export type Cost = (typeof COSTS)[number];

export const FINDING_KINDS = [
  'main-ci',
  'harness-version',
  'checks-off',
  'copied-files',
  'rules-open',
  'late-reviews',
  'coverage',
  'steps-not-closed',
  'real-hours',
  'idle-prs',
  'security-alerts',
  'folders-left',
  'service-behind',
  'waits-on-done',
  'finding-outcomes',
  'job-friction',
] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

export interface Duty {
  id: string;
  what: string;
  by: Doer;
  cost: Cost;
  /** A look: after a merge and every hour, or once a night. Another duty starts from a finding or an event. */
  look?: 'hourly' | 'nightly';
  /** The projects it is about; every project when absent. */
  only?: readonly string[];
  /** It changes something, so another agent reads the change. */
  repair?: true;
  reviewedBy?: Doer;
}

const look = (id: FindingKind, what: string): Duty => ({ id, what, by: 'code', cost: 'nothing', look: 'hourly' });

export const DUTIES: readonly Duty[] = [
  look('main-ci', "main's CI is green"),
  look('harness-version', 'the project is on the newest harness'),
  look('checks-off', 'the checks a project can switch on are on'),
  look('copied-files', "the files copied from the harness are the harness's"),
  look('rules-open', 'every rule has a check or a person who judges'),
  look('late-reviews', 'audits and reviews are done in time'),
  look('coverage', 'test coverage is measured'),
  look('steps-not-closed', 'finished steps are closed'),
  look('real-hours', 'closed steps have their real hours, or say why not'),
  look('idle-prs', 'no pull request stands still'),
  look('security-alerts', 'security alerts are looked at'),
  look('folders-left', 'no finished folder stays on disk'),
  look('waits-on-done', 'no step waits for something already done'),
  look('finding-outcomes', 'every review finding has its outcome'),
  { ...look('service-behind', 'the service on this Mac runs the code of main'), only: ['coordinator', 'nerv'] },
  { ...look('job-friction', 'coding jobs have what they need'), look: 'nightly', only: ['nerv'] },
  { id: 'keep-rules', what: 'refuses a change that breaks a rule', by: 'project-checks', cost: 'nothing' },
  { id: 'sort-text', what: 'reads and sorts short texts it has passed for', by: 'local-model', cost: 'local' },
  { id: 'repair', what: 'repairs a finding', by: 'claude', cost: 'subscription', repair: true, reviewedBy: 'reviewer' },
  {
    id: 'small-repair',
    what: 'does a small job',
    by: 'codex',
    cost: 'subscription',
    repair: true,
    reviewedBy: 'claude',
  },
  { id: 'second-pilot', what: 'does a job', by: 'gemini', cost: 'subscription', repair: true, reviewedBy: 'claude' },
  {
    id: 'finding-outcome',
    what: 'gives a review finding its outcome: fixed, a step, declined or nothing; money, taste and risk go to the owner',
    by: 'claude',
    cost: 'subscription',
    repair: true,
    reviewedBy: 'reviewer',
  },
  { id: 'review', what: "reads another agent's change, on another model", by: 'reviewer', cost: 'subscription' },
  { id: 'decide', what: 'decides, pays, looks, tries on a real device', by: 'owner', cost: 'owner' },
];

/** What a keeper looks at in a project. */
export const looksAt = (project: string): (Duty & { id: FindingKind; look: 'hourly' | 'nightly' })[] =>
  DUTIES.filter((d) => d.look && (!d.only || d.only.includes(project))) as ReturnType<typeof looksAt>;

/** What is wrong with a table of duties; empty when it holds. */
export function dutyProblems(duties: readonly Duty[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const d of duties) {
    if (seen.has(d.id)) out.push(`${d.id}: named twice`);
    seen.add(d.id);
    if (!DOERS.includes(d.by)) out.push(`${d.id}: nobody does it`);
    if (!COSTS.includes(d.cost)) out.push(`${d.id}: it does not say what it may cost`);
    if (d.by === 'code' && d.cost !== 'nothing') out.push(`${d.id}: plain code costs nothing`);
    if (d.look && d.by !== 'code') out.push(`${d.id}: only plain code looks`);
    if (d.repair && !DOERS.includes(d.reviewedBy as Doer)) out.push(`${d.id}: nobody reviews the repair`);
    if (d.repair && d.reviewedBy === d.by) out.push(`${d.id}: reviewed by the one who made it`);
  }
  for (const kind of FINDING_KINDS)
    if (!duties.some((d) => d.id === kind && d.look)) out.push(`${kind}: no duty looks for it`);
  return out;
}
