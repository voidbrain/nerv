/**
 * F-130-T26: the "while you were away" debrief of the workspace, ported from the old dashboard's live.js (renderAway,
 * liveSeen and the brief box): what ended since the last visit, with its counts and Misato's last reply, the reminders
 * Pen Pen delivered and Hyuga's latest brief. Plain TypeScript, no framework: the component only draws this.
 */
import type { CommsLanguage } from './comms-view.ts';
import type { SortieRow } from './dashboard-view.ts';
import type { TraceEvent } from './trace-event.ts';

/** At most this many ended sorties are listed, as live.js. */
export const AWAY_LISTED = 8;

export interface AwayRow {
  realId: string;
  id: string;
  title: string;
  status: 'done' | 'failed' | 'stood-down';
  /** The status in words, so the row never says it by colour alone. */
  said: string;
  ended: number;
  /** Misato's last reply in the sortie, when its trace is loaded. */
  outcome: string;
}

/** One piece of the line; a number has the tone its outcome has. */
export interface AwayPart {
  text: string;
  tone?: 'ok' | 'danger' | 'warn' | 'plain';
}

export interface AwayDebrief {
  summary: string;
  /** B-405: the same line in pieces, so a look can colour its numbers. */
  parts: AwayPart[];
  rows: AwayRow[];
}

const WORDS = {
  en: {
    line: ['Since your last visit: ', ' done, ', ' failed, ', ' stopped, and Pen Pen delivered ', ' reminders.'],
    said: { done: 'done', failed: 'failed', 'stood-down': 'stopped' },
  },
  it: {
    line: ['Dalla tua ultima visita: ', ' fatte, ', ' fallite, ', ' fermate, e Pen Pen ha consegnato ', ' promemoria.'],
    said: { done: 'fatta', failed: 'fallita', 'stood-down': 'fermata' },
  },
} as const;

/** Misato's last reply per sortie, from the loaded trace events. */
export function lastReplies(events: readonly TraceEvent[]): Map<string, string> {
  const out = new Map<string, { sequence: number; text: string }>();
  for (const e of events) {
    const text = (e.payload as { text?: unknown } | undefined)?.text;
    if (e.kind !== 'misato.reply' || typeof text !== 'string') continue;
    const had = out.get(e.sortieId);
    if (!had || had.sequence < e.sequence) out.set(e.sortieId, { sequence: e.sequence, text });
  }
  return new Map([...out].map(([id, r]) => [id, r.text]));
}

/** What ended after `since` (ms), newest first, and the line that counts it with the reminders delivered. */
export function awayDebrief(
  sorties: readonly SortieRow[],
  since: number,
  delivered: number,
  replies: ReadonlyMap<string, string>,
  language: CommsLanguage,
): AwayDebrief {
  const ended = sorties
    .filter((s) => s.ended !== null && s.ended > since && s.status !== 'active' && s.status !== 'waiting')
    .sort((a, b) => b.ended! - a.ended!);
  const count = (status: SortieRow['status']) => ended.filter((s) => s.status === status).length;
  const numbers: Required<AwayPart>[] = [
    { text: String(count('done')), tone: 'ok' },
    { text: String(count('failed')), tone: 'danger' },
    { text: String(count('stood-down')), tone: 'warn' },
    { text: String(delivered), tone: 'plain' },
  ];
  const parts = WORDS[language].line.flatMap((text, i): AwayPart[] => [{ text }, ...numbers.slice(i, i + 1)]);
  return {
    summary: parts.map((p) => p.text).join(''),
    parts,
    rows: ended.slice(0, AWAY_LISTED).map((s) => ({
      realId: s.realId,
      id: s.id,
      title: s.title,
      status: s.status as AwayRow['status'],
      said: WORDS[language].said[s.status as AwayRow['status']],
      ended: s.ended!,
      outcome: replies.get(s.realId) ?? '',
    })),
  };
}

/** The delivery ids Mark as read marks: the reminders delivered after `since` (inbox history pages) and the brief. */
export function seenIds(items: readonly { id: string; kind: string; created: string }[], since: number): string[] {
  return items.filter((i) => i.kind === 'reminder' && Date.parse(i.created) > since).map((i) => i.id);
}
