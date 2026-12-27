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

/** F-178-T10: a kind's face with its word, "🧑‍🔧 to do"; null for a kind without one. */
export function ownerFaceWord(kind: string | null, words: Parameters<typeof ownerKindWord>[1]): string | null {
  const word = ownerKindWord(kind, words);
  return word && `${ownerFace(kind)} ${word}`;
}

/** F-178-T12: what the River's marks take (🧱 Bricks:F-074-T01): the kind they draw, or only that the step is the owner's. */
export function ownerMark(s: { owner: boolean; ownerKind: string | null }): boolean | 'do' | 'decide' {
  if (!s.owner) return false;
  return s.ownerKind === 'procedure' ? 'do' : s.ownerKind === 'decision' ? 'decide' : true;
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

interface MarkWords {
  ownerTodo: string;
  ownerDecide: string;
  smAreaWaits: string;
  smAreaOwner: string;
}

/**
 * F-166-T41: what of these areas waits on the owner, one mark for each kind with its number ("waits on you: 1 to do");
 * the owner's session when no step names a kind.
 */
export function ownerMarks(
  nodes: Parameters<typeof ownerKindCounts>[0],
  areaRefs: readonly string[],
  t: MarkWords,
): { glyph: string; name: string }[] {
  const mark = (of: 'todo' | 'decide', kind: string, word: string) => {
    const n = areaRefs.reduce((sum, ref) => sum + ownerKindCounts(nodes, ref)[of], 0);
    return n ? [{ glyph: `${ownerFace(kind)} ${n}`, name: `${t.smAreaWaits} ${n} ${word}` }] : [];
  };
  const kinds = [...mark('todo', 'procedure', t.ownerTodo), ...mark('decide', 'decision', t.ownerDecide)];
  return kinds.length ? kinds : [{ glyph: ownerFace(null), name: t.smAreaOwner }];
}

/** The words of the marks shown, for the line under the table: a phone has no hover. */
export function ownerLegend(marks: readonly { glyph: string }[], t: MarkWords): string {
  const shown = new Set(marks.map((m) => m.glyph.split(' ')[0]));
  return [
    [ownerFace('procedure'), `${t.smAreaWaits} ${t.ownerTodo}`],
    [ownerFace('decision'), `${t.smAreaWaits} ${t.ownerDecide}`],
    [ownerFace(null), t.smAreaOwner],
  ]
    .filter(([face]) => shown.has(face))
    .map((entry) => entry.join(' '))
    .join(' · ');
}
