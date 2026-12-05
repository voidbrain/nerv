// F-166-T05: the Summary tab's Gap review: the coordinator's `gap_review` proposals (coordinator:F-033-T10), each with
// its kind, where, evidence and proposal, and the repository that would own the fix, which the proposal names first
// ("beta: estimate F-001-T02"). F-166-T17: each carries a key from its kind, where and evidence, so the owner's Accept or
// Decline (src/gap-decisions.ts) holds while the evidence is unchanged. Plain TypeScript, no framework.
import { createHash } from 'node:crypto';

const OWNER = /^([a-z][a-z0-9-]{0,39}):\s/;

export interface Gap {
  kind: string;
  where: string;
  evidence: string;
  proposal: string;
  /** The repository the proposal names first; null when it names none. */
  owner: string | null;
  /** F-166-T17: 16 hex characters from the kind, where and evidence. */
  key: string;
  /** F-166-T17: the PR an accepted proposal's draft record opened. */
  pr?: string;
}

/** F-166-T17: a proposal's key: the same kind, place and evidence give the same key. */
export function gapKey(g: { kind: string; where: string; evidence: string }): string {
  return createHash('sha256')
    .update(JSON.stringify([g.kind, g.where, g.evidence]))
    .digest('hex')
    .slice(0, 16);
}

export type LiveIndexGapsView =
  | { state: 'ready'; gaps: Gap[]; notServed: string[] }
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'failed'; reason: string };

const text = (v: unknown): string => {
  if (typeof v !== 'string' || v.length > 2000) throw new Error('the index sent a malformed gap');
  return v;
};

/** Parses a `gap_review` structured answer; refuses anything outside the contract shape. */
export function readGapAnswer(value: unknown): { gaps: Gap[]; notServed: string[] } {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || typeof a.version !== 'number' || !Array.isArray(a.gaps))
    throw new Error('not a gap_review answer');
  const gaps = a.gaps.map((g: unknown): Gap => {
    const x = (g ?? {}) as Record<string, unknown>;
    const proposal = text(x.proposal);
    const at = { kind: text(x.kind), where: text(x.where), evidence: text(x.evidence) };
    return { ...at, proposal, owner: OWNER.exec(proposal)?.[1] ?? null, key: gapKey(at) };
  });
  return { gaps, notServed: (Array.isArray(a.notServed) ? a.notServed : []).map(text) };
}
