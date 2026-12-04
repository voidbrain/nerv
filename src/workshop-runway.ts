/**
 * F-164-T31: the Workshop's runway panel, pure parts. The coordinator serves the agent runway per repository
 * (`runway`, coordinator:F-033-T08) and the block each work_graph node reaches; NERV reads them in their contract shape.
 * No framework, no I/O.
 */

export type BlockKind = 'owner' | 'unknown' | 'unavailable' | 'cycle' | 'record-blocked';

/** The first block a step's chain of prerequisites reaches, and what it is (a step, a record or a missing target). */
export interface StepBlock {
  kind: BlockKind;
  id: string;
}

export interface RepoRunway {
  repo: string;
  /** Agent hours that can run before work reaches a block; at least this when some steps are not estimated. */
  agentHours: number;
  atLeast: boolean;
  unestimated: string[];
  blocks: StepBlock[];
  /** The owner's hours that unblock the next layer. */
  unblockOwnerHours: number;
}

export interface RunwayAnswer {
  runway: RepoRunway[];
  nothingToDo: { repo: string; why: string }[];
  /** Repositories the index could not read. */
  unknown: { repo: string; reason: string }[];
}

export type LiveIndexRunwayView =
  | ({ state: 'ready' } & RunwayAnswer)
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'failed'; reason: string };

const KINDS: readonly string[] = ['owner', 'unknown', 'unavailable', 'cycle', 'record-blocked'];
const REPO = /^[a-z][a-z0-9-]*$/;
const hours = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Record<string, unknown>[]) : [];

/** A block in its contract shape; anything else (an older index, a kind this NERV does not know) reads as none. */
export function readStepBlock(value: unknown): StepBlock | null {
  const b = value as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || typeof b.kind !== 'string' || !KINDS.includes(b.kind)) return null;
  if (typeof b.id !== 'string' || !b.id) return null;
  return { kind: b.kind as BlockKind, id: b.id.slice(0, 200) };
}

/** A `runway` answer read in its contract shape. */
export function readRunwayAnswer(value: unknown): RunwayAnswer {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || !Array.isArray(a.runway)) throw new Error('the live index sent no runway');
  const runway = a.runway.slice(0, 100).map((raw) => {
    const r = raw as Record<string, unknown> | null;
    if (!r || typeof r.repo !== 'string' || !REPO.test(r.repo))
      throw new Error('the live index sent a malformed runway');
    return {
      repo: r.repo,
      agentHours: hours(r.agentHours),
      atLeast: r.atLeast === true,
      unestimated: (Array.isArray(r.unestimated) ? r.unestimated : [])
        .filter((x): x is string => typeof x === 'string')
        .slice(0, 100)
        .map((x) => x.slice(0, 120)),
      blocks: (Array.isArray(r.blocks) ? r.blocks : [])
        .map(readStepBlock)
        .filter((b): b is StepBlock => b !== null)
        .slice(0, 100),
      unblockOwnerHours: hours(r.unblockOwnerHours),
    };
  });
  return {
    runway,
    nothingToDo: list(a.nothingToDo)
      .slice(0, 100)
      .map((n) => ({ repo: str(n.repo, 60), why: str(n.why, 300) })),
    unknown: list(a.unknown)
      .slice(0, 100)
      .map((u) => ({ repo: str(u.repo, 60), reason: str(u.message ?? u.reason, 300) })),
  };
}
