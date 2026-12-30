import { toolDocs } from './executors.ts';
import type { MisatoRoute } from './misato-routes.ts';
import type { ProcessClient } from './process-client.ts';
import type { ChatReply } from './runtime-api.ts';
import type { WatchWork } from './watch.ts';

/**
 * F-011-T18: a chat request that can be taken back. The caller spears the sortie that `opened` told last, then aborts
 * `signal`: from there nothing of the request runs, asks the model again or leaves a reply. One without a sortie yet does
 * not start. It goes with the request everywhere, also into a new one it opens.
 */
export interface ChatStop {
  signal: AbortSignal;
  opened: (sortieId: string) => void;
  /** F-011-T20: the owner wants this one request planned on this route, or not at all; else the base's own setting. */
  route?: MisatoRoute;
  /** Told the route of each planning call; the last one gave the answer. */
  answered?: (route: MisatoRoute) => void;
  /** Told when NERV writes the answer itself, after what a model planned. */
  byNerv?: () => void;
}

/** The events of a request that the chat itself writes. */
export type ChatNoteKind =
  | 'misato.request'
  | 'misato.context.error'
  | 'misato.step'
  | 'misato.waiting'
  | 'misato.consult'
  | 'pilot.unmatched'
  | 'skill.applied'
  | 'skill.refused'
  | 'kaji.forwarded'
  | 'kaji.answered'
  | 'misato.print-route';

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
  /** F-142-T03: the stored picture (its ID) that the words ask about: read here, by a model of this computer. */
  picture?: string;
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
  /** F-011-T20: the route that the request keeps, by the name stored with it; before the one in `stop`. */
  route?: string;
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

/** B-542: the reason recorded when an action was sent and its answer never came; the repeat check matches it. */
export const GATE_UNKNOWN =
  'No answer came back: this action may have run. Do not propose it again; tell the owner it may be done and to check.';

/** F-130-T50: what a stopped request says in place of an answer: a stop undoes nothing, so what it did is named. */
function stoppedText(steps: ChatReply['steps']): string {
  const named = (which: (step: ChatReply['steps'][number]) => boolean) =>
    [...new Set(steps.filter(which).flatMap((s) => (s.tool ? [s.tool] : [])))]
      .filter((tool) => toolDocs.find((d) => d.name === tool)?.effect !== 'read')
      .join(', ');
  const ran = named((s) => s.outcome === 'grant' && !s.error);
  const maybe = named((s) => s.reason === GATE_UNKNOWN);
  return ['Stopped before it was answered.', ran && `Already ran: ${ran}.`, maybe && `May have run: ${maybe}.`]
    .filter(Boolean)
    .join(' ');
}

/** The end of a request whose sortie was speared by who stopped it; undefined while it goes on. */
export const stoppedReply = (
  stop: ChatStop | undefined,
  sortieId: string,
  steps: ChatReply['steps'] = [],
  waiting: ChatReply['waiting'] = [],
): ChatReply | undefined =>
  stop?.signal.aborted ? { sortieId, error: stoppedText(steps), steps, waiting } : undefined;

/** F-130-T50: the same for a stop from anywhere: the dashboard, Telegram, or the command line in its own process. */
export async function spearedReply(
  nervous: Pick<ProcessClient, 'call'>,
  sortieId: string,
  steps: ChatReply['steps'] = [],
  waiting: ChatReply['waiting'] = [],
): Promise<ChatReply | undefined> {
  const now = (await nervous.call('sorties.get', { id: sortieId }).catch(() => null)) as { status?: string } | null;
  return now?.status === 'revoked' ? { sortieId, error: stoppedText(steps), steps, waiting } : undefined;
}

/** B-436-T10: the request ended before anything ran; the message is for the owner. */
export class NotStarted extends Error {}
export const notStartedText = (language: 'en' | 'it') =>
  language === 'it'
    ? 'NERV era troppo occupato e non ha iniziato questa richiesta. Non è stato fatto niente: inviala di nuovo.'
    : 'NERV was too busy and did not start this request. Nothing was done: send it again.';
