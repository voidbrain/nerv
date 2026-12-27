/**
 * F-130-T08: the Comms chat of the workspace, ported from the old dashboard's live.js (window.chat, the slash-command
 * menu and New conversation) so both send the same request and show the same answers. Plain TypeScript, no framework:
 * the component only draws what these functions return. Italian and English.
 */
export type CommsLanguage = 'en' | 'it';
export type CommsWho = 'you' | 'misato' | 'maya';
export type CommsTone = 'ok' | 'warn' | 'danger' | 'none';

export interface CommsLine {
  who: CommsWho;
  text: string;
  tone: CommsTone;
}

/** A slash command as the composer offers it (bricks `ComposerCommand`). */
export interface CommsCommand {
  name: string;
  usage: string;
  summary: string;
  hasArgs: boolean;
}

const WORDS = {
  en: {
    checking: 'Checking command…',
    planning: 'Misato is planning',
    noCommand: 'No command result',
    couldNotFinish: 'Could not finish:',
    noReply: 'no reply',
    answeredBy: 'answered by',
    decideOn: "decide its card in Misato's apartment or on",
    dashboard: "'s dashboard",
    waiting: (n: number) => `${n} card(s) wait for you in Misato's apartment.`,
    failed: 'Misato could not answer:',
    fresh: 'New conversation: Misato no longer sees the earlier messages.',
  },
  it: {
    checking: 'Controllo il comando…',
    planning: 'Misato sta pianificando',
    noCommand: 'Nessun risultato del comando',
    couldNotFinish: 'Non è riuscita a finire:',
    noReply: 'nessuna risposta',
    answeredBy: 'ha risposto',
    decideOn: "decidi la sua scheda nell'appartamento di Misato o sulla dashboard di",
    dashboard: '',
    waiting: (n: number) => `${n} scheda/e ti aspettano nell'appartamento di Misato.`,
    failed: 'Misato non ha potuto rispondere:',
    fresh: 'Nuova conversazione: Misato non vede più i messaggi precedenti.',
  },
} as const;

/** The speaker's name as the trace shows it. */
export function speaker(who: CommsWho, language: CommsLanguage): string {
  if (who === 'you') return language === 'it' ? 'Tu' : 'You';
  return who === 'misato' ? 'Misato' : 'Maya';
}

/** GET /api/commands as composer commands in the page's language; anything malformed is left out. */
export function composerCommands(body: unknown, language: CommsLanguage): CommsCommand[] {
  const list = (body as { commands?: unknown } | null)?.commands;
  if (!Array.isArray(list)) return [];
  return list.flatMap((c: Record<string, unknown>) =>
    c && typeof c.name === 'string' && typeof c.usage === 'string'
      ? [
          {
            name: c.name,
            usage: c.usage,
            summary: String((language === 'it' ? c.summaryIt : c.summaryEn) ?? c.summaryEn ?? ''),
            hasArgs: c.usage.trim().includes(' '),
          },
        ]
      : [],
  );
}

/** A slash command (or "ask … /status") goes to Maya; anything else is a request Misato plans. */
export function isCommand(text: string): boolean {
  return /^\/|^ask .*\/status[.!?]?$/i.test(text.trim());
}

/** The longest request the owner may write, and the longest page beside it (F-250-T01). */
export const MAX_WORDS = 4000;
export const MAX_PAGE = 300;
/** F-250-T01: what a model reads: the words, after an About line with the page they were written from, if any. */
export function withContext(message: string, context: string): string {
  return context ? `About: ${context}\n${message}` : message;
}
/** The longest text of withContext: the page's line never counts against the owner's words. */
export const MAX_WITH_PAGE = withContext('', 'x'.repeat(MAX_PAGE)).length + MAX_WORDS;

/** B-621: the most tools `consultant.advise` takes (rpc-schemas.ts); one more and the whole call is refused. */
export const MAX_ADVISER_TOOLS = 80;
/** A withContext text for a reader that takes MAX_WORDS in all: over that, the owner's words alone. */
export function wordsIfLong(text: string): string {
  return text.length > MAX_WORDS ? text.slice(text.indexOf('\n') + 1) : text;
}
/** A page as a request may name it: one line of up to MAX_PAGE characters. */
export function validPage(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_PAGE && /^[^\p{Cc}]+$/u.test(value);
}

/** What the trace says the moment a message is sent, before the answer. */
export function pendingLine(text: string, language: CommsLanguage): CommsLine {
  const w = WORDS[language];
  return { who: 'misato', text: isCommand(text) ? w.checking : w.planning, tone: 'none' };
}

/** The answer of POST /api/chat as trace lines, as live.js shows them. */
export function replyLines(reply: unknown, language: CommsLanguage): CommsLine[] {
  const w = WORDS[language];
  const r = (reply ?? {}) as {
    command?: boolean;
    reply?: string;
    error?: string;
    base?: { name?: string };
    waiting?: unknown[];
  };
  const waiting = Array.isArray(r.waiting) ? r.waiting.length : 0;
  if (r.command) return [{ who: 'maya', text: r.reply || r.error || w.noCommand, tone: r.error ? 'danger' : 'ok' }];
  if (r.base) {
    const base = r.base.name ?? '';
    const head = r.reply || `${w.couldNotFinish} ${r.error || w.noReply}`;
    const decide = waiting ? `; ${w.decideOn} ${base}${w.dashboard}` : '';
    return [{ who: 'misato', text: `${head} · ${w.answeredBy} ${base}${decide}`, tone: r.reply ? 'ok' : 'danger' }];
  }
  const lines: CommsLine[] = [];
  if (r.reply) lines.push({ who: 'misato', text: r.reply, tone: 'ok' });
  else if (r.error) lines.push({ who: 'misato', text: `${w.couldNotFinish} ${r.error}`, tone: 'danger' });
  if (waiting) lines.push({ who: 'misato', text: w.waiting(waiting), tone: 'warn' });
  return lines;
}

/** A line of an exchange with Misato: its sortie, `''` when there is none, absent while the answer is awaited. */
export type ExchangeLine = CommsLine & { exchange?: string };
type Spoken = { who: string } & Pick<ExchangeLine, 'text' | 'exchange'>;

/** GET /api/chat: the exchanges Misato still sees, as they were said. */
export function rememberedLines(body: unknown): ExchangeLine[] {
  const list = (body as { exchanges?: unknown } | null)?.exchanges;
  if (!Array.isArray(list)) return [];
  return list.flatMap((e: { request?: unknown; reply?: unknown; sortieId?: unknown }): ExchangeLine[] => {
    const of = typeof e.sortieId === 'string' ? { exchange: e.sortieId } : {};
    return [
      ...(typeof e.request === 'string'
        ? [{ who: 'you' as const, text: e.request, tone: 'none' as const, ...of }]
        : []),
      ...(typeof e.reply === 'string' ? [{ who: 'misato' as const, text: e.reply, tone: 'ok' as const, ...of }] : []),
    ];
  });
}

/**
 * B-563: the read lines the page does not show already. A line is the same one when its exchange and its words are (an
 * answer from another base has words after it). A question still without an answer has no exchange here: it is the last
 * unanswered one read with its words.
 */
export function notShownYet<T extends Spoken>(read: readonly T[], shown: readonly Spoken[]): T[] {
  const answered = new Set(read.filter((l) => l.who === 'misato').map((l) => l.exchange));
  const left = read.filter(
    (l) => !shown.some((s) => s.exchange && s.exchange === l.exchange && s.who === l.who && s.text.startsWith(l.text)),
  );
  for (const s of shown) {
    if (s.who !== 'you' || s.exchange !== undefined) continue;
    const same = left.filter((l) => l.who === 'you' && l.text === s.text && !answered.has(l.exchange)).at(-1);
    if (same) left.splice(left.indexOf(same), 1);
  }
  return left;
}

/** The request failed before an answer (the service was not reached or refused it). */
export function failureLine(message: string, language: CommsLanguage): CommsLine {
  return { who: 'misato', text: `${WORDS[language].failed} ${message}`, tone: 'danger' };
}

/** New conversation (B-175): Maya says that Misato starts clean. */
export function freshLine(language: CommsLanguage): CommsLine {
  return { who: 'maya', text: WORDS[language].fresh, tone: 'ok' };
}

const SAVED = /^dashboard:[a-z0-9]{1,30}$/;

/** The conversation kept for this tab, or null: a new tab starts one of its own (F-250-T01). */
export function savedConversation(value: string | null): string | null {
  return value && SAVED.test(value) ? value : null;
}

/** A fresh conversation id from random bytes, as live.js makes it. */
export function newConversationId(bytes: Uint8Array): string {
  return 'dashboard:' + Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('');
}
