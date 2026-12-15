/**
 * F-178-T10 (owner 2026-12-11, "different icons for do and decide, wasnt this way with backlog md?"): an owner step's
 * face as BACKLOG.md draws it (docs/backlog/steps.md): 🧑‍🔧 a procedure to do, 🤔 a decision; 🧑 when the step
 * names no `ownerKind`. A face is always drawn beside its words, which say it to screen readers.
 */
import { toVerify } from './step-state.ts';

export function ownerFace(kind: string | null | undefined): string {
  return kind === 'procedure' ? '🧑‍🔧' : kind === 'decision' ? '🤔' : kind === 'both' ? '🧑‍🔧🤔' : '🧑';
}

/**
 * An owner step's kind in the page's words: to do, to decide, or both for an old `both` step; null for a kind
 * BACKLOG.md does not draw, so the caller keeps its own words.
 */
export function ownerKindWord(
  kind: string | null | undefined,
  words: { ownerTodo: string; ownerDecide: string; liBoth: string },
): string | null {
  return kind === 'procedure'
    ? words.ownerTodo
    : kind === 'decision'
      ? words.ownerDecide
      : kind === 'both'
        ? words.liBoth
        : null;
}

/**
 * The open owner steps of an area ("repo:area") by kind: a procedure counts to do, a decision to decide, an old
 * `both` step in each. Done steps and steps waiting for verification have nothing left for the owner.
 */
export function ownerKindCounts(
  nodes: readonly { repo: string; area: string; state: string; status?: string; ownerKind?: string | null }[],
  areaRef: string,
): { todo: number; decide: number } {
  const counts = { todo: 0, decide: 0 };
  for (const n of nodes) {
    if (`${n.repo}:${n.area}` !== areaRef || n.state === 'done' || toVerify(n)) continue;
    if (n.ownerKind === 'procedure' || n.ownerKind === 'both') counts.todo++;
    if (n.ownerKind === 'decision' || n.ownerKind === 'both') counts.decide++;
  }
  return counts;
}
