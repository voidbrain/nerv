/** F-256-T12, F-256-T15: what a duty and a role are, for the table in src/keeper-duties.ts. Plain TypeScript. */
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
  'landing',
  'queues-stopped',
  'limits-near',
  'security-alerts',
  'folders-left',
  'branches-left',
  'service-behind',
  'waits-on-done',
  'late-looks',
  'finding-outcomes',
  'job-friction',
  'approvals-open',
  'too-big',
  'stray-documents',
] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

export interface Words {
  en: string;
  it: string;
}

export interface Duty {
  id: string;
  /** The role that has it. */
  role: string;
  what: Words;
  by: Doer;
  cost: Cost;
  /**
   * A look at each project: after a merge and every hour, or once a night. `daily`: at the solution itself, once a day.
   * Another duty starts from a finding or an event.
   */
  look?: 'hourly' | 'nightly' | 'daily';
  /** The projects it is about; every project when absent. */
  only?: readonly string[];
  /** It changes something, so another agent reads the change. */
  repair?: true;
  reviewedBy?: Doer;
}

/** What shows that a role is done: a keeper's look (at one project or all), NERV's own records, or a test in CI. */
export type Evidence =
  | { duty: FindingKind; project?: string }
  | {
      record:
        | 'looks'
        | 'schedules'
        | 'machines'
        | 'versions'
        | 'coding-runs'
        | 'eva-jobs'
        | 'messages'
        | 'answers'
        | 'landings'
        | 'pr-reviews'
        | 'research'
        | 'plans'
        | 'new-hours'
        | 'silent-look';
    }
  | { check: string };

/** One for everything, or one for each project, machine (base), or job and pull request. */
export const REACHES = ['solution', 'project', 'machine', 'change'] as const;
export type Reach = (typeof REACHES)[number];

/** What starts a role: something that happens, or a time. */
export const RHYTHMS = ['event', 'continuous', 'hourly', 'nightly', 'daily', 'weekly', 'monthly'] as const;
export type Rhythm = (typeof RHYTHMS)[number];

/** What holds a role, with the test that shows it: work cannot go on without it, or a watch tells the owner. */
export type Held = { refusedBy: string; test: string } | { told: 'stall'; test: string };

export interface ProjectRole {
  id: string;
  name: Words;
  reach: Reach;
  /** What it does with what belongs to no project, or why that cannot happen. */
  outside: Words;
  when: { rhythm: Rhythm; say: Words };
  /** Absent when the look that sees it already makes a miss a finding, and while nothing enforces it. */
  held?: Held | undefined;
  does: Words;
  never: Words;
  /** Who or what carries it out; absent while nothing does. */
  by?: readonly Doer[] | undefined;
  /**
   * How its being done is seen, and the hours in which it must be seen again; without them nobody would notice that it
   * stopped, so `noLimit` says what tells instead.
   */
  seen?: { evidence: Evidence; how: Words; within?: number; noLimit?: Words } | undefined;
  /** The open step that will fill it or, for a role somebody has, the part that is still missing. */
  step?: string | undefined;
  /** The names by which rules and procedures call it when it judges. */
  judges?: readonly string[];
}

export type Enforcement = 'open' | 'refused' | 'late' | 'no';

/**
 * How a role is enforced, from what the table says of it: never typed. A keeper's look turns a miss into a finding with
 * its date; a record or a history alone tells nobody.
 */
export function enforcement(r: ProjectRole): Enforcement {
  if (!r.by?.length || !r.seen) return 'open';
  if (r.held) return 'refusedBy' in r.held ? 'refused' : 'late';
  return 'duty' in r.seen.evidence && r.seen.within ? 'late' : 'no';
}

/** The schedule that starts the keepers' look (src/keeper-watch.ts). */
export const KEEPERS_SCHEDULE = 'nerv:project-keepers';
