/**
 * F-256-T51: each role has a purpose with a number read from live data and a limit, beside its last run. Over the limit
 * the role is red, also when it ran on time: "done" is not the purpose reached. A number that was not read is null and
 * said as such, never a 0. The limits are proposals the owner has not confirmed. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { ProjectRole } from './duty-types.ts';
import { INDEX_OLD_MS } from './keeper.ts';
import { ROLES } from './keeper-duties.ts';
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
  /** When the figures were read that are null because they are too old. */
  readAt?: Partial<Record<FigureName, string>>;
}
type FigureName = Exclude<keyof PurposeFacts, 'readAt'>;

interface Purpose {
  fact: FigureName;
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
  /** When it was last read, for a figure too old to say anything of now; else null. */
  readAt: string | null;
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
    readAt: (p && facts.readAt?.[p.fact]) ?? null,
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
/** How many hours a figure says something of now: the rhythm in which its role is seen. */
const rhythm = (role: string): number => ROLES.find((r) => r.id === role)!.seen!.within!;

/** The oldest age (or the largest count), unless a part was not read and could hold an older one: only over the limit is it known all the same. */
function oldest(role: string, hours: readonly number[], whole: boolean): number | null {
  const most = Math.max(0, ...hours);
  return whole || most > PURPOSES[role]!.limit ? most : null;
}

export function readPurposeFacts(db: DatabaseSync, index: LiveIndexGraphView | null, now: Date): PurposeFacts {
  const age = (at: string | number) => (now.getTime() - new Date(at).getTime()) / HOUR;
  const looked = hasTable(db, 'keeper_readings');
  const readAt: Partial<Record<FigureName, string>> = {};
  /** The figure, unless it is null and one of its readings is too old: then the date of the oldest is kept. */
  const dated = (fact: FigureName, figure: number | null, old: readonly (string | null)[]): number | null => {
    const first = old.flatMap((at) => at ?? []).sort()[0];
    if (figure === null && first) readAt[fact] = first;
    return figure;
  };

  const standing = (): number | null => {
    const look = looked
      ? (db.prepare("SELECT at, unread FROM keeper_readings WHERE kind = 'queues-stopped'").get() as
          { at: string; unread: string | null } | undefined)
      : undefined;
    if (!look || look.unread !== null) return null;
    if (age(look.at) > rhythm('dispatcher')) return dated('standingQueues', null, [look.at]);
    return Number(db.prepare("SELECT count(*) AS n FROM keeper_findings WHERE kind = 'queues-stopped'").get()!['n']);
  };
  const green = (): number | null => {
    const all = hasTable(db, 'landing_rounds') ? new LandingRounds(db).view(now) : [];
    // Of what a round said last, not of when one last began or ended: that says nothing new when GitHub was silent.
    const fresh = all.filter((p) => p.said && age(p.said) <= rhythm('lander'));
    const ready = fresh.flatMap((p) => p.prs.filter((w) => w.lands).map((w) => age(w.since)));
    const whole = all.length > 0 && fresh.length === all.length && all.every((p) => p.unread === null);
    const old = all.filter((p) => !fresh.includes(p)).map((p) => p.said);
    return dated('greenPrAgeHours', oldest('lander', ready, whole), old);
  };
  const running = (): number | null => {
    if (!looked || !hasTable(db, 'keeper_proofs')) return null;
    const units = db
      .prepare(
        "SELECT r.unread, p.at, json_extract(p.read, '$.behind') AS behind FROM keeper_readings r LEFT JOIN keeper_proofs p ON p.project = r.project AND p.kind = r.kind WHERE r.kind = 'unit-version'",
      )
      .all() as { unread: string | null; at: string | null; behind: string | null }[];
    const fresh = units.filter((u) => u.at !== null && age(u.at) <= rhythm('updater'));
    const behind = fresh.flatMap((u) => (u.behind ? [age(u.behind)] : []));
    const whole = units.length > 0 && fresh.length === units.length && units.every((u) => u.unread === null);
    const old = units.filter((u) => !fresh.includes(u)).map((u) => u.at);
    return dated('runningAgeHours', oldest('updater', behind, whole), old);
  };
  const waiting = (): number | null => {
    if (index?.state !== 'ready' || !index.snapshot) return null;
    if (age(index.snapshot) * HOUR > INDEX_OLD_MS) return dated('waitingStepAgeHours', null, [index.snapshot]);
    const built = index.graph.nodes.filter((n) => n.kind === 'step' && n.status === 'implemented' && !isOwnersStep(n));
    // Only the day is known: it counts from its end, so nothing is over its limit too early.
    const ages = built.flatMap((n) => (n.implementedOn ? [age(Date.parse(n.implementedOn) + 24 * HOUR)] : []));
    return oldest('reviewer', ages, !index.unknown.length && ages.length === built.length);
  };
  const overtaken = (): number | null => {
    const row = hasTable(db, 'plans')
      ? (db.prepare('SELECT at, plan FROM plans').get() as { at: string; plan: string } | undefined)
      : undefined;
    if (!row) return null;
    if (age(row.at) > rhythm('planner')) return dated('overtakenInOrder', null, [row.at]);
    const { overtaken: count = 0 } = JSON.parse(row.plan) as { overtaken?: number };
    // A round compares only what changed since the one before it, so none found does not say that none is overtaken.
    return oldest('planner', [count], false);
  };
  const figures = {
    standingQueues: standing(),
    greenPrAgeHours: green(),
    // F-256-T45: the count of the planner's last plan.
    overtakenInOrder: overtaken(),
    runningAgeHours: running(),
    waitingStepAgeHours: waiting(),
  };
  return { ...figures, ...(Object.keys(readAt).length ? { readAt } : {}) };
}
