import type { WorkGraphNode, WorkGraphNodeState } from './live-index.ts';

export function liveIndexCharts(_nodes: readonly WorkGraphNode[]): {
  records: { state: WorkGraphNodeState; value: number }[];
  repos: string[];
  steps: { state: WorkGraphNodeState; values: number[] }[];
} {
  return { records: [], repos: [], steps: [] };
}
