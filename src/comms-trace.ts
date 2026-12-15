/**
 * F-130-T26: the Misato and Maya trace of the workspace's Comms panel, ported from the old dashboard's live.js
 * (loadEvents, renderLog and its All, This sortie and Chat filter) so both show the same lines. A sortie's events
 * (GET /api/sorties/<id>/events) become trace lines: requests, questions and replies, MAGI ballots, approval cards,
 * EVA actions, the Kaji line of a forwarded request, pilot advice, skills and the debrief. A reply carries the
 * checklist surface its plan produced. Plain TypeScript, no framework: the component only draws these lines.
 */
import type { ChecklistSurface } from '../shared/surface.ts';
import type { CommsLanguage, CommsTone } from './comms-view.ts';
import { shortId } from './dashboard-view.ts';

/** One event of a sortie, as GET /api/sorties/<id>/events sends it, with the sortie it belongs to. */
export interface TraceEvent {
  sortieId: string;
  sequence: number;
  kind: string;
  created: string;
  payload?: unknown;
}

/** A checklist card a plan step produced (the surface the reply shows under it), as the list tools made it. */
export type TraceSurface = ChecklistSurface;

export interface TraceLine {
  key: string;
  /** Milliseconds, for the order and the clock. */
  at: number;
  /** you, misato, maya, magi, penpen or an EVA class in lower case (eva-02). */
  who: string;
  text: string;
  tone: CommsTone;
  /** The short sortie id (S-…), empty for a line typed in this tab. */
  sortie: string;
  /** A conversation line (a Misato event or something said in this tab): the Chat filter keeps it. */
  chat: boolean;
  surface?: TraceSurface;
}

export type TraceFilter = 'all' | 'sortie' | 'chat';
export const TRACE_FILTERS: readonly TraceFilter[] = ['all', 'sortie', 'chat'];
/** At most this many lines are kept, as live.js. */
export const TRACE_KEEP = 300;
/** At most this many lines are shown, as live.js. */
export const TRACE_SHOWN = 150;

const WORDS = {
  en: {
    asks: (t: string) => `Misato asks: ${t} · waiting for your answer`,
    unanswered: 'No answer within 24 hours',
    ballot: (pattern: string, outcome: string, reason: string) => `MAGI: Pattern ${pattern} · ${outcome} · ${reason}`,
    card: (reason: string) => `Approval card: ${reason}`,
    decided: (decision: string, source: string) => `Owner ${decision} (${source})`,
    done: (eva: string, tool: string) => `${eva}: ${tool} done`,
    failed: (eva: string, tool: string, error: string) => `${eva}: ${tool} failed · ${error}`,
    shadow: (seat: string, vote: string, reason: string) =>
      `MAGI · ${seat} (shadow, after the decision): ${vote}${reason ? ' — ' + reason : ''}`,
    mainBase: 'the main base',
    forwarded: (base: string) => `Kaji line · forwarded to ${base}`,
    answered: (base: string, remote: string) => `Kaji line · answered by ${base}${remote ? ` (its ${remote})` : ''}`,
    kaji: (text: string) => `Kaji line · ${text}`,
    pilot: (name: string) => `Pilot ${name}`,
    consultant: 'Consultant',
    skill: (title: string, id: string) => `Skill: ${title} · ${id}`,
    tools: 'tools',
    skillRefused: (title: string, id: string, reason: string) => `Skill ${title} · ${id} not applied: ${reason}`,
    resumed: 'Resuming after your decision',
    debrief: (outcome: string) => `Debrief: ${outcome}`,
    queued: (n: number) => `Queued, ${n} ahead.`,
    cancelled: 'Queued request cancelled.',
    cancelFailed: (m: string) => `Cancel queued failed: ${m}`,
    filters: { all: 'All', sortie: 'This sortie', chat: 'Chat only' },
    empty: {
      all: 'No messages yet. Ask Misato something below: its steps, the MAGI votes and its reply show here.',
      sortie: 'Nothing for this sortie yet. Pick another one in Sorties, or choose All.',
      chat: 'No chat yet. Ask Misato something below.',
    },
  },
  it: {
    asks: (t: string) => `Misato chiede: ${t} · aspetta la tua risposta`,
    unanswered: 'Nessuna risposta entro 24 ore',
    ballot: (pattern: string, outcome: string, reason: string) => `MAGI: Pattern ${pattern} · ${outcome} · ${reason}`,
    card: (reason: string) => `Scheda di approvazione: ${reason}`,
    decided: (decision: string, source: string) => `Decisione: ${decision} (${source})`,
    done: (eva: string, tool: string) => `${eva}: ${tool} fatto`,
    failed: (eva: string, tool: string, error: string) => `${eva}: ${tool} fallito · ${error}`,
    shadow: (seat: string, vote: string, reason: string) =>
      `MAGI · ${seat} (ombra, dopo la decisione): ${vote}${reason ? ' — ' + reason : ''}`,
    mainBase: 'la base principale',
    forwarded: (base: string) => `Linea Kaji · inoltrata a ${base}`,
    answered: (base: string, remote: string) =>
      `Linea Kaji · ha risposto ${base}${remote ? ` (la sua ${remote})` : ''}`,
    kaji: (text: string) => `Linea Kaji · ${text}`,
    pilot: (name: string) => `Pilota ${name}`,
    consultant: 'Consulente',
    skill: (title: string, id: string) => `Skill: ${title} · ${id}`,
    tools: 'strumenti',
    skillRefused: (title: string, id: string, reason: string) => `Skill ${title} · ${id} non applicata: ${reason}`,
    resumed: 'Riprendo dopo la tua decisione',
    debrief: (outcome: string) => `Debriefing: ${outcome === 'done' ? 'fatto' : 'fallito'}`,
    queued: (n: number) => `In coda, ${n} prima.`,
    cancelled: 'Richiesta in coda annullata.',
    cancelFailed: (m: string) => `Annullamento non riuscito: ${m}`,
    filters: { all: 'Tutto', sortie: 'Questa sortita', chat: 'Solo chat' },
    empty: {
      all: 'Ancora nessun messaggio. Chiedi qualcosa a Misato qui sotto: i suoi passi, i voti dei MAGI e la risposta compaiono qui.',
      sortie: 'Ancora niente per questa sortita. Scegline un’altra in Sortite, o scegli Tutto.',
      chat: 'Ancora nessuna chat. Chiedi qualcosa a Misato qui sotto.',
    },
  },
} as const;

type Payload = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const named = (v: unknown) => str((v as { name?: unknown } | null)?.name);

/** The EVA class that ran an action: its ballot's executor, else the recorded instance; EVA-02 for older events. */
function evaOf(p: Payload): string {
  const instance = (p.evaInstance as { evaClass?: unknown } | undefined)?.evaClass;
  return str(p.executor || instance || 'eva-02').toUpperCase();
}

/** The checklist a granted plan step produced, if any, passed on whole: bx-surface checks its version too. */
function checklistOf(p: Payload): TraceSurface | undefined {
  const step = p.step as { outcome?: unknown; result?: { surface?: { component?: unknown } } } | null;
  const surface = step?.outcome === 'grant' ? step.result?.surface : undefined;
  return surface?.component === 'nerv-checklist-card' ? (surface as TraceSurface) : undefined;
}

/** One event as a trace line (who, text, tone), or null for the events the trace leaves out. */
function lineOf(kind: string, p: Payload, language: CommsLanguage): [string, string, CommsTone] | null {
  const w = WORDS[language];
  switch (kind) {
    case 'misato.request':
    case 'misato.answered':
      return ['you', str(p.text), 'none'];
    case 'misato.asked':
      return ['misato', w.asks(str(p.text)), 'warn'];
    case 'misato.unanswered':
      return ['misato', w.unanswered, 'warn'];
    case 'misato.reply':
      return ['misato', str(p.text), 'ok'];
    case 'misato.resumed':
      return ['misato', w.resumed, 'none'];
    case 'ballot': {
      const outcome = str(p.outcome);
      const tone = outcome === 'grant' ? 'ok' : outcome === 'reject' ? 'danger' : 'warn';
      return ['magi', w.ballot(str(p.pattern).toUpperCase(), outcome, str(p.reason)), tone];
    }
    case 'ballot.shadow':
      return ['magi', w.shadow(str(p.seat), str(p.vote), str(p.reason)), p.vote === 'reject' ? 'warn' : 'none'];
    case 'approval.requested':
      return ['penpen', w.card(str(p.reason)), 'warn'];
    case 'action.done':
      return [evaOf(p).toLowerCase(), w.done(evaOf(p), str(p.tool)), 'ok'];
    case 'action.failed':
      return [evaOf(p).toLowerCase(), w.failed(evaOf(p), str(p.tool), str(p.error)), 'danger'];
    case 'kaji.forwarded':
      return ['maya', w.forwarded(named(p.base) || w.mainBase), 'none'];
    case 'kaji.answered': {
      const remote = p.sortieId ? shortId(str(p.sortieId)) : '';
      return ['maya', w.answered(named(p.base) || w.mainBase, remote), 'ok'];
    }
    case 'kaji.result': {
      const tone = p.outcome === 'grant' ? 'ok' : p.outcome === 'refused' || p.outcome === 'reject' ? 'danger' : 'none';
      return ['maya', w.kaji(str(p.text)), tone];
    }
    case 'misato.consult': {
      const who = named(p.pilot) ? w.pilot(named(p.pilot)) : w.consultant;
      return ['maya', `${who}${p.model ? ` (${str(p.model)})` : ''}: ${str(p.advice)}`, 'none'];
    }
    case 'skill.applied': {
      const tools = Array.isArray(p.tools) && p.tools.length ? ` · ${w.tools} ${p.tools.map(str).join(', ')}` : '';
      return ['misato', w.skill(str(p.title), `${str(p.id)} ${str(p.version)}`) + tools, 'none'];
    }
    case 'skill.refused':
      return ['misato', w.skillRefused(str(p.title), `${str(p.id)} ${str(p.version)}`, str(p.reason)), 'warn'];
    case 'sortie.done':
    case 'sortie.failed':
      return ['misato', w.debrief(kind.slice(7)), kind === 'sortie.done' ? 'ok' : 'danger'];
  }
  if (kind.startsWith('approval.')) {
    return ['you', w.decided(kind.slice(9), str(p.source)), kind === 'approval.approve' ? 'ok' : 'danger'];
  }
  return null;
}

/**
 * The trace lines of the loaded events, oldest first, at most TRACE_KEEP. A reply shows the checklist that an earlier
 * granted step of its sortie produced, as live.js.
 */
export function traceLines(events: readonly TraceEvent[], language: CommsLanguage): TraceLine[] {
  // The ledger's event sequence is one count for every sortie: lines at the same moment keep the order they happened.
  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);
  const checklists = new Map<string, TraceSurface>();
  const lines: TraceLine[] = [];
  for (const e of ordered) {
    const p = (e.payload ?? {}) as Payload;
    if (e.kind === 'misato.step') {
      const surface = checklistOf(p);
      if (surface) checklists.set(e.sortieId, surface);
    }
    const line = lineOf(e.kind, p, language);
    if (!line) continue;
    const surface = e.kind === 'misato.reply' ? checklists.get(e.sortieId) : undefined;
    lines.push({
      key: `${e.sortieId}:${e.sequence}`,
      at: Date.parse(e.created),
      who: line[0],
      text: line[1],
      tone: line[2],
      sortie: shortId(e.sortieId),
      chat: e.kind.startsWith('misato.'),
      ...(surface ? { surface } : {}),
    });
  }
  return lines.sort((a, b) => a.at - b.at).slice(-TRACE_KEEP);
}

/** The lines a filter shows, newest TRACE_SHOWN: This sortie keeps the picked sortie and the chat, Chat only the chat. */
export function filterTrace<L extends TraceLine>(lines: readonly L[], filter: TraceFilter, picked: string): L[] {
  const chat = (l: TraceLine) => l.who === 'you' || l.chat;
  return lines
    .filter(
      (l) =>
        filter === 'all' ||
        (filter === 'sortie' && ((picked && l.sortie === picked) || chat(l))) ||
        (filter === 'chat' && chat(l)),
    )
    .slice(-TRACE_SHOWN);
}

/** The speaker's name for a trace line: the crew in the page's language, an EVA by its class. */
export function traceSpeaker(who: string, language: CommsLanguage): string {
  if (who === 'you') return language === 'it' ? 'Tu' : 'You';
  if (who === 'magi') return 'MAGI';
  if (who === 'penpen') return 'Pen Pen';
  if (who === 'misato' || who === 'maya') return who === 'misato' ? 'Misato' : 'Maya';
  return who.toUpperCase();
}

export function filterLabel(filter: TraceFilter, language: CommsLanguage): string {
  return WORDS[language].filters[filter];
}

export function traceEmpty(filter: TraceFilter, language: CommsLanguage): string {
  return WORDS[language].empty[filter];
}

/** A request waiting in the queue (GET /api/queue) as live.js says it, or null when it is not queued behind others. */
export function queuedLine(queue: unknown, requestId: string, language: CommsLanguage): string | null {
  const list = (queue as { queued?: unknown } | null)?.queued;
  const entry = Array.isArray(list)
    ? (list as { id?: unknown; ahead?: unknown }[]).find((q) => q && q.id === requestId)
    : undefined;
  const ahead = typeof entry?.ahead === 'number' ? entry.ahead : 0;
  return ahead > 0 ? WORDS[language].queued(ahead) : null;
}

export function cancelledLine(language: CommsLanguage, failure?: string): { text: string; tone: CommsTone } {
  const w = WORDS[language];
  return failure === undefined
    ? { text: w.cancelled, tone: 'warn' }
    : { text: w.cancelFailed(failure), tone: 'danger' };
}
