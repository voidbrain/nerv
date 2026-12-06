import type { WorkGraphNode, WorkGraphNodeState } from './live-index.ts';
import type { ProjectChartTone } from './workshop-cards.ts';

/** The order states take in every chart, so colours and table rows stay stable between reads. */
const STATES: readonly WorkGraphNodeState[] = ['available', 'blocked', 'locked', 'done'];

/** A record with steps in several states shows the first of these it has. */
const OPEN_FIRST: readonly WorkGraphNodeState[] = ['blocked', 'available', 'locked'];

export interface LiveIndexCharts {
  /** Records by state: a record node keeps its own; a record with steps is blocked, available or locked by its steps, done when all are. */
  records: { state: WorkGraphNodeState; value: number }[];
  /** Repositories, sorted, that have steps in the graph. */
  repos: string[];
  /** Steps per repository by state: one value per entry of `repos`, only states that occur. */
  steps: { state: WorkGraphNodeState; values: number[] }[];
}

/** F-149-T01: the figures the live index card charts, from the coordinator's `work_graph` nodes. */
export function liveIndexCharts(nodes: readonly WorkGraphNode[]): LiveIndexCharts {
  const recordStates = new Map<string, Set<WorkGraphNodeState>>();
  const stepCounts = new Map<string, Map<WorkGraphNodeState, number>>();
  for (const n of nodes) {
    const key = n.kind === 'record' ? n.id : `${n.repo}:${n.parent ?? n.id}`;
    const seen = recordStates.get(key) ?? new Set<WorkGraphNodeState>();
    seen.add(n.state);
    recordStates.set(key, seen);
    if (n.kind !== 'step') continue;
    const perRepo = stepCounts.get(n.repo) ?? new Map<WorkGraphNodeState, number>();
    perRepo.set(n.state, (perRepo.get(n.state) ?? 0) + 1);
    stepCounts.set(n.repo, perRepo);
  }
  const recordCount = new Map<WorkGraphNodeState, number>();
  for (const seen of recordStates.values()) {
    const state = OPEN_FIRST.find((s) => seen.has(s)) ?? 'done';
    recordCount.set(state, (recordCount.get(state) ?? 0) + 1);
  }
  const repos = [...stepCounts.keys()].sort();
  return {
    records: STATES.filter((s) => recordCount.has(s)).map((state) => ({ state, value: recordCount.get(state)! })),
    repos,
    steps: STATES.filter((s) => repos.some((r) => stepCounts.get(r)!.has(s))).map((state) => ({
      state,
      values: repos.map((r) => stepCounts.get(r)!.get(state) ?? 0),
    })),
  };
}

/** A sunburst branch: its label, optional chart tone, and the hours of a leaf (a branch's size is the sum of its leaves). */
export interface HoursNode {
  label: string;
  tone?: ProjectChartTone;
  value?: number;
  children?: HoursNode[];
}

const byLabel = (a: HoursNode, b: HoursNode) => a.label.localeCompare(b.label);
const hundredths = (h: number) => Math.round(h * 100) / 100;

/**
 * F-149-T04: hours left as a tree for the sunburst: solution → project → area → record, each record sized by the
 * hours left on its open steps (a record without steps by its own). Done work and records with no hours left are not
 * drawn; null when nothing is left.
 */
export function hoursLeftTree(
  nodes: readonly WorkGraphNode[],
  names: {
    solution: string;
    project: (repo: string) => string;
    area: (repo: string, area: string) => string;
    tone?: (repo: string) => ProjectChartTone | undefined;
  },
): HoursNode | null {
  const hours = new Map<string, Map<string, Map<string, number>>>();
  for (const n of nodes) {
    if (n.state === 'done' || !n.remainingHours) continue;
    const record = n.kind === 'record' ? n.id.slice(n.repo.length + 1) : (n.parent ?? n.id);
    const areas = hours.get(n.repo) ?? new Map<string, Map<string, number>>();
    const records = areas.get(n.area) ?? new Map<string, number>();
    records.set(record, (records.get(record) ?? 0) + n.remainingHours);
    areas.set(n.area, records);
    hours.set(n.repo, areas);
  }
  if (!hours.size) return null;
  return {
    label: names.solution,
    children: [...hours]
      .map(([repo, areas]) => {
        const tone = names.tone?.(repo);
        return {
          label: names.project(repo),
          ...(tone ? { tone } : {}),
          children: [...areas]
            .map(([area, records]) => ({
              label: names.area(repo, area),
              children: [...records].map(([label, h]) => ({ label, value: hundredths(h) })).sort(byLabel),
            }))
            .sort(byLabel),
        };
      })
      .sort(byLabel),
  };
}
