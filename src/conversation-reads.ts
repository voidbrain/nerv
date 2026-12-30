import { cutText } from './chat-secrets.ts';
import { CONVERSATION_EXCHANGES, type Turn } from './chat-summary.ts';
import { withContext } from './comms-view.ts';
import type { DatabaseSync } from 'node:sqlite';
import type { Ledger } from './ledger.ts';
import { saidIn, type SaidPage } from './older-messages.ts';
import type { ProcessClient } from './process-client.ts';
import { STOPPED } from './stopped-request.ts';
import type { TraceEvent } from './trace-event.ts';

/** The events that are words of the owner or of Misato. */
const SAID = ['misato.request', 'misato.asked', 'misato.answered', 'misato.reply'];
const PAGE_LINES = 40;
const PAGE_BYTES = 32_768;

/**
 * F-250-T03: what the owner and Misato said, in every conversation, before `before` (a sequence), oldest first: a
 * page of at most PAGE_LINES lines, its texts alone, with the cursor of the page before it. A message whose text is no
 * longer kept (the nightly prune, F-137-T03, leaves "…") or that cannot be read is left out.
 */
export function saidBefore(
  db: DatabaseSync,
  before = Number.MAX_SAFE_INTEGER,
): {
  events: (TraceEvent & { conversation: string | null })[];
  next: number | null;
} {
  if (!Number.isSafeInteger(before) || before < 1) throw new Error('Invalid cursor.');
  // Each kind by the index on kind and sequence, and a sortie's request by the one on sortie (hence +r.kind), so a
  // page costs the same however long the history is.
  const newest = SAID.map(
    (kind) =>
      `SELECT * FROM (SELECT e.* FROM events e CROSS JOIN sorties s ON s.id=e.sortie_id WHERE e.kind='${kind}' AND e.sequence<:before AND s.source='misato' AND CASE WHEN json_valid(e.payload) THEN json_extract(e.payload,'$.text') END<>'…' ORDER BY e.sequence DESC LIMIT :limit)`,
  ).join(' UNION ALL ');
  const rows = db
    .prepare(
      `SELECT e.sequence,e.sortie_id AS sortieId,e.kind,json_extract(e.payload,'$.text') AS text,e.created,
 (SELECT CASE WHEN json_valid(r.payload) THEN json_extract(r.payload,'$.conversation') END FROM events r WHERE r.sortie_id=e.sortie_id AND +r.kind='misato.request' ORDER BY r.sequence LIMIT 1) AS conversation
 FROM (${newest}) e ORDER BY e.sequence DESC LIMIT :limit`,
    )
    .all({ before, limit: PAGE_LINES + 1 }) as unknown as (TraceEvent & {
    text: string;
    conversation: string | null;
  })[];
  const events: (TraceEvent & { conversation: string | null })[] = [];
  let bytes = 0;
  for (const { text, ...e } of rows) {
    bytes += Buffer.byteLength(JSON.stringify(text)) + 300;
    if (events.length === PAGE_LINES || (events.length && bytes > PAGE_BYTES)) break;
    events.unshift({ ...e, payload: { text } });
  }
  return { events, next: events.length < rows.length ? events[0]!.sequence : null };
}

/** What the nervous process reads of the conversations with Misato, by method. */
export function readConversation(ledger: Ledger, method: string, params: Record<string, unknown>): unknown {
  switch (method) {
    case 'misato.answer':
      return answerIn(ledger, params);
    case 'misato.question':
      return ledger.question(params.conversation as string);
    case 'misato.context':
      return ledger.conversation(params.conversation as string, undefined, CONVERSATION_EXCHANGES);
    case 'misato.older':
      return saidBefore(ledger.db, params.before as number | undefined);
    default:
      return ledger.said(params.sortieId as string, params.after as number | undefined);
  }
}

/** `misato.answer`: the owner's answer to the question that waits, with the route he named for it (F-011-T20). */
const answerIn = (ledger: Ledger, { conversation, sequence, text, route }: Record<string, unknown>) =>
  ledger.answer(
    conversation as string,
    sequence as number,
    text as string,
    undefined,
    typeof route === 'string' ? route : undefined,
  );

type Nervous = Pick<ProcessClient, 'call'>;

/**
 * The earlier exchanges of a conversation, for the planner. B-175-T09: a read that fails is said and returned as `error`,
 * so it cannot pass for an empty conversation.
 */
export async function earlierTurns(
  nervous: Nervous,
  conversation: string | undefined,
): Promise<{ context: Turn[]; secretGone: boolean; error?: string }> {
  if (!conversation) return { context: [], secretGone: false };
  try {
    const turns = (await nervous.call('misato.context', { conversation })) as (Turn & {
      about?: string;
      secretGone?: true;
    })[];
    return {
      secretGone: turns.some((t) => t.secretGone),
      context: turns.map(({ about, secretGone: _, ...t }) => ({ ...t, request: withContext(t.request, about ?? '') })),
    };
  } catch (err) {
    const error = cutText(err instanceof Error ? err.message : String(err), 500) || 'misato.context failed';
    console.error(`misato.context failed for conversation ${conversation}: ${error}`);
    return { context: [], secretGone: false, error };
  }
}

/** F-250-T01: what Misato still sees of a conversation (misato.context), its words only: no tool results. */
export async function stillSeen(
  nervous: Nervous,
  conversation: string,
): Promise<{ request: string; reply?: string; sortieId?: string }[]> {
  const turns = (await nervous.call('misato.context', { conversation })) as {
    request: string;
    reply?: string;
    source?: string;
  }[];
  return turns
    .filter((t) => t.request !== STOPPED)
    .map(({ request, reply, source }) => ({
      request,
      ...(reply ? { reply } : {}),
      ...(source ? { sortieId: source } : {}),
    }));
}

/** F-250-T03: a page of what was said with Misato, before `before`; the newest page also says what she still sees. */
export async function olderMessages(
  host: { nervous: Nervous; chatHistory(conversation: string): ReturnType<typeof stillSeen> },
  conversation: string,
  before?: number,
): Promise<SaidPage> {
  const page = (await host.nervous.call('misato.older', before ? { before } : {})) as ReturnType<typeof saidBefore>;
  return {
    events: page.events.map(({ conversation: of, ...e }) => ({ ...e, channel: saidIn(of, conversation) })),
    next: page.next,
    ...(before ? {} : { remembers: (await host.chatHistory(conversation)).flatMap((e) => e.sortieId ?? []) }),
  };
}
