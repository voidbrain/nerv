/**
 * F-130-T26: the Misato and Maya trace and the "while you were away" debrief of the workspace, ported from the old
 * dashboard's live.js (loadEvents, renderLog's filter, the queue line and renderAway). Plain TypeScript, no framework:
 * the Comms and Debrief components only draw what these functions return. Italian and English.
 */
import type { SortieRow } from './dashboard-view.ts';
import type { CommsLanguage, CommsLine } from './comms-view.ts';
import { formatDate } from './dates.ts';

/** A sortie event as GET /api/sorties/:id/events returns it. */
export interface TraceEvent {
  sequence: number;
  kind: string;
  created: string;
  payload?: Record<string, unknown> | null;
}

/** One line of the trace: what it says, who said it, its sortie and whether it belongs to the chat. */
export interface TraceLine extends CommsLine {
  /** Unique per line: the sortie and the event's sequence, or a local counter for the panel's own lines. */
  key: string;
  at: number;
  /** The full sortie id, or '' for a line of this tab's chat. */
  sortie: string;
  /** Shown under the Chat filter: the owner's words and Misato's (misato.* events and this tab's chat). */
  chat: boolean;
  /** A speaker other than the line's role, such as the EVA class that ran the action. */
  name?: string;
  /** A checklist card Misato's reply carries (nerv-checklist-card). */
  surface?: unknown;
}

export type TraceFilter = 'all' | 'sortie' | 'chat';

/** The trace keeps its newest lines, as live.js does. */
export const TRACE_LIMIT = 300;

const WORDS = {
  en: {
    owner: 'Owner:',
    asks: 'Misato asks:',
    waitingAnswer: 'waiting for your answer',
    unanswered: 'No answer within 24 hours',
    misato: 'Misato:',
    pattern: 'MAGI: Pattern',
    card: 'Approval card:',
    ownerDecided: 'Owner',
    done: 'done',
    failed: 'failed',
    shadow: 'shadow, after the decision',
    forwarded: 'Kaji line · forwarded to',
    answered: 'Kaji line · answered by',
    its: 'its',
    kaji: 'Kaji line ·',
    mainBase: 'the main base',
    pilot: 'Pilot',
    consultant: 'Consultant',
    skill: 'Skill:',
    tools: 'tools',
    skillPrefix: 'Skill',
    notApplied: 'not applied:',
    resumed: 'Misato: resuming after your decision',
    debrief: 'Debrief:',
    queued: (n: number) => `Queued, ${n} ahead.`,
    cancelled: 'Queued request cancelled.',
    cancelFailed: 'Cancel queued failed:',
    since: 'since',
    away: (done: number, failed: number, stopped: number, delivered: number) =>
      `Since your last visit: ${done} done, ${failed} failed, ${stopped} stopped, and Pen Pen delivered ${delivered} reminders.`,
  },
  it: {
    owner: 'Tu:',
    asks: 'Misato chiede:',
    waitingAnswer: 'aspetta la tua risposta',
    unanswered: 'Nessuna risposta entro 24 ore',
    misato: 'Misato:',
    pattern: 'MAGI: Pattern',
    card: 'Scheda di approvazione:',
    ownerDecided: 'Tu',
    done: 'fatto',
    failed: 'fallito',
    shadow: 'ombra, dopo la decisione',
    forwarded: 'Linea Kaji · inoltrata a',
    answered: 'Linea Kaji · ha risposto',
    its: 'sua',
    kaji: 'Linea Kaji ·',
    mainBase: 'la base principale',
    pilot: 'Pilota',
    consultant: 'Consulente',
    skill: 'Skill:',
    tools: 'strumenti',
    skillPrefix: 'Skill',
    notApplied: 'non applicata:',
    resumed: 'Misato: riprende dopo la tua decisione',
    debrief: 'Resoconto:',
    queued: (n: number) => `In coda, ${n} prima.`,
    cancelled: 'Richiesta in coda annullata.',
    cancelFailed: 'Annullamento non riuscito:',
    since: 'dal',
    away: (done: number, failed: number, stopped: number, delivered: number) =>
      `Dalla tua ultima visita: ${done} fatte, ${failed} fallite, ${stopped} fermate, e Pen Pen ha consegnato ${delivered} promemoria.`,
  },
} as const;

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** The EVA class that ran the action: its ballot's executor, else the recorded instance; EVA-02 for older events. */
function evaOf(p: Record<string, unknown>): string {
  const instance = p.evaInstance as { evaClass?: unknown } | undefined;
  return str(p.executor || instance?.evaClass || 'eva-02').toUpperCase();
}

function shortSortie(id: string): string {
  return 'S-' + id.slice(0, 4).toUpperCase();
}

/** One event as its trace line, as live.js loadEvents words it; an event the trace does not show is null. */
export function traceLine(sortie: string, e: TraceEvent, language: CommsLanguage): TraceLine | null {
  const w = WORDS[language];
  const p = (e.payload ?? {}) as Record<string, unknown>;
  const base = (p.base as { name?: unknown } | undefined)?.name;
  const baseName = str(base) || w.mainBase;
  const line = (text: string, tone: CommsLine['tone'], who: CommsLine['who'], name?: string): TraceLine => ({
    key: `${sortie}:${e.sequence}`,
    at: Date.parse(e.created),
    sortie,
    chat: e.kind.startsWith('misato.'),
    who,
    text,
    tone,
    ...(name ? { name } : {}),
  });
  switch (e.kind) {
    case 'misato.request':
    case 'misato.answered':
      return line(`${w.owner} ${str(p.text)}`, 'none', 'you');
    case 'misato.asked':
      return line(`${w.asks} ${str(p.text)} · ${w.waitingAnswer}`, 'warn', 'misato');
    case 'misato.unanswered':
      return line(w.unanswered, 'warn', 'misato');
    case 'misato.reply':
      return line(`${w.misato} ${str(p.text)}`, 'ok', 'misato');
    case 'misato.resumed':
      return line(w.resumed, 'none', 'misato');
    case 'ballot': {
      const outcome = str(p.outcome);
      const tone = outcome === 'grant' ? 'ok' : outcome === 'reject' ? 'danger' : 'warn';
      return line(`${w.pattern} ${str(p.pattern).toUpperCase()} · ${outcome} · ${str(p.reason)}`, tone, 'magi');
    }
    case 'ballot.shadow':
      return line(
        `MAGI · ${str(p.seat)} (${w.shadow}): ${str(p.vote)}${p.reason ? ' — ' + str(p.reason) : ''}`,
        p.vote === 'reject' ? 'warn' : 'none',
        'magi',
      );
    case 'approval.requested':
      return line(`${w.card} ${str(p.reason)}`, 'warn', 'penpen');
    case 'action.done':
      return line(`${evaOf(p)}: ${str(p.tool)} ${w.done}`, 'ok', 'eva', evaOf(p));
    case 'action.failed':
      return line(`${evaOf(p)}: ${str(p.tool)} ${w.failed} · ${str(p.error)}`, 'danger', 'eva', evaOf(p));
    case 'kaji.forwarded':
      return line(`${w.forwarded} ${baseName}`, 'none', 'maya');
    case 'kaji.answered':
      return line(
        `${w.answered} ${baseName}${p.sortieId ? ` (${w.its} ${shortSortie(str(p.sortieId))})` : ''}`,
        'ok',
        'maya',
      );
    case 'kaji.result': {
      const outcome = str(p.outcome);
      const tone = outcome === 'grant' ? 'ok' : outcome === 'refused' || outcome === 'reject' ? 'danger' : 'none';
      return line(`${w.kaji} ${str(p.text)}`, tone, 'maya');
    }
    case 'misato.consult': {
      const pilot = (p.pilot as { name?: unknown } | undefined)?.name;
      const who = pilot ? `${w.pilot} ${str(pilot)}` : w.consultant;
      return line(`${who}${p.model ? ` (${str(p.model)})` : ''}: ${str(p.advice)}`, 'none', 'maya');
    }
    case 'skill.applied': {
      const tools = Array.isArray(p.tools) && p.tools.length ? ` · ${w.tools} ${p.tools.map(str).join(', ')}` : '';
      return line(`${w.skill} ${str(p.title)} · ${str(p.id)} ${str(p.version)}${tools}`, 'none', 'misato');
    }
    case 'skill.refused':
      return line(
        `${w.skillPrefix} ${str(p.title)} · ${str(p.id)} ${str(p.version)} ${w.notApplied} ${str(p.reason)}`,
        'warn',
        'misato',
      );
    case 'sortie.done':
    case 'sortie.failed':
      return line(`${w.debrief} ${e.kind.slice(7)}`, e.kind === 'sortie.done' ? 'ok' : 'danger', 'misato');
    default:
      return null;
  }
}

/**
 * A sortie's events as trace lines. A checklist card a granted misato.step returned rides on the next reply, as
 * live.js sortieSurfaces does.
 */
export function traceLines(sortie: string, events: readonly TraceEvent[], language: CommsLanguage): TraceLine[] {
  const lines: TraceLine[] = [];
  let surface: unknown;
  for (const e of events) {
    const p = (e.payload ?? {}) as { step?: { outcome?: string; result?: { surface?: { component?: string } } } };
    const card = p.step?.result?.surface;
    if (e.kind === 'misato.step' && p.step?.outcome === 'grant' && card?.component === 'nerv-checklist-card')
      surface = card;
    const line = traceLine(sortie, e, language);
    if (!line) continue;
    if (e.kind === 'misato.reply' && surface) line.surface = surface;
    lines.push(line);
  }
  return lines;
}

/** New lines into the trace: each key once, oldest first, the newest TRACE_LIMIT kept. */
export function mergeTrace(shown: readonly TraceLine[], added: readonly TraceLine[]): readonly TraceLine[] {
  const keys = new Set(shown.map((l) => l.key));
  const fresh = added.filter((l) => !keys.has(l.key) && keys.add(l.key));
  if (!fresh.length) return shown;
  return [...shown, ...fresh].sort((a, b) => a.at - b.at).slice(-TRACE_LIMIT);
}

/** The trace under its filter (live.js renderLog): all, the picked sortie with the chat, or the chat alone. */
export function filterTrace(lines: readonly TraceLine[], filter: TraceFilter, picked: string | null): TraceLine[] {
  if (filter === 'all') return [...lines];
  return lines.filter((l) => l.who === 'you' || l.chat || (filter === 'sortie' && !!picked && l.sortie === picked));
}

/** Which sorties' events to read: the five newest at first, later the open ones; the picked one always. */
export function tracedSorties(sorties: readonly SortieRow[], first: boolean, picked: string | null): string[] {
  const ids = (
    first ? sorties.slice(0, 5) : sorties.filter((s) => s.status === 'active' || s.status === 'waiting')
  ).map((s) => s.realId);
  if (picked && !ids.includes(picked)) ids.push(picked);
  return ids;
}

/** The queue position of a request this tab sent (live.js: shown when others are ahead). */
export function queueLine(ahead: number, language: CommsLanguage): CommsLine {
  return { who: 'misato', text: WORDS[language].queued(ahead), tone: 'warn' };
}

/** Cancel on the queue line: its outcome. */
export function cancelLine(error: string | null, language: CommsLanguage): CommsLine {
  const w = WORDS[language];
  return error
    ? { who: 'misato', text: `${w.cancelFailed} ${error}`, tone: 'danger' }
    : { who: 'misato', text: w.cancelled, tone: 'warn' };
}

export interface AwayRow {
  id: string;
  title: string;
  when: string;
  tone: 'ok' | 'danger' | 'warn';
}

export interface AwayDebrief {
  since: string;
  summary: string;
  rows: AwayRow[];
}

/** "While you were away" (live.js renderAway): what ended since the last visit, up to eight of them, newest first. */
export function awayDebrief(
  sorties: readonly SortieRow[],
  since: number,
  delivered: number,
  language: CommsLanguage,
  now: number,
): AwayDebrief {
  const w = WORDS[language];
  const ended = sorties.filter((s) => s.ended !== null && s.ended > since).sort((a, b) => b.ended! - a.ended!);
  const count = (status: string) => ended.filter((s) => s.status === status).length;
  const when = (at: number) => {
    const d = formatDate(new Date(at).toISOString(), language, { now: new Date(now) });
    return `${d.short} ${d.time}`;
  };
  return {
    since: `${w.since} ${when(since)}`,
    summary: w.away(count('done'), count('failed'), count('stood-down'), delivered),
    rows: ended.slice(0, 8).map((s) => ({
      id: s.realId,
      title: s.title,
      when: when(s.ended!),
      tone: s.status === 'done' ? 'ok' : s.status === 'failed' ? 'danger' : 'warn',
    })),
  };
}
