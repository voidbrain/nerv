import { STEP_CATEGORIES, type StepCategory, type WorkGraphNode, type WorkGraphNodeState } from './live-index.ts';
import { PROJECT_COLOURS, type ProjectChartTone } from './workshop-cards.ts';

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
export type StepCategoryKey = StepCategory | 'none';
export type MacroAreaId = 'ui-bricks' | 'ops-security' | 'domain-hardware' | 'index-planning' | 'agents-models';
export type MacroAreaKey = MacroAreaId | 'unmapped';

/** F-184-T06: step categories directly from the harness/coordinator (`none` when unset). */
export const STEP_CATEGORY_KEYS: readonly StepCategoryKey[] = [...STEP_CATEGORIES, 'none'];

/** The i18n words for the step categories (the Summary's charts, F-164-T22's card icons and legend). */
export interface StepCategoryDictionary {
  liChartCatCode: string;
  liChartCatDocs: string;
  liChartCatResearch: string;
  liChartCatEvaluation: string;
  liChartCatOwnerCheck: string;
  liChartCatNightRun: string;
  liChartCatPurchase: string;
  liChartCatHardware: string;
  liChartCatNone: string;
}

/** One dictionary of step category words from the active i18n bundle. */
export function stepCategoryWords(t: StepCategoryDictionary): Record<StepCategoryKey, string> {
  return {
    code: t.liChartCatCode,
    docs: t.liChartCatDocs,
    research: t.liChartCatResearch,
    evaluation: t.liChartCatEvaluation,
    'owner-check': t.liChartCatOwnerCheck,
    'night-run': t.liChartCatNightRun,
    purchase: t.liChartCatPurchase,
    hardware: t.liChartCatHardware,
    none: t.liChartCatNone,
  };
}
/** F-198-T01: the i18n words for the macro-areas, in full (the Summary, the filter) and short (a card's tag). */
export interface MacroAreaDictionary {
  liChartMacroUi: string;
  liChartMacroOps: string;
  liChartMacroDomain: string;
  liChartMacroIndex: string;
  liChartMacroAgents: string;
  liChartMacroUnmapped: string;
  wgMacroShortUi: string;
  wgMacroShortOps: string;
  wgMacroShortDomain: string;
  wgMacroShortIndex: string;
  wgMacroShortAgents: string;
}

/** F-198-T01: each macro-area's words; a step with none gets no tag, so its short word is empty. */
export function macroAreaWords(t: MacroAreaDictionary): Record<MacroAreaKey, { full: string; short: string }> {
  return {
    'ui-bricks': { full: t.liChartMacroUi, short: t.wgMacroShortUi },
    'ops-security': { full: t.liChartMacroOps, short: t.wgMacroShortOps },
    'domain-hardware': { full: t.liChartMacroDomain, short: t.wgMacroShortDomain },
    'index-planning': { full: t.liChartMacroIndex, short: t.wgMacroShortIndex },
    'agents-models': { full: t.liChartMacroAgents, short: t.wgMacroShortAgents },
    unmapped: { full: t.liChartMacroUnmapped, short: '' },
  };
}

export const MACRO_AREAS: readonly MacroAreaKey[] = [
  'ui-bricks',
  'ops-security',
  'domain-hardware',
  'index-planning',
  'agents-models',
  'unmapped',
];

export const STEP_CATEGORY_TONE: Record<StepCategoryKey, ProjectChartTone> = {
  code: 'blue',
  docs: 'info',
  research: 'violet',
  evaluation: 'orange',
  'owner-check': 'warn',
  'night-run': 'ok',
  purchase: 'danger',
  hardware: 'ok',
  none: 'info',
};

/** F-164-T80: a category's theme token: the one PROJECT_COLOURS pairs with its chart tone, so both draw one colour. */
export function stepCategoryToken(category: StepCategoryKey): string {
  const tone = STEP_CATEGORY_TONE[category];
  return Object.values(PROJECT_COLOURS).find((p) => p.tone === tone)?.token ?? '--muted';
}

export const MACRO_AREA_TONE: Record<MacroAreaKey, ProjectChartTone> = {
  'ui-bricks': 'violet',
  'ops-security': 'danger',
  'domain-hardware': 'ok',
  'index-planning': 'orange',
  'agents-models': 'blue',
  unmapped: 'info',
};

export interface SummaryChartsData {
  donut: { key: string; value: number }[];
  repos: string[];
  bars: { key: string; values: number[] }[];
}

/**
 * Summary chart figures switched by metric (`steps` count or `hours` remaining) and breakdown
 * (`status`, `category` = harness step category, or `area` = coordinator's solution macro-areas).
 */
/**
 * F-166-T29: a step's hours in a chart: what is left of an open step; with the history (Show done), what a done step
 * took, its actual hours, else its estimate; without it a done step weighs nothing.
 */
function chartHours(n: WorkGraphNode, history: boolean): number {
  if (n.state !== 'done') return n.remainingHours ?? 0;
  return history ? (n.actualHours ?? n.agentHours ?? 0) : 0;
}

export function summaryCharts(
  nodes: readonly WorkGraphNode[],
  options: { metric: ChartMetric; breakdown: ChartBreakdown; history?: boolean },
): SummaryChartsData {
  const { metric, breakdown } = options;
  const history = options.history ?? false;
  if (metric === 'steps' && breakdown === 'status') {
    const base = liveIndexCharts(nodes);
    return {
      donut: base.records.map((r) => ({ key: r.state, value: r.value })),
      repos: base.repos,
      bars: base.steps.map((s) => ({ key: s.state, values: s.values })),
    };
  }
  const knownOrder: readonly string[] =
    breakdown === 'status' ? STATES : breakdown === 'category' ? STEP_CATEGORY_KEYS : MACRO_AREAS;
  const keyOf = (n: WorkGraphNode): string =>
    breakdown === 'status' ? n.state : breakdown === 'category' ? (n.category ?? 'none') : (n.macroArea ?? 'unmapped');

  const totals = new Map<string, number>();
  const perRepo = new Map<string, Map<string, number>>();
  for (const n of nodes) {
    if (n.kind !== 'step') continue;
    const weight = metric === 'hours' ? chartHours(n, history) : 1;
    if (weight <= 0) continue;
    const k = keyOf(n);
    totals.set(k, (totals.get(k) ?? 0) + weight);
    const repoMap = perRepo.get(n.repo) ?? new Map<string, number>();
    repoMap.set(k, (repoMap.get(k) ?? 0) + weight);
    perRepo.set(n.repo, repoMap);
  }
  const extraKeys = [...totals.keys()].filter((k) => !knownOrder.includes(k)).sort();
  const order = [...knownOrder, ...extraKeys];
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
 * With `breakdown: 'area'`, groups by the 5 shared macro-areas first (`solution → macro-area → project → area → record`).
 */
export function hoursLeftTree(
  nodes: readonly WorkGraphNode[],
  names: {
    solution: string;
    project: (repo: string) => string;
    area: (repo: string, area: string) => string;
    tone?: (repo: string) => ProjectChartTone | undefined;
    macroArea?: (id: string) => string;
  },
  options: { metric?: ChartMetric; breakdown?: ChartBreakdown; history?: boolean } = {},
): HoursNode | null {
  const metric = options.metric ?? 'hours';
  const breakdown = options.breakdown ?? 'status';
  const history = options.history ?? false;
  if (breakdown === 'area') {
    // F-198-T02: macro-area › project › area › record.
    const byMacro = new Map<string, Map<string, Map<string, Map<string, number>>>>();
    for (const n of nodes) {
      if (n.state === 'done' && !history) continue;
      const weight = metric === 'hours' ? chartHours(n, history) : 1;
      if (weight <= 0) continue;
      const macro = n.macroArea ?? 'unmapped';
      const record = n.kind === 'record' ? n.id.slice(n.repo.length + 1) : (n.parent ?? n.id);
      const repos = byMacro.get(macro) ?? new Map<string, Map<string, Map<string, number>>>();
      const areas = repos.get(n.repo) ?? new Map<string, Map<string, number>>();
      const records = areas.get(n.area) ?? new Map<string, number>();
      records.set(record, (records.get(record) ?? 0) + weight);
      areas.set(n.area, records);
      repos.set(n.repo, areas);
      byMacro.set(macro, repos);
    }
    if (!byMacro.size) return null;
    const extraMacros = [...byMacro.keys()].filter((m) => !(MACRO_AREAS as readonly string[]).includes(m)).sort();
    const macroOrder = [...MACRO_AREAS, ...extraMacros];
    const round = (v: number) => (metric === 'hours' ? hundredths(v) : v);
    return {
      label: names.solution,
      children: macroOrder
        .filter((m) => byMacro.has(m))
        .map((macro) => ({
          label: names.macroArea ? names.macroArea(macro) : macro,
          tone: MACRO_AREA_TONE[macro as MacroAreaKey],
          children: [...byMacro.get(macro)!]
            .map(([repo, areas]) => ({
              label: names.project(repo),
              children: [...areas]
                .map(([area, records]) => ({
                  label: names.area(repo, area),
                  children: [...records].map(([label, v]) => ({ label, value: round(v) })).sort(byLabel),
                }))
                .sort(byLabel),
            }))
            .sort(byLabel),
        })),
    };
  }

  const hours = new Map<string, Map<string, Map<string, number>>>();
  for (const n of nodes) {
    if (n.state === 'done' && !history) continue;
    const weight = metric === 'hours' ? chartHours(n, history) : 1;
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
