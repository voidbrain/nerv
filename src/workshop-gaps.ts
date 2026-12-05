// F-166-T05: the Workshop's Summary tab lists the coordinator's gap review (`gap_review`, coordinator:F-033-T10):
// each gap's kind, where it is, the evidence and the proposal, with the repository that owns the fix. Plain TypeScript.

const REPO = /^[a-z][a-z0-9-]{0,39}$/;
const WHERE = /^[a-z][a-z0-9-]{0,39}(?::[A-Z]-\d{3,4}(?:-T\d{2,3})?)?$/;

export interface Gap {
  kind: string;
  /** A repository, a record or a step: `repo`, `repo:F-001` or `repo:F-001-T01`. */
  where: string;
  evidence: string;
  proposal: string;
  /** The repository that owns the fix. */
  repo: string;
}

export type LiveIndexGapsView =
  | { state: 'ready'; gaps: Gap[]; notServed: string[] }
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'failed'; reason: string };

const text = (v: unknown, max: number): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error('the index sent a malformed gap');
  return v.slice(0, max);
};

/** Parses a `gap_review` structured answer; refuses anything outside the contract shape. */
export function readGapAnswer(value: unknown): { gaps: Gap[]; notServed: string[] } {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || typeof a.version !== 'number' || !Array.isArray(a.gaps))
    throw new Error('not a gap_review answer');
  const notServed = Array.isArray(a.notServed) ? a.notServed : [];
  if (notServed.some((r) => typeof r !== 'string' || !REPO.test(r)))
    throw new Error('the index sent a malformed repository');
  const gaps = a.gaps.map((g: unknown): Gap => {
    const x = g as Record<string, unknown> | null;
    if (!x || typeof x.where !== 'string' || !WHERE.test(x.where)) throw new Error('the index sent a malformed gap');
    return {
      kind: text(x.kind, 120),
      where: x.where,
      evidence: text(x.evidence, 600),
      proposal: text(x.proposal, 600),
      repo: x.where.split(':')[0],
    };
  });
  return { gaps, notServed: notServed as string[] };
}
