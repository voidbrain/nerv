/**
 * F-171-T01: the agenda of the day. The owner's to-dos (owner steps whose turn it is, as the index's waiting_on_me
 * lists them), what landed today (steps implemented or closed today, PRs merged today), what is in progress (NERV's
 * running coding jobs, steps with an open PR) and what is next in each project (its first agent step that can start).
 * Built from the live index's work_graph and work_stats and NERV's coding jobs; no framework.
 */
import type { CodingJobSummary } from './coding-job-output.ts';
import {
  agentCanStart,
  inProgress,
  isOwnersStep,
  pasteTexts,
  runningStepIds,
  type WorkGraphNode,
} from './live-index.ts';
import { toVerify } from './step-state.ts';
import { isOwnersTurnNow } from './workshop-turn.ts';
export { pasteTexts };

export interface AgendaStep {
  id: string;
  repo: string;
  title: string;
  /** Hours left: the owner's for a to-do, else the remaining estimate; null when not estimated. */
  hours: number | null;
  ownerKind: string | null;
  /** Open PR numbers. */
  prs: number[];
  /** F-171-T02: an owner to-do's text to paste (its acceptance's code spans); empty for other steps or unread. */
  paste: string[];
}
export interface AgendaDone extends AgendaStep {
  became: 'implemented' | 'closed';
}
export interface AgendaJob {
  jobId: string;
  repo: string;
  /** "repo:STEP" when the job runs a step. */
  step: string | null;
  agent: string;
  started: string;
}
export interface Agenda {
  /** The owner's local day, YYYY-MM-DD. */
  day: string;
  todo: AgendaStep[];
  done: AgendaDone[];
  /** PRs merged today per repository; null when work_stats could not be read. */
  merged: { repo: string; count: number }[] | null;
  running: AgendaJob[];
  inReview: AgendaStep[];
  next: AgendaStep[];
}

const openPrs = (n: WorkGraphNode) => n.prs.filter((p) => p.state === 'open').map((p) => p.number);

function item(n: WorkGraphNode): AgendaStep {
  return {
    id: n.id,
    repo: n.repo,
    title: n.title,
    hours: isOwnersStep(n) ? n.ownerHours : n.remainingHours,
    ownerKind: n.ownerKind,
    prs: openPrs(n),
    paste: [],
  };
}

export function buildAgenda(input: {
  day: string;
  nodes: readonly WorkGraphNode[];
  merged: { repo: string; count: number }[] | null;
  jobs: readonly CodingJobSummary[];
}): Agenda {
  const steps = input.nodes
    .filter((n) => n.kind === 'step')
    .sort((a, b) => (a.placement ?? Infinity) - (b.placement ?? Infinity) || a.id.localeCompare(b.id));
  const running = input.jobs
    .filter((j) => j.state === 'running')
    .map((j) => ({
      jobId: j.jobId,
      repo: j.repoId,
      step: j.stepId ? `${j.repoId}:${j.stepId}` : null,
      agent: j.agent,
      started: j.started,
    }));
  const runningSteps = runningStepIds(input.jobs);
  const open = steps.filter((n) => n.state !== 'done');
  const next = new Map<string, WorkGraphNode>();
  for (const n of open)
    if (agentCanStart(n) && !toVerify(n) && !inProgress(n, runningSteps) && !next.has(n.repo)) next.set(n.repo, n);
  return {
    day: input.day,
    todo: open.filter((n) => isOwnersTurnNow(n, input.day)).map(item),
    done: steps.flatMap((n): AgendaDone[] =>
      n.closedOn === input.day
        ? [{ ...item(n), became: 'closed' }]
        : n.implementedOn === input.day && n.state !== 'done'
          ? [{ ...item(n), became: 'implemented' }]
          : [],
    ),
    merged: input.merged,
    running,
    inReview: open.filter((n) => openPrs(n).length).map(item),
    next: [...next.values()].map(item),
  };
}

/** F-171-T04: the agenda for Misato, its projects by label; why not, when the service could not read it. */
export function agendaResult(view: unknown): unknown {
  const v = view as
    | { state: 'ready'; agenda: Record<string, unknown>; repos?: { id: string; label: string }[]; commands?: string[] }
    | { state: string; reason?: string; commands?: string[] }
    | undefined;
  if (!v || typeof v !== 'object') throw new Error('The agenda is not available here.');
  if (v.state !== 'ready' || !('agenda' in v))
    throw new Error(
      `The agenda cannot be read now: ${('reason' in v && v.reason) || v.commands?.join(', ') || v.state}`.slice(
        0,
        300,
      ),
    );
  return {
    ...v.agenda,
    projects: (v.repos ?? []).map((r) => ({ id: r.id, label: r.label })),
    ...(v.commands?.length ? { toEnable: v.commands } : {}),
  };
}

const REPO = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * The PRs merged on `day` per repository, from a work_stats answer (coordinator F-029-T01: merged.<repo>.daily, keyed
 * by the UTC day of the merge). Repositories with none that day are left out.
 */
export function mergedOn(stats: unknown, day: string): { repo: string; count: number }[] {
  const merged = (stats as { merged?: unknown } | null)?.merged;
  if (!merged || typeof merged !== 'object' || Array.isArray(merged)) throw new Error('not a work_stats answer');
  const out: { repo: string; count: number }[] = [];
  for (const [repo, m] of Object.entries(merged)) {
    const daily = (m as { daily?: unknown } | null)?.daily;
    if (!REPO.test(repo) || !daily || typeof daily !== 'object' || Array.isArray(daily))
      throw new Error('not a work_stats answer');
    const count = (daily as Record<string, unknown>)[day] ?? 0;
    if (!Number.isSafeInteger(count) || (count as number) < 0) throw new Error('not a work_stats answer');
    if ((count as number) > 0) out.push({ repo, count: count as number });
  }
  return out.sort((a, b) => a.repo.localeCompare(b.repo));
}
