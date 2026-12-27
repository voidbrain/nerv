import type { ChatReply } from './runtime-api.ts';
import type { WatchWork } from './watch.ts';

/**
 * F-011-T18: a chat request that can be taken back. The caller spears the sortie that `opened` told last, then aborts
 * `signal`: from there nothing of the request runs, asks the model again or leaves a reply. One without a sortie yet does
 * not start.
 */
export interface ChatStop {
  signal: AbortSignal;
  opened: (sortieId: string) => void;
}

/** What comes with a message to Misato. */
export interface ChatOptions {
  requestId?: string;
  signal?: AbortSignal;
  onQueued?: (ahead: number, id: string) => void;
  onPositionChange?: (ahead: number) => void;
  /** F-087-T16: someone else wrote the text (a forwarded message): it never pauses the print. */
  quoted?: boolean;
  /** F-250-T01: the page the owner writes from and what is selected there: never part of his words. */
  about?: string;
  stop?: ChatStop;
}

/** What Misato's loop knows beside the request, its steps and its context. */
export interface LoopOptions {
  consult: boolean;
  advice?: string;
  conversation?: string;
  answering?: boolean;
  watch?: WatchWork;
  askBoth?: boolean;
  /** F-146-T03: the sortie's original request, which picks the skill when the message is an answer or a resume. */
  skillRequest?: string;
  /** B-497-T08: all the owner wrote in this sortie before this answer, the oldest first; the whole question he answers. */
  said?: string[];
  asked?: string;
  /** F-250-T01: the page the owner writes from: for the models that plan, advise and judge, beside his words. */
  about?: string;
  /** B-537: the main base's name, when this base answers without it: reads only. */
  alone?: string;
  /** B-598-T02: a secret in what is given here is hidden and gone: a tool never gets the mark in its place. */
  secretGone?: boolean;
  stop?: ChatStop;
}

/** Tells who may stop the request its sortie. One stopped before that is closed here with `spear`, and does not start. */
export async function openedFor(
  stop: ChatStop | undefined,
  sortieId: string,
  spear: (params: { id: string; reason: string }) => Promise<unknown>,
): Promise<ChatReply | undefined> {
  stop?.opened(sortieId);
  if (!stop?.signal.aborted) return undefined;
  await spear({ id: sortieId, reason: 'Stopped before it started.' });
  return stoppedReply(stop, sortieId);
}

/** The end of a request whose sortie was speared by who stopped it; undefined while it goes on. */
export const stoppedReply = (
  stop: ChatStop | undefined,
  sortieId: string,
  steps: ChatReply['steps'] = [],
  waiting: ChatReply['waiting'] = [],
): ChatReply | undefined =>
  stop?.signal.aborted ? { sortieId, error: 'Stopped before it was answered.', steps, waiting } : undefined;
