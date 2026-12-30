/**
 * F-256-T51: each role has a purpose with a number read from live data and a limit, beside its last run. Over the limit
 * the role is red, also when it ran on time: "done" is not the purpose reached. The figures are read by the caller
 * (F-256-T58 on); this file only compares. Plain TypeScript.
 */
import type { ProjectRole } from './duty-types.ts';
import { roleState, type LastDone, type RoleState } from './role-times.ts';

/** The live figures a purpose is measured by. */
export interface PurposeFacts {
  /** Queues with work that moved nothing (the dispatcher). */
  standingQueues: number;
  /** The age in hours of the oldest pull request that is green and not landed (the lander). */
  greenPrAgeHours: number;
  /** Steps in the order that main has overtaken (the planner). */
  overtakenInOrder: number;
  /** The age in hours of what runs, against the newest release (the updater). */
  runningAgeHours: number;
  /** The age in hours of the oldest step that waits for its confirmation (the reviewer). */
  waitingStepAgeHours: number;
}

interface Purpose {
  fact: keyof PurposeFacts;
  /** Red when the figure is above it. */
  limit: number;
}

/** The roles that have a purpose figure; the others are measured by their last run alone. */
export const PURPOSES: Readonly<Record<string, Purpose>> = {
  dispatcher: { fact: 'standingQueues', limit: 0 },
  lander: { fact: 'greenPrAgeHours', limit: 4 },
  planner: { fact: 'overtakenInOrder', limit: 0 },
  updater: { fact: 'runningAgeHours', limit: 72 },
  reviewer: { fact: 'waitingStepAgeHours', limit: 48 },
};

export interface RolePurpose {
  state: RoleState;
  /** The number read from live data, and its limit; null for a role without a purpose figure. */
  figure: number | null;
  limit: number | null;
  /** The run did not happen in its time, or the figure is over its limit. */
  red: boolean;
}

export function rolePurpose(
  r: ProjectRole,
  last: LastDone | null | undefined,
  facts: PurposeFacts,
  now = new Date(),
): RolePurpose {
  const state = roleState(r, last, now);
  const p = PURPOSES[r.id];
  const figure = p ? facts[p.fact] : null;
  const limit = p ? p.limit : null;
  const over = figure !== null && limit !== null && figure > limit;
  return { state, figure, limit, red: over || state === 'late' };
}
