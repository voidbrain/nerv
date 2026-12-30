/**
 * F-258-T10: what keeps the weekly new hours of a project from becoming a pull request by themselves. Any doubt keeps
 * them back whole, with its reason: a person then looks. Plain TypeScript, no I/O.
 */
import { type HoursProposal } from './new-hours.ts';
import { MIN_SAMPLES } from './step-actuals.ts';

/** More of a project's hours left than this do not change by themselves in one week. */
export const MOST_CHANGED = 0.25;

export const HOURS_DOUBTS = ['index', 'samples', 'first', 'much', 'open', 'off', 'refused', 'failed'] as const;
export type HoursDoubt = (typeof HOURS_DOUBTS)[number];

/** What the branch of each weekly pull request begins with; its day follows. */
export const HOURS_BRANCH = 'estimate/new-hours-';

/** Why the pull request of this branch waits: it is one of new hours, and their switch is off. */
export const heldHours = (branch: string, on: boolean): string | null =>
  !on && branch.startsWith(HOURS_BRANCH) ? 'new hours are switched off (config autoEstimate)' : null;

export interface WeeklyProject extends HoursProposal {
  /** Whether hours of closed steps were written in it before: the first time, a person starts it. */
  counted: boolean;
}

/** The part of the hours left that would change; a step that had no hours changes all of its new ones. */
export function changedPart({ lines, before }: HoursProposal): number {
  const changed = lines.reduce((sum, l) => sum + Math.abs(l.new - (l.old ?? 0)), 0);
  return changed === 0 ? 0 : before > 0 ? changed / before : Infinity;
}

/** The first doubt about a project's new hours; null when there is none. */
export function hoursDoubt(
  project: WeeklyProject,
  all: { samples: number; /** The live index serves the first hours and those before a recount. */ index: boolean },
): HoursDoubt | null {
  if (!all.index) return 'index';
  if (all.samples < MIN_SAMPLES) return 'samples';
  if (!project.counted) return 'first';
  // A rise is no doubt: it is left out of the pull request and told to the owner (F-258-T11), the cuts land.
  return changedPart(project) > MOST_CHANGED ? 'much' : null;
}
