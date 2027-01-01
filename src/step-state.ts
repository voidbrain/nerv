/**
 * One step state and one set of words for every page (Graph, Kanban, List, search, recap, Summary, agenda).
 * Plain TypeScript, no framework, browser-safe.
 */
import { inProgress, isOwnersStep, liveClaim, type WorkGraphNode } from './live-index.ts';

export type StepState = 'done' | 'progress' | 'pr' | 'verify' | 'available' | 'locked' | 'blocked';

export interface StepStateWords {
  done: string;
  progress: string;
  pr: string;
  verify: string;
  available: string;
  locked: string;
  blocked: string;
}

export interface StepStateDictionary {
  wgStateDone: string;
  wgStateAvailable: string;
  wgStateLocked: string;
  wgStateBlocked: string;
  wgStateDoneEva: string;
  wgStateAvailableEva: string;
  wgStateLockedEva: string;
  wgStateBlockedEva: string;
  wgVerify: string;
  wgKanbanProgress: string;
  wgKanbanPr: string;
}

const EMPTY_RUNNING: ReadonlySet<string> = new Set();

/** A step whose work is implemented and only waits to be verified (never shown as ready to start). */
export function toVerify(node: { state: string; status?: string }): boolean {
  return node.state !== 'done' && (node.status ?? '').toLowerCase() === 'implemented';
}

/** F-256-T78: whether a queue can look at a built step: not the owner's, not one that waits for his answer, no night run. */
export const queueCanLook = (n: WorkGraphNode): boolean =>
  !isOwnersStep(n) && n.block?.kind !== 'owner' && n.category !== 'night-run';

/** The canonical state a page shows for a step, combining done, inProgress (running/claim/PR), toVerify, and graph state. */
export function stepState(
  node: Pick<WorkGraphNode, 'id' | 'state' | 'status' | 'claim' | 'prs'>,
  running: ReadonlySet<string> = EMPTY_RUNNING,
  now: Date = new Date(),
): StepState {
  if (node.state === 'done') return 'done';
  if (inProgress(node, running, now)) return running.has(node.id) || liveClaim(node.claim, now) ? 'progress' : 'pr';
  if (toVerify(node)) return 'verify';
  return node.state;
}

/** One dictionary of step state words from the active i18n bundle (plain or Eva skill-tree skin). */
export function stepStateWords(t: StepStateDictionary, eva = false): StepStateWords {
  return {
    done: eva ? t.wgStateDoneEva : t.wgStateDone,
    available: eva ? t.wgStateAvailableEva : t.wgStateAvailable,
    locked: eva ? t.wgStateLockedEva : t.wgStateLocked,
    blocked: eva ? t.wgStateBlockedEva : t.wgStateBlocked,
    verify: t.wgVerify,
    progress: t.wgKanbanProgress,
    pr: t.wgKanbanPr,
  };
}

const SEARCH_ALIAS: Readonly<Record<string, StepState>> = {
  ready: 'available',
  waiting: 'locked',
  'to verify': 'verify',
};

/** Translates a canonical StepState (or a search hit state alias) using the one StepStateWords set. */
export function stepStateWord(state: StepState | string, words: StepStateWords): string {
  const canonical = (SEARCH_ALIAS[state] ?? state) as StepState;
  return words[canonical] ?? state;
}
