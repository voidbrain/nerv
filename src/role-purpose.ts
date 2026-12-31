/**
 * F-256-T51: each role has a purpose with a number read from live data and a limit, beside its last run. Over the limit
 * the role is red, also when it ran on time: "done" is not the purpose reached. A number that was not read is null and
 * said as such, never a 0. The limits are proposals the owner has not confirmed. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { ProjectRole } from './duty-types.ts';
import { LandingRounds } from './landing-rounds.ts';
import { isOwnersStep, type LiveIndexGraphView } from './live-index.ts';
import { hasTable, roleState, type LastDone, type RoleState } from './role-times.ts';

/** The live figures a purpose is measured by; null: not read. */
export interface PurposeFacts {
  /** Queues with work that nothing will start (the dispatcher). */
  standingQueues: number | null;
  /** The age in hours of the oldest pull request that may land and has not (the lander). */
  greenPrAgeHours: number | null;
  /** Steps in the order that another has overtaken (the planner). */
  overtakenInOrder: number | null;
  /** How many hours what runs is behind the newest version (the updater). */
  runningAgeHours: number | null;
  /** The age in hours of the oldest step that waits for its confirmation (the reviewer). */
  waitingStepAgeHours: number | null;
}

interface Purpose {
  fact: keyof PurposeFacts;
  /** Red when the figure is above it. */
  limit: number;
}

/** The roles that have a purpose figure; the others are measured by their last run alone. */
const PURPOSES: Readonly<Record<string, Purpose>> = {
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
  /** Whether the purpose is reached; null for a role without a purpose figure. */
  reached: 'reached' | 'over' | 'unread' | null;
  /** Its last run was late, failed or hangs, or the figure is over its limit. */
  red: boolean;
}

const BROKEN: readonly unknown[] = ['late', 'failed', 'stuck'];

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
  const reached = !p ? null : figure === null ? 'unread' : figure > p.limit ? 'over' : 'reached';
  // A role with a part still open says "part" whatever its run did.
  return {
    state,
    figure,
    limit,
    reached,
    red: reached === 'over' || BROKEN.includes(state) || BROKEN.includes(last?.result),
  };
}

/** The purpose of each role that has a figure, by the role's id. */
export const rolePurposes = (
  roles: readonly ProjectRole[],
  times: Readonly<Record<string, LastDone>>,
  facts: PurposeFacts,
  now: Date,
): Record<string, RolePurpose> =>
  Object.fromEntries(roles.filter((r) => PURPOSES[r.id]).map((r) => [r.id, rolePurpose(r, times[r.id], facts, now)]));

const HOUR = 3_600_000;
/** The keepers look every hour: what they found longer ago than this says nothing of now. */
const LOOK_HOURS = 3;

/** The oldest age, unless a part was not read and could hold an older one: only over the limit is it known all the same. */
function oldest(role: string, hours: readonly number[], whole: boolean): number | null {
  const most = Math.max(0, ...hours);
  return whole || most > PURPOSES[role]!.limit ? most : null;
}

export function readPurposeFacts(db: DatabaseSync, index: LiveIndexGraphView | null, now: Date): PurposeFacts {
  const age = (at: string | number) => (now.getTime() - new Date(at).getTime()) / HOUR;
  const looked = hasTable(db, 'keeper_readings');

  const standing = (): number | null => {
    const look = looked
      ? (db.prepare("SELECT at, unread FROM keeper_readings WHERE kind = 'queues-stopped'").get() as
          { at: string; unread: string | null } | undefined)
      : undefined;
    if (!look || look.unread !== null || age(look.at) > LOOK_HOURS) return null;
    return Number(db.prepare("SELECT count(*) AS n FROM keeper_findings WHERE kind = 'queues-stopped'").get()!['n']);
  };
  const green = (): number | null => {
    const all = hasTable(db, 'landing_rounds') ? new LandingRounds(db).view(now) : [];
    const ready = all.flatMap((p) => p.prs.filter((w) => w.lands).map((w) => age(w.since)));
    return oldest('lander', ready, all.length > 0 && all.every((p) => p.unread === null));
  };
  const running = (): number | null => {
    if (!looked || !hasTable(db, 'keeper_proofs')) return null;
    const units = db
      .prepare(
        "SELECT r.unread, p.at, json_extract(p.read, '$.behind') AS behind FROM keeper_readings r LEFT JOIN keeper_proofs p ON p.project = r.project AND p.kind = r.kind WHERE r.kind = 'unit-version'",
      )
      .all() as { unread: string | null; at: string | null; behind: string | null }[];
    const behind = units.flatMap((u) => (u.behind ? [age(u.behind)] : []));
    return oldest('updater', behind, units.length > 0 && units.every((u) => u.unread === null && u.at !== null));
  };
  const waiting = (): number | null => {
    if (index?.state !== 'ready') return null;
    const built = index.graph.nodes.filter((n) => n.kind === 'step' && n.status === 'implemented' && !isOwnersStep(n));
    // Only the day is known: it counts from its end, so nothing is over its limit too early.
    const ages = built.flatMap((n) => (n.implementedOn ? [age(Date.parse(n.implementedOn) + 24 * HOUR)] : []));
    return oldest('reviewer', ages, !index.unknown.length && ages.length === built.length);
  };
  return {
    standingQueues: standing(),
    greenPrAgeHours: green(),
    // Nothing finds an overtaken step yet: F-256-T45 does, and gives its count here.
    overtakenInOrder: null,
    runningAgeHours: running(),
    waitingStepAgeHours: waiting(),
  };
}
