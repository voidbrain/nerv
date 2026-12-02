// B-188: a whole-solution `work_graph` answer at the scale the owner reported (~1.6 MB, 841 nodes), used by the join
// test (test/work-graph.test.ts) and the browser test (test/work-graph.browser.mjs) to prove the structured answer
// rides one tools reply instead of being dropped above the old ~31 KB cap. Neutral invented data; the reachability
// windows are what make a real answer this large (the coordinator sends mustFollow/mustPrecede per node).
const REPOS = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota'] as const;
const SNAPSHOT = '2026-12-02T06:38:22.710Z';
const pad = (n: number) => String(n).padStart(3, '0');
const repoOf = (i: number) => REPOS[Math.min(REPOS.length - 1, Math.floor(i / 94))]!;
const idOf = (i: number) => `${repoOf(i)}:F-${pad(i)}-T01`;
const source = (repo: string, file: string) => ({
  repo,
  file,
  commit: 'abc1234',
  url: `https://github.com/example/${repo}/blob/abc1234/${file}`,
});
/** A window of reachability ids around node i, the bytes a real whole-solution answer carries per node. */
const window = (i: number, count: number, dir: 1 | -1) =>
  Array.from({ length: count }, (_, k) => idOf(Math.max(0, Math.min(840, i + dir * (k + 1)))));

export const BIG_NODE_COUNT = 841;

/** The oversized structured answer: 841 nodes across nine repositories, with cross-repo edges kept. */
export function makeBigGraph() {
  const nodes = Array.from({ length: BIG_NODE_COUNT }, (_, i) => {
    const repo = repoOf(i);
    const done = i % 7 === 0;
    return {
      id: idOf(i),
      repo,
      stepId: `F-${pad(i)}-T01`,
      parent: `F-${pad(i)}`,
      kind: 'step',
      title: `Open work item ${pad(i)} in ${repo} with a neutral descriptive title`,
      lane: i % 3 === 0 ? 'owner' : 'agent',
      runner: i % 3 === 0 ? 'owner' : 'agent',
      areas: ['api', 'ui'],
      ownerKind: i % 3 === 0 ? 'procedure' : null,
      remainingHours: done ? 0 : 2,
      agentHours: 2,
      ownerHours: i % 3 === 0 ? 0.5 : null,
      estimate: 2,
      estimateMissing: false,
      actualHours: done ? 1.5 : null,
      status: done ? 'closed' : 'planned',
      state: done ? 'done' : i % 5 === 0 ? 'locked' : 'available',
      source: source(repo, `docs/work/tasks/F-${pad(i)}-T01.json`),
      slack: done ? null : 0,
      onCriticalPath: !done && i % 11 === 0,
      dependsOn: i > 0 ? [idOf(i - 1)] : [],
      unlocks: i < BIG_NODE_COUNT - 1 ? [idOf(i + 1)] : [],
      mustFollow: window(i, 36, -1),
      mustPrecede: window(i, 36, 1),
    };
  });
  // A chain through the nodes: intra-repo within each block and cross-repo at the block boundaries, so the answer
  // carries the cross-repo edges a per-repo filter would drop.
  const edges: { from: string; to: string; crossRepo: boolean }[] = [];
  for (let i = 1; i < BIG_NODE_COUNT; i++) {
    edges.push({ from: idOf(i - 1), to: idOf(i), crossRepo: idOf(i - 1).split(':')[0] !== idOf(i).split(':')[0] });
  }
  return {
    version: 1,
    snapshot: SNAPSHOT,
    unknown: [],
    nodes,
    edges,
    criticalPath: nodes.filter((n) => n.onCriticalPath).map((n) => n.id),
    totalHours: 120,
    partial: false,
    gaps: { recordsWithoutSteps: [], missingEstimate: [], danglingPrerequisites: [], brokenChains: [] },
    problems: [],
    facets: { repos: [...REPOS], lanes: ['agent', 'owner'], areas: ['api', 'ui'] },
    goal: null,
  };
}
