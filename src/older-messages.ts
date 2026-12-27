/**
 * F-250-T03 (owner 2026-12-27: "why in misato chat … i cannot see more than 1h?"): what was said with Misato, read
 * back page by page from the ledger for Home's chat, the floating chat and Comms. What she sees does not change
 * (`ledger.conversation`): one line says where her memory of this conversation begins. Italian and English.
 */
import type { CommsLanguage, CommsLine } from './comms-view.ts';
import { traceLines, type TraceLine } from './comms-trace.ts';
import type { TraceEvent } from './trace-event.ts';

/** Where a line was said: this conversation, another chat on NERV's pages, Telegram, the terminal, another base. */
export type SaidIn = 'here' | 'chat' | 'telegram' | 'terminal' | 'base';

/** GET /api/chat/history: a page of what was said, oldest first. The conversations' own ids are left out. */
export interface SaidPage {
  events: (TraceEvent & { channel: SaidIn })[];
  /** The cursor of the page before this one, or null when there is none. */
  next: number | null;
  /** On the newest page: the exchanges of this conversation (their sorties) that Misato still sees. */
  remembers?: string[];
}

/** What the service reads back of the conversations with Misato. */
export interface ChatHistoryApi {
  /** F-250-T01: the exchanges of a conversation Misato still sees (GET /api/chat). */
  chatHistory?(conversation: string): Promise<{ request: string; reply?: string; sortieId?: string }[]>;
  /** A page of everything said with Misato (GET /api/chat/history). */
  chatOlder?(conversation: string, before?: number): Promise<SaidPage>;
}

const WORDS = {
  en: {
    begins: 'From here on Misato remembers this conversation.',
    none: 'Misato no longer sees the messages above. You can still read them.',
    from: { here: '', chat: 'another chat', telegram: 'Telegram', terminal: 'terminal', base: 'another base' },
  },
  it: {
    begins: 'Da qui in poi Misato ricorda questa conversazione.',
    none: 'Misato non vede più i messaggi qui sopra. Tu puoi ancora leggerli.',
    from: { here: '', chat: "un'altra chat", telegram: 'Telegram', terminal: 'terminale', base: "un'altra base" },
  },
} as const;

export function saidIn(conversation: string | null, here: string): SaidIn {
  if (conversation === here) return 'here';
  if (conversation?.startsWith('telegram:')) return 'telegram';
  if (conversation?.startsWith('kaji:')) return 'base';
  return conversation === 'cli' ? 'terminal' : 'chat';
}

/** A line read back: its exchange (the sortie's full id) and where it was said. */
export type OlderLine = TraceLine & { exchange: string; from: SaidIn };

/** Where a line was said, in words; nothing for this conversation. */
export function saidFrom(from: SaidIn | undefined, language: CommsLanguage): string {
  return from ? WORDS[language].from[from] : '';
}

export function olderPage(body: unknown, language: CommsLanguage): Omit<SaidPage, 'events'> & { lines: OlderLine[] } {
  const { events, next, remembers } = body as SaidPage;
  const said = new Map(events.map((e) => [`${e.sortieId}:${e.sequence}`, e]));
  const lines = traceLines(events, language).map((l) => {
    const e = said.get(l.key)!;
    return { ...l, exchange: e.sortieId, from: e.channel };
  });
  return { lines, next, ...(remembers ? { remembers } : {}) };
}

/** Where the line about Misato's memory goes (before the line at `at`), or null when it would say nothing. */
export function memoryLine(
  lines: readonly { exchange?: string }[],
  seen: ReadonlySet<string> | null,
  language: CommsLanguage,
): (CommsLine & { at: number }) | null {
  if (!seen) return null;
  const line = (at: number, text: string) => ({ at, who: 'maya' as const, text, tone: 'none' as const });
  const first = lines.findIndex((l) => l.exchange && seen.has(l.exchange));
  if (first >= 0) return lines.slice(0, first).some((l) => l.exchange) ? line(first, WORDS[language].begins) : null;
  const last = lines.map((l) => !!l.exchange).lastIndexOf(true);
  return last < 0 ? null : line(last + 1, WORDS[language].none);
}

/** The time of a line, after its day when that is not today; today's with its seconds if asked. */
export function saidAt(at: number, language: CommsLanguage, now = Date.now(), seconds = false): string {
  const d = new Date(at);
  const clock = d.toTimeString().slice(0, 5);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return seconds ? d.toTimeString().slice(0, 8) : clock;
  const year = d.getFullYear() === today.getFullYear() ? undefined : ('numeric' as const);
  const day = d.toLocaleDateString(language === 'it' ? 'it-IT' : 'en-GB', { day: 'numeric', month: 'short', year });
  return `${day} ${clock}`;
}
