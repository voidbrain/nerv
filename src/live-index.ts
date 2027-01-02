/**
 * F-147: the coordinator's live index (every project's backlog, rebuilt from git) on NERV's dashboard. It is read
 * through NERV's MCP registry like any server: registered as `coordinator`, its read tools granted as reads (Green),
 * called by the tools process only while the grant's fingerprint holds. Each read asks the index; F-196-T01: NERV keeps
 * the last good answer of each read and serves it marked stale when a read fails (src/live-index-cache.ts).
 * The interface is the "Live index contract" (version 1) in the coordinator's docs/SOLUTION.md. This file is the
 * answer's shape and reading, shared by the service and the card; the service's read is `readLiveIndex` (runtime-tools).
 */
import { realHours, type RealHours } from './real-hours.ts';
import { claimOf, type StepClaim } from './step-claim.ts';
import { forSession, OWNER_CATEGORIES, STEP_CATEGORIES } from './step-category.ts';
import { readTier, type StepTier } from './step-tier.ts';
import { readRepoNames, type RepoName } from './workshop-cards.ts';
import { readStepBlock, type StepBlock } from './workshop-runway.ts';

const VERSION = 1;

export type LiveIndexView =
  | {
      state: 'ready';
      /** The index's own screen. */
      screen: string;
      /** The oldest read time of the repositories in the index (ISO), or null before the first. */
      snapshot: string | null;
      /** Repositories the index could not read: their work is unknown, never none. */
      unknown: { repo: string; reason: string }[];
    }
  | { state: 'not-set-up'; commands: string[] }
  /** F-159: the module is off: nothing is asked of the index, and the card hides. */
  | { state: 'off' }
  | { state: 'offline'; screen: string; reason: string }
  | { state: 'failed'; reason: string };

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const link = (v: unknown) => (typeof v === 'string' && /^https:\/\/github\.com\/[^\s"<>]+$/.test(v) ? v : null);

/** One answer of the index, checked against the contract: its version, snapshot and unknown repositories. */
export function readLiveIndexAnswer(value: unknown): {
  snapshot: string | null;
  unknown: { repo: string; reason: string }[];
} {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || typeof a.version !== 'number') throw new Error('not a live index answer');
  if (a.version !== VERSION)
    throw new Error(`the index answers contract version ${a.version}; this NERV reads version ${VERSION}`);
  return {
    snapshot: typeof a.snapshot === 'string' && !Number.isNaN(Date.parse(a.snapshot)) ? a.snapshot : null,
    unknown: (Array.isArray(a.unknown) ? (a.unknown as Record<string, unknown>[]) : []).map((u) => ({
      repo: text(u?.repo, 60),
      reason: text(u?.message ?? u?.reason, 300),
    })),
  };
}

/** Whole minutes since the snapshot; null without one. */
export function liveIndexAgeMinutes(snapshot: string | null, now: number): number | null {
  if (!snapshot) return null;
  return Math.max(0, Math.floor((now - Date.parse(snapshot)) / 60_000));
}

export type WorkGraphNodeState = 'done' | 'available' | 'locked' | 'blocked';

export type StepCategory = (typeof STEP_CATEGORIES)[number];
export { OWNER_CATEGORIES, STEP_CATEGORIES };
export type { StepClaim };

/** The owner's step: an owner kind, an owner category (owner-check, purchase, hardware), owner lane, or owner-only hours. */
export function isOwnersStep(n: {
  ownerKind?: string | null;
  category?: string | null;
  lane?: string | null;
  agentHours?: number | null;
  ownerHours?: number | null;
}): boolean {
  return (
    Boolean(n.ownerKind) ||
    (Boolean(n.category) && OWNER_CATEGORIES.has(n.category!)) ||
    n.lane === 'owner' ||
    ((n.agentHours ?? 0) === 0 && (n.ownerHours ?? 0) > 0)
  );
}

/**
 * F-164-T03: an agent can start it now: as the coordinator says, else available and not the owner's. F-185-T69: never
 * a step only a session does (`worker` "session", project-harness:F-174-T12), whatever the index says of it.
 */
export function agentCanStart(
  n: Pick<WorkGraphNode, 'agentReady' | 'state' | 'ownerKind' | 'category'> & Pick<Partial<WorkGraphNode>, 'worker'>,
): boolean {
  if (forSession(n)) return false;
  return n.agentReady ?? (n.state === 'available' && !isOwnersStep(n));
}

/** B-265: a claim counts while its lease has not expired (a claim with no expiry always counts). */
export function liveClaim(claim: StepClaim | null, now: Date): boolean {
  return !!claim && (claim.expires === null || Date.parse(claim.expires) > now.getTime());
}

/** F-164-T03: someone is on it: a NERV coding job runs it ("repo:STEP" ids), a live claim, or an open PR. */
export function inProgress(
  n: Pick<WorkGraphNode, 'id' | 'claim' | 'prs'>,
  running: ReadonlySet<string>,
  now: Date = new Date(),
): boolean {
  return running.has(n.id) || liveClaim(n.claim, now) || n.prs.some((p) => p.state === 'open');
}

/** Step IDs ("repo:STEP") currently being run by an active coding job. */
export function runningStepIds(
  jobs: readonly { state: string; repoId: string; stepId?: string | null }[],
): Set<string> {
  return new Set(jobs.filter((j) => j.state === 'running' && j.stepId).map((j) => `${j.repoId}:${j.stepId}`));
}

/** An owner step's text to paste: each code span of its task JSON's acceptance, once, in order. */
export function pasteTexts(json: string): string[] {
  let acceptance: unknown;
  try {
    acceptance = (JSON.parse(json) as { acceptance?: unknown }).acceptance;
  } catch {
    return [];
  }
  if (!Array.isArray(acceptance)) return [];
  const spans = acceptance
    .filter((a): a is string => typeof a === 'string')
    .flatMap((a) => [...a.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!.trim()))
    .filter((t) => t && t.length <= 400);
  return [...new Set(spans)].slice(0, 10);
}

export interface WorkGraphNode extends RealHours {
  id: string;
  repo: string;
  stepId: string;
  parent: string | null;
  kind: 'step' | 'record';
  title: string;
  lane: string;
  runner: string | null;
  areas: string[];
  /** F-035 (coordinator): the first area tag, misc when untagged, and its place in the solution area order. */
  area: string;
  /** F-184-T06 (coordinator:F-038-T01): the solution macro-area its first area maps to; null when unmapped or from an older index. */
  macroArea?: string | null;
  areaRank: number | null;
  /** F-035-T06 (coordinator): pinned in the Now lane, and the node's place: Now, then area by area, then the rest. */
  pinned: boolean;
  /** F-164-T31 (coordinator:F-033-T08): the first block the step's chain reaches; null when none or not sent. */
  block: StepBlock | null;
  placement: number | null;
  ownerKind: string | null;
  remainingHours: number | null;
  agentHours: number | null;
  ownerHours: number | null;
  estimate: number | null;
  estimateMissing: boolean;
  status: string;
  state: WorkGraphNodeState;
  source: { repo: string; file: string | null; commit: string | null; url: string | null };
  slack: number | null;
  /** F-164-T35 (coordinator:F-033-T12): unfinished hours on the longest chain of prerequisites; at least, when one has no estimate. */
  earliestStart: number | null;
  earliestStartAtLeast: boolean;
  /** F-164-T66 (coordinator:F-033-T28): the day the step first read implemented and closed; null when unknown. */
  implementedOn: string | null;
  closedOn: string | null;
  /** F-164-T71 (coordinator:F-033-T15): the day a calendar wait ends; null when the step has none. */
  notBefore: string | null;
  /** F-164-T29 (coordinator:F-033-T13): the PRs the step or record lists; none from an older index. */
  prs: { number: number; state: string | null; ci: string | null }[];
  /** F-164-T03 (coordinator:F-033-T30): the step's kind of work (project-harness F-127); null when unset or unknown. */
  category: StepCategory | null;
  /** F-185-T25: the model tier written with the step; null when it has none, absent from an older index. */
  tier?: StepTier | null;
  /** F-185-T69 (project-harness:F-174-T12): "session" when only a session does the step, never a queue; absent from an older index. */
  worker?: 'session' | null;
  /** F-164-T03: an agent can start it now, as the coordinator says; null from an older index (see agentCanStart). */
  agentReady: boolean | null;
  /** F-164-T03: the active claim on the step, from the project's claims branch; null when none. */
  claim: StepClaim | null;
  onCriticalPath: boolean;
  dependsOn: string[];
  unlocks: string[];
  mustFollow: string[];
  mustPrecede: string[];
}

export interface WorkGraphEdge {
  from: string;
  to: string;
  crossRepo: boolean;
  /** F-164-T60: a line the Workshop draws through hidden steps (dashed); never from the index. */
  bridged?: boolean;
  /** F-214-T02 (coordinator:B-030-T02): on a part's page, whether the prerequisite is done, and then its title. */
  met?: boolean;
  title?: string;
}

export interface WorkGraphProblem {
  kind: string;
  repo?: string;
  from?: string;
  target?: string;
  nodes?: string[];
  message: string;
}

export interface WorkGraphGaps {
  recordsWithoutSteps: string[];
  missingEstimate: string[];
  danglingPrerequisites: { from: string; target: string }[];
  brokenChains: { from: string; target: string; reason: string }[];
}

export interface WorkGraphGoal {
  target: string;
  title: string;
  openSteps: string[];
  agentHours: number;
  ownerHours: number;
  criticalPathHours: number;
  criticalPath: string[];
  partial: boolean;
}

export interface WorkGraphData {
  nodes: WorkGraphNode[];
  edges: WorkGraphEdge[];
  criticalPath: string[];
  totalHours: number;
  partial: boolean;
  gaps: WorkGraphGaps;
  problems: WorkGraphProblem[];
  facets: { repos: string[]; lanes: string[]; areas: string[] };
  goal: WorkGraphGoal | null;
  /** F-164-T34 (coordinator:F-033-T11): each repository's icon and label; none from an older index. */
  repos: RepoName[];
  /** F-164-T31: problems the index found in a repository's files (the old page's Source problems). */
  sourceProblems: { repo: string; message: string }[];
  /** F-200-T01 (coordinator:F-033-T34): each unarchived record of the answered repositories; none from an older index. */
  records: WorkGraphRecord[];
}

/** F-200-T01: a record as work_graph serves it, with how many of its steps are implemented, verified or closed. */
export interface WorkGraphRecord {
  id: string;
  repo: string;
  recordId: string;
  title: string;
  kind: 'B' | 'F';
  priority: string | null;
  status: string;
  steps: number;
  stepsDone: number;
}

const RECORD_REF = /^[a-z][a-z0-9-]{0,39}:[BF]-\d{3}$/;
const count = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 0);

function readRecords(raw: unknown): WorkGraphRecord[] {
  return (Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [])
    .filter((r) => r && typeof r.id === 'string' && RECORD_REF.test(r.id) && r.id === `${r.repo}:${r.recordId}`)
    .slice(0, 2000)
    .map((r) => ({
      id: r.id as string,
      repo: r.repo as string,
      recordId: r.recordId as string,
      title: text(r.title, 300),
      kind: (r.recordId as string)[0] as 'B' | 'F',
      priority: typeof r.priority === 'string' && /^P[0-3]$/.test(r.priority) ? r.priority : null,
      status: text(r.status, 40),
      steps: count(r.steps),
      stepsDone: Math.min(count(r.stepsDone), count(r.steps)),
    }));
}

export interface LiveIndexGraphQuery {
  repo?: string;
  lane?: string;
  area?: string;
  target?: string;
}

export type LiveIndexGraphView =
  | {
      state: 'ready';
      screen: string;
      snapshot: string | null;
      unknown: { repo: string; reason: string }[];
      graph: WorkGraphData;
      /** F-214-T02: the part read: open or done steps, or all of them (also an index that does not serve parts). */
      part?: 'open' | 'done' | 'all';
    }
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'off' }
  | { state: 'offline'; screen: string; reason: string }
  | { state: 'failed'; reason: string };

const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strList = (v: unknown, max: number): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, max)) : [];
const nodeState = (v: unknown): WorkGraphNodeState =>
  v === 'done' || v === 'available' || v === 'locked' || v === 'blocked' ? v : 'locked';

/** F-160-T01: parses and validates a coordinator `work_graph` structured answer (contract version 1). */
/** A `YYYY-MM-DD` day, else null. */
const dayOrNull = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

export function readWorkGraphAnswer(value: unknown): {
  snapshot: string | null;
  unknown: { repo: string; reason: string }[];
} & WorkGraphData {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || typeof a.version !== 'number') throw new Error('not a work graph answer');
  if (a.version !== VERSION)
    throw new Error(`the index answers contract version ${a.version}; this NERV reads version ${VERSION}`);
  const rawNodes = Array.isArray(a.nodes) ? (a.nodes as Record<string, unknown>[]) : [];
  const rawEdges = Array.isArray(a.edges) ? (a.edges as Record<string, unknown>[]) : [];
  const rawProblems = Array.isArray(a.problems) ? (a.problems as Record<string, unknown>[]) : [];
  const rawGaps = (a.gaps && typeof a.gaps === 'object' ? a.gaps : {}) as Record<string, unknown>;
  const rawFacets = (a.facets && typeof a.facets === 'object' ? a.facets : {}) as Record<string, unknown>;
  const rawGoal = a.goal && typeof a.goal === 'object' ? (a.goal as Record<string, unknown>) : null;
  return {
    snapshot: typeof a.snapshot === 'string' && !Number.isNaN(Date.parse(a.snapshot)) ? a.snapshot : null,
    unknown: (Array.isArray(a.unknown) ? (a.unknown as Record<string, unknown>[]) : []).map((u) => ({
      repo: text(u?.repo, 60),
      reason: text(u?.message ?? u?.reason, 300),
    })),
    nodes: rawNodes
      .filter((n) => n && typeof n.id === 'string' && typeof n.repo === 'string')
      .map((n) => {
        const s = (n.source && typeof n.source === 'object' ? n.source : {}) as Record<string, unknown>;
        return {
          id: text(n.id, 120),
          repo: text(n.repo, 60),
          stepId: text(n.stepId ?? String(n.id).split(':')[1] ?? '', 40),
          parent: typeof n.parent === 'string' ? text(n.parent, 40) : null,
          kind: n.kind === 'record' ? 'record' : 'step',
          title: text(n.title, 300),
          lane: text(n.lane, 40) || 'agent',
          runner: typeof n.runner === 'string' ? text(n.runner, 40) : null,
          category: (STEP_CATEGORIES as readonly unknown[]).includes(n.category) ? (n.category as StepCategory) : null,
          tier: readTier(n.tier),
          worker: n.worker === 'session' ? 'session' : null,
          agentReady: typeof n.agentReady === 'boolean' ? n.agentReady : null,
          claim: claimOf(n.claim),
          areas: strList(n.areas, 40),
          area: text(n.area, 40) || 'misc',
          macroArea: typeof n.macroArea === 'string' && n.macroArea ? text(n.macroArea, 40) : null,
          areaRank: numOrNull(n.areaRank),
          pinned: n.pinned === true,
          block: readStepBlock(n.block),
          placement: numOrNull(n.placement),
          ownerKind: typeof n.ownerKind === 'string' ? text(n.ownerKind, 20) : null,
          remainingHours: numOrNull(n.remainingHours),
          agentHours: numOrNull(n.agentHours),
          ownerHours: numOrNull(n.ownerHours),
          estimate: numOrNull(n.estimate),
          estimateMissing: Boolean(n.estimateMissing),
          ...realHours(n),
          status: text(n.status, 40),
          state: nodeState(n.state),
          source: {
            repo: text(s.repo ?? n.repo, 60),
            file: typeof s.file === 'string' ? text(s.file, 200) : null,
            commit: typeof s.commit === 'string' ? text(s.commit, 64) : null,
            url: link(s.url),
          },
          slack: numOrNull(n.slack),
          earliestStart: numOrNull(n.earliestStart),
          earliestStartAtLeast: n.earliestStartAtLeast === true,
          implementedOn: dayOrNull(n.implementedOn),
          closedOn: dayOrNull(n.closedOn),
          notBefore: dayOrNull(n.notBefore),
          prs: (Array.isArray(n.prs) ? (n.prs as Record<string, unknown>[]) : [])
            .filter((p) => p && typeof p.number === 'number' && Number.isInteger(p.number) && p.number > 0)
            .slice(0, 20)
            .map((p) => ({
              number: p.number as number,
              state: typeof p.state === 'string' ? text(p.state, 20) : null,
              ci: typeof p.ci === 'string' ? text(p.ci, 20) : null,
            })),
          onCriticalPath: Boolean(n.onCriticalPath),
          dependsOn: strList(n.dependsOn, 120),
          unlocks: strList(n.unlocks, 120),
          mustFollow: strList(n.mustFollow, 120),
          mustPrecede: strList(n.mustPrecede, 120),
        };
      }),
    edges: rawEdges
      .filter((e) => e && typeof e.from === 'string' && typeof e.to === 'string')
      .map((e) => ({
        from: text(e.from, 120),
        to: text(e.to, 120),
        crossRepo: Boolean(e.crossRepo),
        ...(typeof e.met === 'boolean' ? { met: e.met } : {}),
        ...(e.met === true && typeof e.title === 'string' ? { title: text(e.title, 300) } : {}),
      })),
    repos: readRepoNames(a.repos),
    records: readRecords(a.records),
    sourceProblems: (Array.isArray(a.sourceProblems) ? (a.sourceProblems as Record<string, unknown>[]) : [])
      .slice(0, 200)
      .map((p) => ({ repo: text(p?.repo, 60), message: text(p?.message, 300) })),
    criticalPath: strList(a.criticalPath, 120),
    totalHours: numOrNull(a.totalHours) ?? 0,
    partial: Boolean(a.partial),
    gaps: {
      recordsWithoutSteps: strList(rawGaps.recordsWithoutSteps, 120),
      missingEstimate: strList(rawGaps.missingEstimate, 120),
      danglingPrerequisites: Array.isArray(rawGaps.danglingPrerequisites)
        ? (rawGaps.danglingPrerequisites as Record<string, unknown>[]).map((d) => ({
            from: text(d?.from, 120),
            target: text(d?.target, 120),
          }))
        : [],
      brokenChains: Array.isArray(rawGaps.brokenChains)
        ? (rawGaps.brokenChains as Record<string, unknown>[]).map((b) => ({
            from: text(b?.from, 120),
            target: text(b?.target, 120),
            reason: text(b?.reason, 80),
          }))
        : [],
    },
    problems: rawProblems.map((p) => ({
      kind: text(p?.kind, 60),
      ...(typeof p?.repo === 'string' ? { repo: text(p.repo, 60) } : {}),
      ...(typeof p?.from === 'string' ? { from: text(p.from, 120) } : {}),
      ...(typeof p?.target === 'string' ? { target: text(p.target, 120) } : {}),
      ...(Array.isArray(p?.nodes) ? { nodes: strList(p.nodes, 120) } : {}),
      message: text(p?.message, 300),
    })),
    facets: {
      repos: strList(rawFacets.repos, 60),
      lanes: strList(rawFacets.lanes, 40),
      areas: strList(rawFacets.areas, 40),
    },
    goal: rawGoal
      ? {
          target: text(rawGoal.target, 120),
          title: text(rawGoal.title, 300),
          openSteps: strList(rawGoal.openSteps, 120),
          agentHours: numOrNull(rawGoal.agentHours) ?? 0,
          ownerHours: numOrNull(rawGoal.ownerHours) ?? 0,
          criticalPathHours: numOrNull(rawGoal.criticalPathHours) ?? 0,
          criticalPath: strList(rawGoal.criticalPath, 120),
          partial: Boolean(rawGoal.partial),
        }
      : null,
  };
}

/**
 * F-214-T02: the pages of work_graph's parts (coordinator:B-030-T02) as one graph: each node and edge once, the nodes
 * by id as the whole answer orders them (so a part drawn first keeps its order), a done step's edges from its
 * prerequisites (the done part sends none), the records of the page that has them; the rest is computed on the whole graph and the same on every page, so it comes from the first.
 */
export function mergeWorkGraphParts(parts: readonly WorkGraphData[]): WorkGraphData {
  const [first] = parts;
  if (!first) throw new Error('no work graph part to merge');
  const nodes = new Map<string, WorkGraphNode>();
  const edges = new Map<string, WorkGraphEdge>();
  for (const p of parts) {
    for (const n of p.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
    for (const e of p.edges) if (!edges.has(`${e.from}\u0000${e.to}`)) edges.set(`${e.from}\u0000${e.to}`, e);
  }
  // The done part's pages carry no edges: a done step's edges come back from its prerequisites, as the whole answer.
  for (const n of nodes.values()) {
    if (n.state !== 'done') continue;
    for (const from of n.dependsOn) {
      const pre = nodes.get(from);
      if (pre && !edges.has(`${from}\u0000${n.id}`))
        edges.set(`${from}\u0000${n.id}`, { from, to: n.id, crossRepo: pre.repo !== n.repo });
    }
  }
  return {
    ...first,
    nodes: [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...edges.values()],
    records: parts.find((p) => p.records.length)?.records ?? [],
  };
}

/**
 * F-214-T02: a freshly read open part with the done steps already drawn, kept until the done part is read again, so a
 * refresh never empties what shows done work; a step now open is the open part's.
 */
export function keepDoneNodes(open: WorkGraphData, drawn: WorkGraphData | null): WorkGraphData {
  const done = (drawn?.nodes ?? []).filter((n) => n.state === 'done');
  return done.length ? mergeWorkGraphParts([open, { ...open, nodes: done, edges: [], records: [] }]) : open;
}

/** F-214-T02: a done prerequisite the open part names only by its met edge, until the done part arrives. */
export interface MetPrerequisite {
  id: string;
  title: string;
  state: 'done';
  status: 'done';
  ownerKind: null;
  dependsOn: string[];
  block: null;
  closedOn: null;
  notBefore: null;
}

/** F-214-T02: the done prerequisites the graph's met edges name and its nodes do not hold yet, by id. */
export function metPrerequisites(graph: Pick<WorkGraphData, 'nodes' | 'edges'>): Map<string, MetPrerequisite> {
  const held = new Set(graph.nodes.map((n) => n.id));
  const out = new Map<string, MetPrerequisite>();
  for (const e of graph.edges)
    if (e.met && !held.has(e.from) && !out.has(e.from))
      out.set(e.from, {
        id: e.from,
        title: e.title ?? '',
        state: 'done',
        status: 'done',
        ownerKind: null,
        dependsOn: [],
        block: null,
        closedOn: null,
        notBefore: null,
      });
  return out;
}

/** F-164-T14: a record's Markdown or a step's JSON from the coordinator's `record_document` (coordinator:F-031). */
export interface RecordDocument {
  kind: 'record' | 'step';
  format: 'markdown' | 'json';
  text: string;
  /** The index cut the text at 24,000 characters. */
  truncated: boolean;
  url: string | null;
}

/** The task panel's record: rendered and sanitised, or why it cannot be shown. */
export type LiveIndexRecordView =
  | {
      state: 'ready';
      html: string;
      truncated: boolean;
      /** F-164-T23: an owner step's procedure (its task's ownerLink), a docs/ Markdown path of the same repository. */
      ownerLink: string | null;
      /** F-169-T13: a record's latest next action, for the panel's status recap; null for a step or none. */
      nextAction: { day: string | null; text: string } | null;
      /** F-164-T10: a step's acceptance list, for the panel's checklist; empty for a record. */
      acceptance?: string[];
      /** F-208-T01: a record's problem, the first sentence of its Issue; null for a step. */
      problem?: string | null;
      /** F-208-T01: an owner step's text to paste and its decision options; empty for a record. */
      paste?: string[];
      options?: string[];
    }
  /** F-196-T01: `failed` when the index did not answer, so the service serves its last good copy. */
  | { state: 'missing'; reason: string; failed?: true };

/** F-164-T23: the ownerLink of a step's task JSON, only as a docs/ Markdown path inside the repository; else null. */
export function ownerLinkOf(json: string): string | null {
  try {
    const link = (JSON.parse(json) as { ownerLink?: unknown }).ownerLink;
    return typeof link === 'string' && /^docs\/[\w./-]+\.md$/.test(link) && !link.split('/').includes('..')
      ? link
      : null;
  } catch {
    return null;
  }
}

/** F-164-T10: a step JSON's acceptance list as text lines (at most 40, each at most 2,000 characters); else none. */
export function acceptanceOf(json: string): string[] {
  try {
    const list = (JSON.parse(json) as { acceptance?: unknown }).acceptance;
    if (!Array.isArray(list)) return [];
    return list
      .filter((a): a is string => typeof a === 'string')
      .map((a) => a.trim().slice(0, 2000))
      .filter((a) => a)
      .slice(0, 40);
  } catch {
    return [];
  }
}

/** F-164-T11: an open proposal of a step or record (docs/decisions/workshop-v2.md §7), as record_lookup serves it. */
export interface OpenProposal {
  id: string;
  title: string;
  /** Short Markdown, at most 4,000 characters. */
  detail: string | null;
  /** A link: a path relative to `file`, or a web address. */
  doc: string | null;
  /** The file the proposals block was read from. */
  file: string;
}
/** F-164-T11: an open proposal for the task panel, its detail rendered. */
export type ProposalView = Omit<OpenProposal, 'detail'> & { detailHtml: string | null };
/** F-164-T11: a step's open proposals, or why they cannot be read (`failed`: the service answers its last good copy). */
export type LiveIndexProposalsView =
  { state: 'ready'; proposals: ProposalView[] } | { state: 'missing'; reason: string; failed?: true };

/**
 * F-164-T11: the open proposals in a record_lookup answer (coordinator:F-042-T01): at most 40; one with a field of the
 * wrong type is left out. A decided or postponed one is not open (Accept, Decline, Postpone are F-220).
 */
export function openProposalsOf(value: unknown): OpenProposal[] {
  const list = (value as { item?: { proposals?: unknown } | null } | null)?.item?.proposals;
  if (!Array.isArray(list)) return [];
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const out: OpenProposal[] = [];
  for (const p of list as Record<string, unknown>[]) {
    if (!p || typeof p !== 'object' || p.status !== 'open') continue;
    const id = text(p.id, 40);
    const title = text(p.title, 300);
    const file = text(p.file, 300);
    if (!id || !title || !file) continue;
    out.push({ id, title, detail: text(p.detail, 4000), doc: text(p.doc, 500), file });
  }
  return out.slice(0, 40);
}

/** F-164-T10: a PR's page from a step's GitHub source URL (https://github.com/<owner>/<repo>/blob/…); else null. */
export function pullUrl(source: string | null, pr: number): string | null {
  const m = source ? /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/blob\//.exec(source) : null;
  return m && Number.isSafeInteger(pr) && pr > 0 ? `https://github.com/${m[1]}/${m[2]}/pull/${pr}` : null;
}

/** F-164-T14: parses a `record_document` structured answer; null when the repository has no such ID. */
export function readRecordDocumentAnswer(value: unknown): RecordDocument | null {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || typeof a.version !== 'number' || !('document' in a))
    throw new Error('not a record document answer');
  if (a.document === null) return null;
  const d = a.document as Record<string, unknown>;
  if (
    !d ||
    typeof d !== 'object' ||
    (d.kind !== 'record' && d.kind !== 'step') ||
    (d.format !== 'markdown' && d.format !== 'json') ||
    typeof d.text !== 'string' ||
    typeof d.truncated !== 'boolean'
  )
    throw new Error('the index sent a malformed record document');
  const source = d.source as Record<string, unknown> | null | undefined;
  const url = typeof source?.url === 'string' && /^https:\/\//.test(source.url) ? source.url : null;
  return { kind: d.kind, format: d.format, text: d.text, truncated: d.truncated, url };
}

/** F-169-T05: a hit's state in words, as the index's work_graph gives it (coordinator:F-036-T02). */
export const SEARCH_STATES = ['ready', 'to verify', 'waiting', 'blocked', 'done'] as const;
export type SearchState = (typeof SEARCH_STATES)[number];

/**
 * F-169-T01: one hit of the coordinator's `search` (coordinator:F-036): an open record or step, by its text.
 * F-169-T05: or an area; with the area, remaining hours and state the index gives (null from an older index).
 * F-169-T11: or an idea (coordinator:F-036-T03), repo:ideas/<file>, with the records it names and no area, hours or state.
 */
export interface SearchHit {
  ref: string;
  kind: 'record' | 'step' | 'area' | 'idea';
  records?: string[];
  title: string;
  snippet: string;
  area: string | null;
  remainingHours: number | null;
  state: SearchState | null;
}

/** The search box's answer: hits, or why it cannot search. */
export type LiveIndexSearchView =
  | { state: 'ready'; hits: SearchHit[]; truncated: boolean; skipped: string[] }
  | { state: 'missing'; reason: string; failed?: true };

/** F-169-T05: the scope chips: which kinds of item, and which of their fields, a search reads. */
export const SEARCH_KINDS = ['records', 'steps', 'areas', 'ideas'] as const;
export const SEARCH_FIELDS = ['id', 'title', 'description'] as const;
export interface SearchScope {
  kinds?: (typeof SEARCH_KINDS)[number][];
  fields?: (typeof SEARCH_FIELDS)[number][];
}

const SEARCH_REF = /^[a-z][a-z0-9-]{0,39}:[BF]-\d{3}(?:-T\d{2})?$/;
const AREA_LABEL = /^[a-z0-9][a-z0-9-]{0,39}$/;
const AREA_REF = /^[a-z][a-z0-9-]{0,39}:[a-z0-9][a-z0-9-]{0,39}$/;
const IDEA_REF = /^[a-z][a-z0-9-]{0,39}:ideas\/[A-Za-z0-9][A-Za-z0-9_-]{0,99}\.md$/;
const NAMED_REF = /^(?:[a-z][a-z0-9-]{0,39}:)?[BF]-\d+(?:-T\d+)?$/;
const HIT_REF = { record: SEARCH_REF, step: SEARCH_REF, area: AREA_REF, idea: IDEA_REF } as const;

/** F-169-T01: parses a `search` structured answer; refuses any hit that is not repo:ID with text fields. */
export function readSearchAnswer(value: unknown): { hits: SearchHit[]; truncated: boolean; skipped: string[] } {
  const a = value as Record<string, unknown> | null;
  if (!a || typeof a !== 'object' || typeof a.version !== 'number' || !Array.isArray(a.hits))
    throw new Error('not a search answer');
  const hits = a.hits.map((h: unknown): SearchHit => {
    const x = h as Record<string, unknown> | null;
    const hours = x?.remainingHours ?? null;
    if (
      !x ||
      typeof x.ref !== 'string' ||
      !(x.kind === 'record' || x.kind === 'step' || x.kind === 'area' || x.kind === 'idea') ||
      !HIT_REF[x.kind].test(x.ref) ||
      !(
        x.records === undefined ||
        (Array.isArray(x.records) && x.records.every((r) => typeof r === 'string' && NAMED_REF.test(r)))
      ) ||
      typeof x.title !== 'string' ||
      typeof x.snippet !== 'string' ||
      !(x.area == null || (typeof x.area === 'string' && AREA_LABEL.test(x.area))) ||
      !(hours === null || (typeof hours === 'number' && Number.isFinite(hours) && hours >= 0)) ||
      !(x.state == null || SEARCH_STATES.includes(x.state as SearchState))
    )
      throw new Error('the index sent a malformed search hit');
    return {
      ref: x.ref,
      kind: x.kind,
      ...(x.kind === 'idea' ? { records: ((x.records as string[] | undefined) ?? []).slice(0, 20) } : {}),
      title: x.title.slice(0, 300),
      snippet: x.snippet.slice(0, 300),
      area: (x.area as string | null | undefined) ?? null,
      remainingHours: hours as number | null,
      state: (x.state as SearchState | null | undefined) ?? null,
    };
  });
  const skipped = Array.isArray(a.skipped) ? a.skipped.filter((r): r is string => typeof r === 'string') : [];
  return { hits, truncated: a.truncated === true, skipped };
}

/** F-169-T05: a query of IDs only (spaces, commas or semicolons between): the index lists them in that order. */
export function isIdQuery(query: string): boolean {
  const tokens = query.split(/[\s,;]+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => /^(?:[a-z][a-z0-9-]*:)?[BF]-\d+(?:-T\d+)?$/.test(t));
}

/** F-169-T05: a text in parts, each word of the query (letters or digits, any case) marked where it occurs. */
export function searchMarks(text: string, query: string): { text: string; mark: boolean }[] {
  // F-169-T12: as the index matches (coordinator:B-015-T01): a word where a word of the text starts, a "quoted phrase"
  // only where its words stand together in order.
  const split = (q: string) =>
    q
      .toLowerCase()
      .split(/[^\p{L}\p{N}-]+/u)
      .map((w) => w.replace(/^-+|-+$/g, ''))
      .filter(Boolean);
  const phrases = [...query.matchAll(/"([^"]*)"/g)].map((m) => split(m[1]!)).filter((p) => p.length);
  const loose = split(query.replace(/"[^"]*"/g, ' ')).map((w) => [w]);
  const words = [...new Map([...phrases, ...loose].map((p) => [p.join(' '), p])).values()];
  if (!text) return [];
  if (!words.length) return [{ text, mark: false }];
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = words
    .sort((a, b) => b.join(' ').length - a.join(' ').length)
    .map((p) => '(?<![\\p{L}\\p{N}])' + p.map(escape).join('[^\\p{L}\\p{N}]+'));
  const out: { text: string; mark: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(new RegExp(patterns.join('|'), 'giu'))) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), mark: false });
    out.push({ text: m[0], mark: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), mark: false });
  return out;
}

/** F-169-T05: the search filters the Workshop in place: a step matches when its ID, its record or its area was found. */
export function matchesFound(
  node: { id: string; repo: string; parent: string | null; area: string },
  found: ReadonlySet<string>,
): boolean {
  return (
    found.has(node.id) ||
    (node.parent !== null && found.has(`${node.repo}:${node.parent}`)) ||
    found.has(`${node.repo}:${node.area}`)
  );
}

/** F-169-T14: the step a found record opens on: its first open step, else its first step; null when none is loaded. */
export function recordStep(
  nodes: readonly { id: string; repo: string; parent: string | null; state: string }[],
  ref: string,
): string | null {
  const steps = nodes.filter((n) => n.parent !== null && `${n.repo}:${n.parent}` === ref);
  return (steps.find((n) => n.state !== 'done') ?? steps[0])?.id ?? null;
}

/** F-169-T14: the items of the projects the search's toggles leave on; every item when none is off. */
export function inProjects<T extends { repo: string }>(items: readonly T[], off: readonly string[]): T[] {
  return off.length ? items.filter((x) => !off.includes(x.repo)) : [...items];
}

/** F-169-T05: the hits the loaded graph has no card or area for, listed under the views; in the order they came. */
export function outsideHits(
  hits: readonly SearchHit[],
  nodes: readonly { id: string; repo: string; parent: string | null; area: string }[],
  areaRefs: readonly string[],
): SearchHit[] {
  const placed = new Set([
    ...nodes.flatMap((n) => [n.id, n.parent ? `${n.repo}:${n.parent}` : n.id, `${n.repo}:${n.area}`]),
    ...areaRefs,
  ]);
  return hits.filter((h) => !placed.has(h.ref));
}
