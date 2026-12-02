import type { WorkGraphNode, WorkGraphNodeState } from './live-index.ts';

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
