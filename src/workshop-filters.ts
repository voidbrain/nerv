/**
 * F-164-T62: the Workshop's Project, Lane, Area and Goal filters as type-to-search options. Each option carries its
 * description as the hint, which the search matches too: a project's icon and label, a goal's title. An area option
 * is named by the area's titles in the projects that have it, its ID only when none has one (B-234). The empty value
 * ("all", or no goal) comes first.
 */
export interface FilterOption {
  value: string;
  label: string;
  hint?: string;
}

export interface FilterSources {
  all: string;
  noGoal: string;
  facets: { repos: readonly string[]; lanes: readonly string[]; areas: readonly string[] };
  repos: readonly { id: string; emoji: string | null; label: string }[];
  areas: readonly { repo: string; id: string; title: string }[];
  goals: readonly { id: string; title: string }[];
}

const option = (value: string, hint?: string): FilterOption =>
  hint && hint !== value ? { value, label: value, hint } : { value, label: value };

export function filterOptions(s: FilterSources): Record<'repo' | 'lane' | 'area' | 'goal', FilterOption[]> {
  const all = { value: '', label: s.all };
  const repo = (id: string) => {
    const r = s.repos.find((x) => x.id === id);
    return r ? [r.emoji, r.label].filter(Boolean).join(' ') : undefined;
  };
  const area = (id: string) =>
    [...new Set(s.areas.filter((a) => a.id === id && a.title !== id).map((a) => a.title))].join(' · ') || undefined;
  return {
    repo: [all, ...s.facets.repos.map((id) => option(id, repo(id)))],
    lane: [all, ...s.facets.lanes.map((id) => option(id))],
    area: [all, ...s.facets.areas.map((id) => ({ value: id, label: area(id) ?? id }))],
    goal: [{ value: '', label: s.noGoal }, ...s.goals.map((g) => option(g.id, g.title))],
  };
}
