import { isOwnersStep, type WorkGraphGaps } from './live-index.ts';
import { toVerify } from './step-state.ts';
export { toVerify };
/**
 * F-164-T34: how a Workshop card names its repository: the manifest's icon (🚦), else its label, served by the live
 * index (coordinator:F-033-T11, `repos` on the work_graph answer); the label is the name read aloud. F-164-T35: when a
 * step can start (coordinator:F-033-T12). No framework.
 */

export interface RepoName {
  id: string;
  /** The manifest's icon, or null when it has none. */
  emoji: string | null;
  label: string;
}

/** The `repos` of a work_graph answer in their contract shape; an older index sends none. */
export function readRepoNames(value: unknown): RepoName[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && typeof r.id === 'string' && !!r.id)
    .slice(0, 100)
    .map((r) => ({
      id: (r.id as string).slice(0, 60),
      emoji: typeof r.emoji === 'string' && r.emoji.trim() && r.emoji.length <= 16 ? r.emoji : null,
      label: typeof r.label === 'string' && r.label.trim() ? r.label.slice(0, 60) : (r.id as string).slice(0, 60),
    }));
}

/**
 * The mark a card shows for a repository (its icon, else its label, else its id) and the name read aloud. F-168-T01:
 * `name` is the project's display name everywhere a project is named (NERV, Coordinator, FPVBuddy): the index's label
 * for it (coordinator:F-033-T11, from each repository's manifest), an unknown id as given.
 */
export function repoMark(repos: readonly RepoName[], id: string): { mark: string; name: string } {
  const r = repos.find((x) => x.id === id);
  return { mark: r?.emoji ?? r?.label ?? id, name: r?.label ?? id };
}

/** F-168-T01: a ref ("nerv:F-001") with its project's display name ("NERV:F-001"); one with no project as given. */
export function refName(repos: readonly RepoName[], ref: string): string {
  const at = ref.indexOf(':');
  return at < 0 ? ref : `${repoMark(repos, ref.slice(0, at)).name}${ref.slice(at)}`;
}

/**
 * B-295: the one reference formatter: a step or record as its project's icon and name and its ID ("🚦 Coordinator:B-020-T01"),
 * the name alone when the project has no icon, a ref with no or an unknown project as given; never the repository slug.
 */
export function refLabel(repos: readonly RepoName[], ref: string): string {
  const at = ref.indexOf(':');
  if (at < 0) return ref;
  const repo = repoMark(repos, ref.slice(0, at));
  return `${repo.mark === repo.name ? '' : repo.mark + ' '}${repo.name}${ref.slice(at)}`;
}

/**
 * F-164-T35: when a step can start: now when it is Ready, else after the hours of unfinished work on its longest chain
 * of prerequisites (at least that, when one has no estimate); null when done or the index sends no start.
 */
export function startsAfter(node: {
  state: string;
  status?: string;
  earliestStart: number | null;
  earliestStartAtLeast: boolean;
}): { now: true } | { now: false; hours: number; atLeast: boolean } | null {
  // F-164-T59: a step to verify is not work to start.
  if (toVerify(node)) return null;
  if (node.state === 'available') return { now: true };
  if (node.state === 'done' || node.earliestStart === null) return null;
  return { now: false, hours: node.earliestStart, atLeast: node.earliestStartAtLeast };
}

/**
 * F-164-T77: how long an open step can wait before it delays the longest chain (work_graph's node.slack), or that it
 * is on the critical path; nothing for a done step or when the index sends no slack.
 */
export function slackOf(node: {
  state: string;
  slack: number | null;
  onCriticalPath: boolean;
}): { critical: true } | { critical: false; hours: number } | null {
  if (node.state === 'done') return null;
  if (node.onCriticalPath || node.slack === 0) return { critical: true };
  return node.slack === null ? null : { critical: false, hours: node.slack };
}

/** F-164-T64: a kind of gap the longest chain does not count yet, with what it counts (records or steps). */
export interface ChainGap {
  kind: 'noSteps' | 'noEstimate' | 'dangling' | 'broken';
  ids: string[];
}

/** F-164-T64: the kinds of gap that are not zero, in a fixed order; a step with several broken links counts once. */
export function chainGaps(gaps: WorkGraphGaps): ChainGap[] {
  const all: ChainGap[] = [
    { kind: 'noSteps', ids: gaps.recordsWithoutSteps },
    { kind: 'noEstimate', ids: gaps.missingEstimate },
    { kind: 'dangling', ids: [...new Set(gaps.danglingPrerequisites.map((d) => d.from))] },
    { kind: 'broken', ids: [...new Set(gaps.brokenChains.map((d) => d.from))] },
  ];
  return all.filter((g) => g.ids.length);
}

/** F-164-T61: where a prerequisite or a dependent stands, for the task panel; unknown when the graph does not hold it. */
export type DepStatus = 'done' | 'verify' | 'owner' | 'ready' | 'waiting' | 'blocked' | 'unknown';

export function depStatus(
  node:
    | {
        state: string;
        status?: string;
        ownerKind?: string | null;
        category?: string | null;
        lane?: string | null;
        agentHours?: number | null;
        ownerHours?: number | null;
      }
    | undefined,
): DepStatus {
  if (!node) return 'unknown';
  if (node.state === 'done') return 'done';
  if (toVerify(node)) return 'verify';
  if (isOwnersStep(node)) return 'owner';
  return node.state === 'available' ? 'ready' : node.state === 'blocked' ? 'blocked' : 'waiting';
}

/**
 * F-164-T71: the day the task panel writes beside a step: the day its calendar wait ends while that is after `today`
 * and the step is open, or the day a finished step closed; null when there is neither.
 */
export function depDay(
  node: { state: string; notBefore?: string | null; closedOn?: string | null } | undefined,
  today: string,
): { kind: 'until' | 'closed'; day: string } | null {
  if (!node) return null;
  if (node.state === 'done') return node.closedOn ? { kind: 'closed', day: node.closedOn } : null;
  return node.notBefore && node.notBefore > today ? { kind: 'until', day: node.notBefore } : null;
}

/** F-164-T40: the theme tokens the areas take in turn (the cards' leading edge and the areas panel's legend). */
export const AREA_TOKENS = ['--eva00', '--eva01', '--eva02', '--info', '--ok', '--warn', '--eva03'] as const;

/** Chart tone names matching `@voidbrain/bricks` `ChartTone`, one per project colour token. */
export type ProjectChartTone = 'orange' | 'blue' | 'violet' | 'danger' | 'info' | 'ok' | 'warn';

/**
 * Each project's colour token, kept here for every per-project view (treemap, sunburst, merged PRs chart):
 * NERV keeps orange (`--orange`); the other projects take the remaining palette tokens in turn, in the order
 * the index lists them, so NERV never shares orange with another project.
 */
export const PROJECT_TOKENS: Readonly<Record<string, string>> = { nerv: '--orange' };

const PROJECT_TOKEN_TONE: Readonly<Record<string, ProjectChartTone>> = {
  '--orange': 'orange',
  '--blue': 'blue',
  '--eva01': 'violet',
  '--danger': 'danger',
  '--info': 'info',
  '--ok': 'ok',
  '--warn': 'warn',
};

const PROJECT_PALETTE = ['--blue', '--eva01', '--danger', '--info', '--ok', '--warn', '--orange'] as const;

export function projectTokens(repos: readonly { id: string }[]): Map<string, string> {
  const reserved = new Set(Object.values(PROJECT_TOKENS));
  const free = PROJECT_PALETTE.filter((t) => !reserved.has(t));
  let next = 0;
  return new Map(repos.map((r) => [r.id, PROJECT_TOKENS[r.id] ?? free[next++ % free.length]!]));
}

/** The Bricks `ChartTone` for each project, derived from `projectTokens` so every chart uses the same colour. */
export function projectChartTones(repos: readonly { id: string }[]): Map<string, ProjectChartTone> {
  return new Map([...projectTokens(repos)].map(([id, token]) => [id, PROJECT_TOKEN_TONE[token] ?? 'blue']));
}

/** F-164-T40: each area's token, in the order the areas first appear in the queue (`order`, node IDs). */
export function areaTokens(
  order: readonly string[],
  nodes: readonly { id: string; areas: readonly string[] }[],
): Map<string, string> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const seen = [...new Set(order.flatMap((id) => byId.get(id)?.areas ?? []))];
  return new Map(seen.map((a, i) => [a, AREA_TOKENS[i % AREA_TOKENS.length]!]));
}
