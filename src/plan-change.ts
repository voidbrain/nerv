import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withConfigLock } from './config-lock.ts';

/** F-256-T46: a change to the plan is seen when it is made, marked as not yet in Git, until the pull request merges. */
export interface PlannedStep {
  id: string;
  title: string;
  /** Set on a step a pending change touched. */
  notInGit?: boolean;
}

export type PlanChange =
  | { kind: 'add'; id: string; title: string; after?: string | null }
  | { kind: 'change'; id: string; title: string }
  | { kind: 'move'; id: string; after: string | null };

export type PlanResult = { ok: true; steps: PlannedStep[] } | { ok: false; reason: string; steps: PlannedStep[] };

const STEP_ID = /^[a-z][a-z0-9-]{0,39}:[BF]-\d{3}-T\d{2,3}$/;

/** One change applied to a list of steps; a refusal returns the list as it was. */
export function applyPlanChange(steps: readonly PlannedStep[], change: PlanChange): PlanResult {
  const keep = [...steps];
  const refuse = (reason: string): PlanResult => ({ ok: false, reason, steps: keep });
  const at = (id: string) => steps.findIndex((s) => s.id === id);
  if (!STEP_ID.test(change.id)) return refuse(`${change.id} is not a step id`);
  const index = at(change.id);
  if (change.kind === 'change') {
    if (index < 0) return refuse(`${change.id} is not in the plan`);
    if (!change.title.trim()) return refuse('a step needs a title');
    return {
      ok: true,
      steps: steps.map((s, i) => (i === index ? { ...s, title: change.title.trim(), notInGit: true } : s)),
    };
  }
  const anchor = change.kind === 'add' ? (change.after ?? null) : change.after;
  if (change.kind === 'add') {
    if (index >= 0) return refuse(`${change.id} is already in the plan`);
    if (!change.title.trim()) return refuse('a step needs a title');
  } else if (index < 0) return refuse(`${change.id} is not in the plan`);
  if (anchor === change.id) return refuse('a step cannot go after itself');
  if (anchor !== null && at(anchor) < 0) return refuse(`${anchor} is not in the plan`);
  const moved: PlannedStep =
    change.kind === 'add'
      ? { id: change.id, title: change.title.trim(), notInGit: true }
      : { ...steps[index]!, notInGit: true };
  const rest = steps.filter((s) => s.id !== change.id);
  const place = anchor === null ? 0 : rest.findIndex((s) => s.id === anchor) + 1;
  return { ok: true, steps: [...rest.slice(0, place), moved, ...rest.slice(place)] };
}

/** One pending change applied; an add Git already holds, kept behind a change it does not, puts the step in its place. */
function replay(steps: readonly PlannedStep[], change: PlanChange): PlanResult {
  const held = change.kind === 'add' && steps.some((s) => s.id === change.id);
  return applyPlanChange(steps, held ? { kind: 'move', id: change.id, after: change.after ?? null } : change);
}

/** The plan as it reads now: Git's list with every pending change applied; one that cannot apply is left out. */
export function seenPlan(base: readonly PlannedStep[], pending: readonly PlanChange[]): PlannedStep[] {
  let steps = [...base];
  for (const change of pending) {
    const result = replay(steps, change);
    if (result.ok) steps = result.steps;
  }
  return steps;
}

type Placing = Extract<PlanChange, { kind: 'add' | 'move' }>;

/**
 * Whether Git's order holds these adds and moves together: which step each must follow once all are made, in turn. A
 * later change takes over an earlier one's place, so the earlier one is not asked to hold as it was made.
 */
function holds(base: readonly PlannedStep[], changes: readonly Placing[]): boolean {
  const follows = new Map<string, string | null>();
  for (const { id, after = null } of changes) {
    const left = follows.get(id);
    follows.delete(id);
    // What followed the step now follows what the step followed, when that is known; then what followed the anchor
    // follows the step.
    for (const [next, before] of follows)
      if (before === id) {
        if (left === undefined) follows.delete(next);
        else follows.set(next, left);
      }
    for (const [next, before] of follows) if (before === after) follows.set(next, id);
    follows.set(id, after);
  }
  const order = base.map((s) => s.id);
  return (
    changes.every((c) => order.includes(c.id)) &&
    [...follows].every(([id, after]) => (order[order.indexOf(id) - 1] ?? null) === after)
  );
}

/**
 * The pending changes Git's list does not hold yet: what merged leaves the list. Adds and moves are judged together, the
 * longest run from the oldest that Git holds; a step's titles likewise.
 */
export function settlePending(base: readonly PlannedStep[], pending: readonly PlanChange[]): PlanChange[] {
  const held = new Set<PlanChange>();
  const placing = pending.filter((c): c is Placing => c.kind !== 'change');
  let n = placing.length;
  while (n && !holds(base, placing.slice(0, n))) n--;
  // An add with no change of place left before it is held once Git has the step.
  while (placing[n]?.kind === 'add' && base.some((s) => s.id === placing[n]!.id)) n++;
  placing.slice(0, n).forEach((c) => held.add(c));
  for (const step of base) {
    const titles = pending.filter((c) => c.kind === 'change' && c.id === step.id) as Extract<
      PlanChange,
      { kind: 'change' }
    >[];
    const last = titles.findLastIndex((c) => c.title.trim() === step.title);
    titles.slice(0, last + 1).forEach((c) => held.add(c));
  }
  return pending.filter((c) => !held.has(c));
}

/**
 * The live index's nodes with every pending change applied: a changed title shows, a moved step takes its new place among
 * the placements the placed steps already hold, and each touched node is marked not yet in Git. An added step has no node
 * to show here (`plan show` lists it). A change Git already holds is settled away, and forgotten for good when the nodes
 * are the `whole` graph, unfiltered and complete: a part of it cannot say where a step stands. Recorded changes that cannot be read change nothing:
 * the graph is never lost to them.
 */
export function markPlanChanges<N extends { id: string; title: string; placement: number | null; notInGit?: boolean }>(
  nodes: readonly N[],
  home: string,
  whole = false,
): N[] {
  let changes: PlanChange[];
  try {
    changes = readPendingChanges(home);
  } catch {
    console.error('The recorded plan changes cannot be read; the graph is shown without them.');
    return [...nodes];
  }
  if (!changes.length) return [...nodes];
  const placed = nodes.filter((n) => n.placement !== null).sort((a, b) => a.placement! - b.placement!);
  const base: PlannedStep[] = placed.map((n) => ({ id: n.id, title: n.title }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const unsettled = (all: readonly PlanChange[]) =>
    settlePending(
      base,
      // An added step Git holds is settled also while it has no place.
      all.filter((c) => !(c.kind === 'add' && byId.get(c.id)?.placement === null)),
    );
  const pending = unsettled(changes);
  if (whole && pending.length < changes.length) forget(home, unsettled);
  const places = placed.map((n) => n.placement!);
  const shown = new Map<string, { step: PlannedStep; placement: number }>();
  seenPlan(base, pending)
    .filter((s) => byId.has(s.id))
    .forEach((step, i) => shown.set(step.id, { step, placement: places[i]! }));
  return nodes.map((n) => {
    const t = shown.get(n.id);
    if (!t) return n;
    return { ...n, title: t.step.title, placement: t.placement, ...(t.step.notInGit ? { notInGit: true } : {}) };
  });
}

const FILE = 'plan-changes.json';

/**
 * Read, settle and write while no other NERV process writes, so a change recorded meanwhile stays: the file shares
 * config.json's lock. One that cannot be written now is settled by a later read.
 */
function forget(home: string, unsettled: (all: readonly PlanChange[]) => PlanChange[]): void {
  try {
    withConfigLock(home, () => writePendingChanges(home, unsettled(readPendingChanges(home))));
  } catch {
    console.error('The plan changes Git holds could not be forgotten; a later read does it.');
  }
}

/**
 * `plan add <id> <title> [--after <id>]`, `plan change <id> <title>`, `plan move <id> [--after <id>]`, `plan show
 * [--base <file>]`: records a change (kept until the pull request merges) or shows the plan with the changes applied.
 * A change is checked against the base when one is given; a refusal records nothing.
 */
export function planCommand(args: readonly string[], home: string): string {
  const [sub, id = '', ...rest] = args;
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const usage = 'Usage: plan <add <id> <title> [--after <id>] | change <id> <title> | move <id> [--after <id>] | show>';
  const baseFile = flag('--base');
  const base: PlannedStep[] = baseFile ? (JSON.parse(readFileSync(baseFile, 'utf8')) as PlannedStep[]) : [];
  const title = rest.filter((w, i) => !w.startsWith('--') && !rest[i - 1]?.startsWith('--')).join(' ');
  const after = flag('--after') ?? null;
  const change: PlanChange | null =
    sub === 'add'
      ? { kind: 'add', id, title, after }
      : sub === 'change'
        ? { kind: 'change', id, title }
        : sub === 'move'
          ? { kind: 'move', id, after }
          : null;
  if (!change && sub !== 'show') throw new Error(usage);
  const refuse = (reason: string): never => {
    throw new Error(`Refused, the plan is as it was: ${reason}`);
  };
  // What needs no list to be checked is refused also without a base.
  if (change) {
    if (!STEP_ID.test(id)) refuse(`${id} is not a step id`);
    if (change.kind !== 'move' && !title.trim()) refuse('a step needs a title');
    if (args.includes('--after') && !STEP_ID.test(after ?? '')) refuse('--after needs a step id');
    if (after === id) refuse('a step cannot go after itself');
  }
  return withConfigLock(home, () => {
    const pending = settlePending(base, readPendingChanges(home));
    if (!change) {
      writePendingChanges(home, pending);
      return shownPlan(base, pending);
    }
    if (baseFile) {
      const result = applyPlanChange(seenPlan(base, pending), change);
      if (!result.ok) refuse(result.reason);
    }
    writePendingChanges(home, [...pending, change]);
    return `Recorded ${sub} ${id}: shown as not yet in Git until the pull request merges.`;
  });
}

/** `plan show`: the plan with the changes applied, then each change that cannot apply to it, with why. */
function shownPlan(base: readonly PlannedStep[], pending: readonly PlanChange[]): string {
  let steps = [...base];
  const failed: string[] = [];
  for (const change of pending) {
    const result = replay(steps, change);
    if (result.ok) steps = result.steps;
    else failed.push(`! ${change.kind} ${change.id} not applied: ${result.reason}`);
  }
  return [...steps.map((s) => `${s.notInGit ? '*' : ' '} ${s.id}  ${s.title}`), ...failed].join('\n');
}

function readPendingChanges(home: string): PlanChange[] {
  const path = join(home, FILE);
  if (!existsSync(path)) return [];
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(raw)) return [];
  // An entry without what its kind needs is no change.
  return (raw as (Partial<{ kind: string; id: string; title: string }> | null)[]).filter(
    (c) => typeof c?.id === 'string' && (c.kind === 'move' || typeof c.title === 'string'),
  ) as PlanChange[];
}

function writePendingChanges(home: string, pending: readonly PlanChange[]): void {
  const path = join(home, FILE);
  writeFileSync(`${path}.tmp`, JSON.stringify(pending, null, 2) + '\n', { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}
