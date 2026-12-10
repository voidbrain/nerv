import { STEP_CATEGORIES, type StepCategory, type WorkGraphEdge } from './live-index.ts';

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

/** F-164-T60: the categories hidden from the Workshop's graph, as kept on this device; unknown values are dropped. */
export function readHiddenCategories(raw: string | null): StepCategory[] {
  try {
    const value: unknown = JSON.parse(raw ?? '[]');
    const known: readonly unknown[] = STEP_CATEGORIES;
    return Array.isArray(value) ? [...new Set(value.filter((c): c is StepCategory => known.includes(c)))] : [];
  } catch {
    return [];
  }
}

/**
 * F-164-T60: the lines between shown steps once `hidden` steps are taken out. A shown step that reaches another shown
 * step only through hidden ones gets one line to it, marked `bridged` (drawn dashed), unless a line already joins them.
 */
export function bridgeHidden(edges: readonly WorkGraphEdge[], hidden: ReadonlySet<string>): WorkGraphEdge[] {
  if (!hidden.size) return [...edges];
  const out = edges.filter((e) => !hidden.has(e.from) && !hidden.has(e.to));
  const joined = new Set(out.map((e) => `${e.from}>${e.to}`));
  const next = new Map<string, WorkGraphEdge[]>();
  for (const e of edges) next.set(e.from, [...(next.get(e.from) ?? []), e]);
  for (const start of new Set(edges.filter((e) => !hidden.has(e.from) && hidden.has(e.to)).map((e) => e.from))) {
    const seen = new Set<string>();
    const walk = (at: string, crossRepo: boolean) => {
      for (const e of next.get(at) ?? []) {
        const cross = crossRepo || e.crossRepo;
        if (!hidden.has(e.to)) {
          if (at !== start && !joined.has(`${start}>${e.to}`)) {
            joined.add(`${start}>${e.to}`);
            out.push({ from: start, to: e.to, crossRepo: cross, bridged: true });
          }
        } else if (!seen.has(e.to)) {
          seen.add(e.to);
          walk(e.to, cross);
        }
      }
    };
    walk(start, false);
  }
  return out;
}
