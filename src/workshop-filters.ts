/**
 * F-164-T62: the Workshop's Lane and Goal filters as type-to-search options. Each option carries its description as the
 * hint, which the search matches too: a goal's title. The empty value ("all", or no goal) comes first. F-164-T86: areas
 * are picked in the Areas panel; F-169-T15: projects by the search's project toggles, not here.
 */
export interface FilterOption {
  value: string;
  label: string;
  hint?: string;
}

export interface FilterSources {
  all: string;
  noGoal: string;
  lanes: readonly string[];
  goals: readonly { id: string; title: string }[];
}

const option = (value: string, hint?: string): FilterOption =>
  hint && hint !== value ? { value, label: value, hint } : { value, label: value };

export function filterOptions(s: FilterSources): Record<'lane' | 'goal', FilterOption[]> {
  const all = { value: '', label: s.all };
  return {
    lane: [all, ...s.lanes.map((id) => option(id))],
    goal: [{ value: '', label: s.noGoal }, ...s.goals.map((g) => option(g.id, g.title))],
  };
}
