/**
 * F-256-T14: the live rules map as the service answers it and the Workshop's Summary shows it: every rule of every
 * project with what stands behind it, and what keeps a project from being green. Plain TypeScript, shared with the page.
 */
import type { ActivityState, LiveIndexHealthView } from './workshop-health.ts';

/** What stands behind a rule: a check, a person who judges, a step still open, nothing to refuse, or no answer. */
export const BEHIND = ['open', 'none', 'check', 'judgement', 'text'] as const;
export type Behind = (typeof BEHIND)[number];
export type BehindCounts = Record<Behind, number>;
/** `away`: the harness answers with a tool this project does not have, so nothing checks the instruction here. */
export type ProcedureCounts = BehindCounts & { away?: number };

export interface RuleLine {
  id: string;
  /** The page of the project that holds the rule. */
  file: string;
  /** The rule as it is written, Markdown and all. */
  rule: string;
  by: Behind;
  /** The check, who judges, the open step, or why it is no rule; empty with no answer. */
  behind: string;
}

/** What the project's keeper (F-256-T12) found wrong, each with since when and what clears it. */
export interface KeeperLook {
  state: 'green' | 'found' | 'unread';
  findings: { kind: string; what: string; clears: string; since: string }[];
}

export type ProjectRules = {
  repo: string;
  /** The keeper's look; null when it has none for this project, so the line is not green; absent: not asked for. */
  keeper?: KeeperLook | null;
  /** When the live index last read the project; null when it does not say. */
  readAt: string | null;
  /** The last CI run of main as the live index knows it: it runs the checks named here; null when it does not say. */
  ci: { state: ActivityState; last: string | null; evidence: string | null } | null;
} & (
  | { unread: string }
  | {
      commit: string;
      counts: BehindCounts;
      rules: RuleLine[];
      /** The procedure pages by what stands behind each; null while the project's answers do not name them. */
      procedures: ProcedureCounts | null;
    }
);

export type RulesMapView =
  { state: 'ready'; projects: ProjectRules[] } | Exclude<LiveIndexHealthView, { state: 'ready' }>;

/** The live index reads every project several times an hour: an older reading says nothing about now. */
const OLD_MS = 2 * 3_600_000;

export type RuleProblem = 'unread' | 'old' | 'open' | 'uncounted' | 'ci-red' | 'ci-unknown' | 'found' | 'keeper-unread';

/** What keeps a project from being green, the first the gravest; empty when it is. */
export function notGreen(p: ProjectRules, now: Date): RuleProblem[] {
  if ('unread' in p) return ['unread'];
  const old = !p.readAt || now.getTime() - Date.parse(p.readAt) > OLD_MS;
  const ci = p.ci?.state ?? 'unknown';
  return [
    ...(openRules(p) ? (['open'] as const) : []),
    ...(p.procedures ? [] : (['uncounted'] as const)),
    ...(ci === 'fine' ? [] : ci === 'overdue' ? (['ci-red'] as const) : (['ci-unknown'] as const)),
    ...(p.keeper?.state === 'found' ? (['found'] as const) : []),
    // A keeper that did not read, or has no look at all, never makes a green line.
    ...(p.keeper === undefined || p.keeper?.state === 'green' || p.keeper?.state === 'found'
      ? []
      : (['keeper-unread'] as const)),
    ...(old ? (['old'] as const) : []),
  ];
}

/** The rules and procedures of a project that wait for a step or have no answer. */
export function openRules(p: Extract<ProjectRules, { commit: string }>): number {
  return [p.counts, p.procedures].reduce((n, c) => n + (c ? c.open + c.none : 0), 0);
}

/** A rule in plain words: without its Markdown marks, link addresses and the harness's project mark. */
export const plainRule = (rule: string): string =>
  rule
    .replaceAll('<!-- project -->', '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .trim();
