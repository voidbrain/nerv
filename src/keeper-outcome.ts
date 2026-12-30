/** F-256-T13: the shapes of a finding's outcome and of its repair. Plain TypeScript. */
import type { FindingKind } from './keeper-duties.ts';

/** What only the owner decides. */
export const MATTERS = ['money', 'taste', 'risk'] as const;
export type Matter = (typeof MATTERS)[number];

export type Outcome = 'by-itself' | 'repair' | 'step' | 'declined' | 'nothing' | 'owner' | 'stopped';

export interface OutcomeRow {
  project: string;
  kind: FindingKind;
  subject: string;
  what: string;
  outcome: Outcome;
  /** Since when it has this outcome. */
  at: string;
  /** The number of its repair. */
  repair: number | null;
  why: string | null;
  /** What code can look at again. */
  proof: string | null;
  /** The models that gave and confirmed the answer. */
  author: string | null;
  reader: string | null;
  /** When the owner was told. */
  told: string | null;
  /** The look that no longer had the finding. */
  cleared: string | null;
}
export interface Repair {
  n: number;
  repo: string;
  key: string;
  kind: FindingKind;
  /**
   * open: offered to the queues or in one; ended: its work waits to be seen in a look; kept: its work is on this Mac and
   * the owner is asked; the rest is over.
   */
  state: 'open' | 'ended' | 'over' | 'stopped' | 'kept';
  attempt: number;
  /** The attempts that ended with nothing to show; the failed jobs of the queues are counted beside them. */
  misses: number;
  at: string;
  ended: string | null;
  /** 0: it named one that is not its own. */
  pr: number | null;
  /** When its pull request was merged, as GitHub says. */
  merged: string | null;
}
