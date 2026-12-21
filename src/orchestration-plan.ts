/**
 * F-193-T01 (docs/decisions/specialist-orchestration.md §1 and §3): an orchestration plan is a list of pieces, each with
 * its goal, the pieces it depends on, the items it changes (its lock keys) and its domain. The whole plan is validated
 * before any piece runs: its size, the depth of its dependencies, no cycle, unknown or repeated id, and no nested plan.
 * Each refusal carries its named error. Plain TypeScript, no I/O.
 */

export type PlanErrorCode =
  'plan_chunk_limit_exceeded' | 'plan_depth_limit_exceeded' | 'invalid_plan_dag' | 'invalid_plan';

export class PlanError extends Error {
  readonly code: PlanErrorCode;
  constructor(code: PlanErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

export interface PlanPiece {
  id: string;
  goal: string;
  dependsOn: string[];
  /** The item keys the piece changes: its item locks (§3). */
  items: string[];
  domain: string;
}

export interface Plan {
  pieces: PlanPiece[];
  /** §4: independent pieces may finish when another stops; otherwise the run stops with it. */
  allowPartial?: true;
}

export interface PlanLimits {
  maxChunksPerRun?: number;
  maxDependencyDepth?: number;
}

/** §1: the defaults and the hard ceilings no configured limit may pass. */
export const PLAN_LIMITS = {
  maxChunksPerRun: { default: 8, ceiling: 16 },
  maxDependencyDepth: { default: 4, ceiling: 6 },
} as const;

const ID = /^[A-Za-z0-9_.:-]{1,100}$/;
const PIECE_KEYS = new Set(['id', 'goal', 'dependsOn', 'items', 'domain']);
const isText = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => isText(x, 200));

function limit(name: keyof typeof PLAN_LIMITS, value: number | undefined): number {
  const { default: d, ceiling } = PLAN_LIMITS[name];
  if (value === undefined) return d;
  if (!Number.isInteger(value) || value < 1 || value > ceiling)
    throw new Error(`${name} is a whole number from 1 to ${ceiling}.`);
  return value;
}

function piece(value: unknown, at: number): PlanPiece {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v))
    throw new PlanError('invalid_plan', `piece ${at} is not an object.`);
  // §1: no recursive sub-orchestration: a piece never carries a plan of its own.
  if ('pieces' in v || 'plan' in v) throw new PlanError('invalid_plan_dag', `piece ${at} holds a nested plan.`);
  if (Object.keys(v).some((k) => !PIECE_KEYS.has(k)))
    throw new PlanError('invalid_plan', `piece ${at} takes id, goal, dependsOn, items and domain.`);
  if (typeof v.id !== 'string' || !ID.test(v.id)) throw new PlanError('invalid_plan', `piece ${at} has no valid id.`);
  if (!isText(v.goal, 2000)) throw new PlanError('invalid_plan', `${v.id} has no goal.`);
  if (!isList(v.dependsOn)) throw new PlanError('invalid_plan', `${v.id}: dependsOn is a list of piece ids.`);
  if (!isList(v.items)) throw new PlanError('invalid_plan', `${v.id}: items is a list of item keys.`);
  if (!isText(v.domain, 100)) throw new PlanError('invalid_plan', `${v.id} has no domain.`);
  return {
    id: v.id,
    goal: v.goal as string,
    dependsOn: [...v.dependsOn],
    items: [...v.items],
    domain: v.domain as string,
  };
}

/**
 * The plan, checked against the limits (defaults when not given). The depth of a piece is the number of dependencies
 * in its longest chain: a piece with none is at depth 0, so five pieces in a chain are four deep.
 */
export function validatePlan(value: unknown, limits: PlanLimits = {}): Plan {
  const maxChunks = limit('maxChunksPerRun', limits.maxChunksPerRun);
  const maxDepth = limit('maxDependencyDepth', limits.maxDependencyDepth);
  const v = value as Record<string, unknown> | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => k !== 'pieces' && k !== 'allowPartial')
  )
    throw new PlanError('invalid_plan', 'A plan takes pieces and allowPartial.');
  if (v.allowPartial !== undefined && typeof v.allowPartial !== 'boolean')
    throw new PlanError('invalid_plan', 'allowPartial is true or false.');
  if (!Array.isArray(v.pieces) || !v.pieces.length)
    throw new PlanError('invalid_plan', 'A plan holds at least one piece.');
  const pieces = v.pieces.map(piece);
  if (pieces.length > maxChunks)
    throw new PlanError(
      'plan_chunk_limit_exceeded',
      `${pieces.length} pieces, at most ${maxChunks}: narrow the scope.`,
    );
  const byId = new Map<string, PlanPiece>();
  for (const p of pieces) {
    if (byId.has(p.id)) throw new PlanError('invalid_plan_dag', `${p.id} is in the plan twice.`);
    byId.set(p.id, p);
  }
  for (const p of pieces)
    for (const d of p.dependsOn)
      if (!byId.has(d)) throw new PlanError('invalid_plan_dag', `${p.id} depends on ${d}, not in the plan.`);
  // Depth by a walk that also finds cycles: a piece met again while its own chain is open is a cycle.
  const depth = new Map<string, number>();
  const open = new Set<string>();
  const walk = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    if (open.has(id)) throw new PlanError('invalid_plan_dag', `${id} depends on itself through its dependencies.`);
    open.add(id);
    const d = Math.max(-1, ...byId.get(id)!.dependsOn.map(walk)) + 1;
    open.delete(id);
    depth.set(id, d);
    return d;
  };
  for (const p of pieces)
    if (walk(p.id) > maxDepth)
      throw new PlanError(
        'plan_depth_limit_exceeded',
        `${p.id} is ${walk(p.id)} dependencies deep, at most ${maxDepth}.`,
      );
  return v.allowPartial ? { pieces, allowPartial: true } : { pieces };
}
