/**
 * F-164-T62: the Workshop's Project, Lane and Goal filters as type-to-search options. Each option carries its
 * description as the hint, which the search matches too: a project's icon and label, a goal's title. The empty value
 * ("all", or no goal) comes first. F-164-T86: areas are picked in the Areas panel, not here.
 */
export interface FilterOption {
  value: string;
  label: string;
  hint?: string;
}

export interface FilterSources {
  all: string;
  noGoal: string;
  facets: { repos: readonly string[]; lanes: readonly string[] };
  repos: readonly { id: string; emoji: string | null; label: string }[];
  goals: readonly { id: string; title: string }[];
}

const option = (value: string, hint?: string): FilterOption =>
  hint && hint !== value ? { value, label: value, hint } : { value, label: value };

export function filterOptions(s: FilterSources): Record<'repo' | 'lane' | 'goal', FilterOption[]> {
  const all = { value: '', label: s.all };
  const repo = (id: string) => {
    const r = s.repos.find((x) => x.id === id);
    return r ? [r.emoji, r.label].filter(Boolean).join(' ') : undefined;
  };
  return {
    repo: [all, ...s.facets.repos.map((id) => option(id, repo(id)))],
    lane: [all, ...s.facets.lanes.map((id) => option(id))],
    goal: [{ value: '', label: s.noGoal }, ...s.goals.map((g) => option(g.id, g.title))],
  };
}
