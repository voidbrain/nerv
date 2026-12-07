/**
 * Browser-safe pure helpers for Gap review rows: project resolution, clickable record ID segments, and record refs.
 */

export interface GapRepoInfo {
  id: string;
  emoji?: string | null;
  label: string;
}

/** Resolves a gap row's project from `where` (case-insensitively against known repos) with fallback to `owner`. */
export function gapProject(
  gap: { where: string; owner: string | null },
  repos: readonly GapRepoInfo[],
): { id: string; emoji: string | null; label: string } {
  const findRepo = (raw: string | null | undefined): GapRepoInfo | undefined => {
    if (!raw) return undefined;
    const low = raw.toLowerCase();
    return repos.find((r) => r.id.toLowerCase() === low || r.label.toLowerCase() === low);
  };
  const prefix = /^([a-zA-Z][a-zA-Z0-9-]{0,39})(?::|\s|\/|$)/.exec(gap.where)?.[1] ?? '';
  const fromWhere = findRepo(prefix);
  if (fromWhere) return { id: fromWhere.id, emoji: fromWhere.emoji ?? null, label: fromWhere.label };
  const fromOwner = findRepo(gap.owner);
  if (fromOwner) return { id: fromOwner.id, emoji: fromOwner.emoji ?? null, label: fromOwner.label };
  const fallback = /^[a-z][a-z0-9-]{0,39}/.exec(gap.where)?.[0] || gap.owner || '';
  return { id: fallback, emoji: null, label: fallback };
}

const RECORD_ID_RE = /\b([BF]-\d{3}(?:-T\d{2})?)\b/g;

/** Splits text into plain spans and clickable record/step ID segments bound to `project`. */
export function gapRecordParts(text: string, project: string): { text: string; ref: string | null }[] {
  if (!project) return [{ text, ref: null }];
  const out: { text: string; ref: string | null }[] = [];
  let last = 0;
  for (const m of text.matchAll(RECORD_ID_RE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at), ref: null });
    out.push({ text: m[0], ref: `${project}:${m[1]}` });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), ref: null });
  return out.length ? out : [{ text, ref: null }];
}

/** Extracts the first record or step ref (`repo:F-001` or `repo:F-001-T01`) named by a gap row. */
export function gapRecordRef(
  gap: { where: string; proposal: string; evidence: string },
  project: string,
): string | null {
  const qualified = /([a-z][a-z0-9-]{0,39}):([BF]-\d{3}(?:-T\d{2})?)\b/i.exec(gap.where);
  if (qualified) return `${qualified[1]!.toLowerCase()}:${qualified[2]!.toUpperCase()}`;
  if (!project) return null;
  for (const source of [gap.where, gap.proposal, gap.evidence]) {
    const id = /\b([BF]-\d{3}(?:-T\d{2})?)\b/.exec(source)?.[1];
    if (id) return `${project}:${id}`;
  }
  return null;
}
