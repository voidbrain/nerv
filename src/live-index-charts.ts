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

export type ChartMetric = 'steps' | 'hours';
export type ChartBreakdown = 'status' | 'category' | 'area';
export type JobCategoryId = 'bug' | 'feature' | 'owner' | 'other';
export type MacroAreaId = 'ui-bricks' | 'ops-security' | 'domain-hardware' | 'index-planning' | 'agents-models';

export const JOB_CATEGORIES: readonly JobCategoryId[] = ['feature', 'bug', 'owner', 'other'];
export const MACRO_AREAS: readonly MacroAreaId[] = [
  'ui-bricks',
  'ops-security',
  'domain-hardware',
  'index-planning',
  'agents-models',
];

export const JOB_CATEGORY_TONE: Record<JobCategoryId, ProjectChartTone> = {
  feature: 'blue',
  bug: 'danger',
  owner: 'warn',
  other: 'info',
};

export const MACRO_AREA_TONE: Record<MacroAreaId, ProjectChartTone> = {
  'ui-bricks': 'violet',
  'ops-security': 'danger',
  'domain-hardware': 'ok',
  'index-planning': 'orange',
  'agents-models': 'blue',
};

/** Classify a work graph step into a job category (owner check, bug fix, feature, or other). */
export function jobCategoryOf(node: WorkGraphNode): JobCategoryId {
  if (node.ownerKind !== null || node.lane === 'owner' || ((node.ownerHours ?? 0) > 0 && !(node.agentHours ?? 0))) {
    return 'owner';
  }
  const ref = node.parent ?? node.stepId;
  if (ref.startsWith('B-')) return 'bug';
  if (ref.startsWith('F-')) return 'feature';
  return 'other';
}

const MACRO_RULES: readonly [MacroAreaId, RegExp][] = [
  [
    'ui-bricks',
    /\b(ui|bricks|dashboard|migration|frontend|theme|design|component|catalog|catalogue|web|pwa|companion|phone|voice|chart|layout|token)\b/i,
  ],
  [
    'ops-security',
    /\b(security|ops|update|reliability|backup|ci|test|health|multi-node|deploy|infra|auth|maint|privacy|release|packag|docker|service|telemetry)\b/i,
  ],
  [
    'domain-hardware',
    /\b(fpv|drone|battery|batteries|grover|plant|probe|sensor|hardware|iot|hobo|map|travel|bando|openbando|cooking|pantry|assistant-skills|life|cad|print|build)\b/i,
  ],
  [
    'agents-models',
    /\b(agent|model|pilot|eval|gauntlet|llm|prompt|coding|skill|bench|scout|placement|misato|magi|memory|chat)\b/i,
  ],
  [
    'index-planning',
    /\b(workshop|planning|backlog|index|coordinator|harness|roadmap|queue|forecast|agenda|rules|doc|docs|audit|workflow|batch|graph|search|order|summary|gap)\b/i,
  ],
];

const REPO_MACRO_FALLBACK: Record<string, MacroAreaId> = {
  bricks: 'ui-bricks',
  grover: 'domain-hardware',
  fpvbuddy: 'domain-hardware',
  hobo: 'domain-hardware',
  openbando: 'domain-hardware',
  'gauntlet-protocol': 'agents-models',
  coordinator: 'index-planning',
  'project-harness': 'index-planning',
};

/** Map any repository's area ID into one of the five shared solution macro-areas. */
export function macroAreaOf(repo: string, area: string): MacroAreaId {
  const text = area.replace(/[-_/]+/g, ' ');
  for (const [id, pattern] of MACRO_RULES) {
    if (pattern.test(text)) return id;
  }
  return REPO_MACRO_FALLBACK[repo.toLowerCase()] ?? 'ops-security';
}

export interface SummaryChartsData {
  donut: { key: string; value: number }[];
  repos: string[];
  bars: { key: string; values: number[] }[];
}

/**
 * Summary chart figures switched by metric (`steps` count or `hours` remaining) and breakdown
 * (`status`, `category` = type of job, or `area` = 5 shared macro-areas).
 */
export function summaryCharts(
  nodes: readonly WorkGraphNode[],
  options: { metric: ChartMetric; breakdown: ChartBreakdown },
): SummaryChartsData {
  const { metric, breakdown } = options;
  if (metric === 'steps' && breakdown === 'status') {
    const base = liveIndexCharts(nodes);
    return {
      donut: base.records.map((r) => ({ key: r.state, value: r.value })),
      repos: base.repos,
      bars: base.steps.map((s) => ({ key: s.state, values: s.values })),
    };
  }
  const order: readonly string[] =
    breakdown === 'status' ? STATES : breakdown === 'category' ? JOB_CATEGORIES : MACRO_AREAS;
  const keyOf = (n: WorkGraphNode): string =>
    breakdown === 'status'
      ? n.state
      : breakdown === 'category'
        ? jobCategoryOf(n)
        : macroAreaOf(n.repo, n.area || 'misc');

  const totals = new Map<string, number>();
  const perRepo = new Map<string, Map<string, number>>();
  for (const n of nodes) {
    if (n.kind !== 'step') continue;
    const weight = metric === 'hours' ? (n.state === 'done' ? 0 : (n.remainingHours ?? 0)) : 1;
    if (weight <= 0) continue;
    const k = keyOf(n);
    totals.set(k, (totals.get(k) ?? 0) + weight);
    const repoMap = perRepo.get(n.repo) ?? new Map<string, number>();
    repoMap.set(k, (repoMap.get(k) ?? 0) + weight);
    perRepo.set(n.repo, repoMap);
  }
  const round = (v: number) => (metric === 'hours' ? hundredths(v) : v);
  const repos = [...perRepo.keys()].sort();
  return {
    donut: order.filter((k) => totals.has(k)).map((key) => ({ key, value: round(totals.get(key)!) })),
    repos,
    bars: order
      .filter((k) => repos.some((r) => perRepo.get(r)!.has(k)))
      .map((key) => ({
        key,
        values: repos.map((r) => round(perRepo.get(r)!.get(key) ?? 0)),
      })),
  };
}

/** A sunburst branch: its label, optional chart tone, and the value of a leaf (a branch's size is the sum of its leaves). */
export interface HoursNode {
  label: string;
  tone?: ProjectChartTone;
  value?: number;
  children?: HoursNode[];
}

const byLabel = (a: HoursNode, b: HoursNode) => a.label.localeCompare(b.label);
const hundredths = (h: number) => Math.round(h * 100) / 100;

/**
 * F-149-T04: remaining work as a tree for the sunburst.
 * Default (`metric: 'hours'`, `breakdown: 'status'`): solution → project → area → record, sized by hours left.
 * With `metric: 'steps'`, leaves are counted by open steps instead of hours.
 * With `breakdown: 'area'`, groups by the 5 shared macro-areas first (`solution → macro-area → repo area → record`).
 */
export function hoursLeftTree(
  nodes: readonly WorkGraphNode[],
  names: {
    solution: string;
    project: (repo: string) => string;
    area: (repo: string, area: string) => string;
    tone?: (repo: string) => ProjectChartTone | undefined;
    macroArea?: (id: MacroAreaId) => string;
  },
  options: { metric?: ChartMetric; breakdown?: ChartBreakdown } = {},
): HoursNode | null {
  const metric = options.metric ?? 'hours';
  const breakdown = options.breakdown ?? 'status';
  if (breakdown === 'area') {
    const byMacro = new Map<MacroAreaId, Map<string, Map<string, number>>>();
    for (const n of nodes) {
      if (n.state === 'done') continue;
      const weight = metric === 'hours' ? (n.remainingHours ?? 0) : 1;
      if (weight <= 0) continue;
      const macro = macroAreaOf(n.repo, n.area || 'misc');
      const areaKey = `${names.project(n.repo)} · ${names.area(n.repo, n.area)}`;
      const record = n.kind === 'record' ? n.id.slice(n.repo.length + 1) : (n.parent ?? n.id);
      const areas = byMacro.get(macro) ?? new Map<string, Map<string, number>>();
      const records = areas.get(areaKey) ?? new Map<string, number>();
      records.set(record, (records.get(record) ?? 0) + weight);
      areas.set(areaKey, records);
      byMacro.set(macro, areas);
    }
    if (!byMacro.size) return null;
    const round = (v: number) => (metric === 'hours' ? hundredths(v) : v);
    return {
      label: names.solution,
      children: MACRO_AREAS.filter((m) => byMacro.has(m)).map((macro) => ({
        label: names.macroArea ? names.macroArea(macro) : macro,
        tone: MACRO_AREA_TONE[macro],
        children: [...byMacro.get(macro)!]
          .map(([areaLabel, records]) => ({
            label: areaLabel,
            children: [...records].map(([label, v]) => ({ label, value: round(v) })).sort(byLabel),
          }))
          .sort(byLabel),
      })),
    };
  }

  const hours = new Map<string, Map<string, Map<string, number>>>();
  for (const n of nodes) {
    if (n.state === 'done') continue;
    const weight = metric === 'hours' ? (n.remainingHours ?? 0) : 1;
    if (weight <= 0) continue;
    const record = n.kind === 'record' ? n.id.slice(n.repo.length + 1) : (n.parent ?? n.id);
    const areas = hours.get(n.repo) ?? new Map<string, Map<string, number>>();
    const records = areas.get(n.area) ?? new Map<string, number>();
    records.set(record, (records.get(record) ?? 0) + weight);
    areas.set(n.area, records);
    hours.set(n.repo, areas);
  }
  if (!hours.size) return null;
  const round = (v: number) => (metric === 'hours' ? hundredths(v) : v);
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
              children: [...records].map(([label, v]) => ({ label, value: round(v) })).sort(byLabel),
            }))
            .sort(byLabel),
        };
      })
      .sort(byLabel),
  };
}
