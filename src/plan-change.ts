import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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

/** The plan as it reads now: Git's list with every pending change applied; one that cannot apply is left out. */
export function seenPlan(base: readonly PlannedStep[], pending: readonly PlanChange[]): PlannedStep[] {
  let steps = [...base];
  for (const change of pending) {
    const result = applyPlanChange(steps, change);
    if (result.ok) steps = result.steps;
  }
  return steps;
}

/** The pending changes Git's list does not hold yet: what merged leaves the list. */
export function settlePending(base: readonly PlannedStep[], pending: readonly PlanChange[]): PlanChange[] {
  return pending.filter((change) => {
    const index = base.findIndex((s) => s.id === change.id);
    if (index < 0) return true;
    if (change.kind === 'add') return false;
    if (change.kind === 'change') return base[index]!.title !== change.title.trim();
    const before = index === 0 ? null : base[index - 1]!.id;
    return before !== change.after;
  });
}

/**
 * The live index's nodes with every pending change applied: a changed title shows, a moved step takes its new place among
 * the placements the placed steps already hold, and each touched node is marked not yet in Git. An added step has no node
 * to show here (`plan show` lists it). A change Git already holds is settled away, and forgotten for good when the nodes
 * are the `whole` graph: a part of it cannot say where a step stands. Recorded changes that cannot be read change nothing:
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
  // An added step Git holds is settled also while it has no place.
  const pending = settlePending(
    base,
    changes.filter((c) => !(c.kind === 'add' && byId.has(c.id))),
  );
  if (whole && pending.length < changes.length) writePendingChanges(home, pending);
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
  const pending = settlePending(base, readPendingChanges(home));
  if (sub === 'show') {
    writePendingChanges(home, pending);
    return seenPlan(base, pending)
      .map((s) => `${s.notInGit ? '*' : ' '} ${s.id}  ${s.title}`)
      .join('\n');
  }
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
  if (!change) throw new Error(usage);
  if (!STEP_ID.test(id)) throw new Error(`Refused, the plan is as it was: ${id} is not a step id`);
  if (baseFile) {
    const result = applyPlanChange(seenPlan(base, pending), change);
    if (!result.ok) throw new Error(`Refused, the plan is as it was: ${result.reason}`);
  }
  writePendingChanges(home, [...pending, change]);
  return `Recorded ${sub} ${id}: shown as not yet in Git until the pull request merges.`;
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
