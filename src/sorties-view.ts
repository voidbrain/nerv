/**
 * F-130-T06: the sorties list and Misato's plan of the workspace, ported from the old dashboard (dashboard.js
 * renderSorties, sortiesEmpty, matchesSearch and renderDetail; live.js liveOlder and liveSearch) so both filter, page
 * and explain a sortie the same way. Plain TypeScript, no framework; Italian and English.
 */
import type { SortieRow, SortieStatus } from './dashboard-view.ts';
import { formatDate, type DateLanguage } from './dates.ts';
import { SYNC_THRESHOLD, seatLabel, syncFormula } from './needs-view.ts';

export const SORTIE_FILTERS = ['all', 'active', 'waiting', 'done', 'problem'] as const;
export type SortieFilter = (typeof SORTIE_FILTERS)[number];

/** Older pages and search matches: 50 at a time, as live.js. */
export const SORTIE_PAGE = 50;

const WORDS = {
  en: {
    filters: { all: 'All', active: 'Active', waiting: 'Waiting', done: 'Done', problem: 'Problems' },
    names: { all: '', active: 'active', waiting: 'waiting', done: 'done', problem: 'failed or stopped' },
    badge: { waiting: 'needs you', active: 'active', done: 'done', failed: 'failed', 'stood-down': 'stood down' },
    inFlight: 'in flight',
    shown: 'shown',
    match: (n: number) => (n === 1 ? 'match' : 'matches'),
    none: 'No sorties yet. Ask Misato, or message Aoba on Telegram: each request becomes a sortie here.',
    noMatch: (q: string, f: string) =>
      `No sortie matches “${q}” in all history${f ? ` among the ${f} ones` : ''}. Try another word, or press Esc in the box to clear it.`,
    noneOf: (f: string) => `No ${f} sorties right now.`,
    action: (n: number) => `${n} ${n === 1 ? 'action' : 'actions'}`,
  },
  it: {
    filters: { all: 'Tutte', active: 'Attive', waiting: 'In attesa', done: 'Fatte', problem: 'Problemi' },
    names: { all: '', active: 'attive', waiting: 'in attesa', done: 'fatte', problem: 'fallite o fermate' },
    badge: { waiting: 'serve a te', active: 'attiva', done: 'fatta', failed: 'fallita', 'stood-down': 'fermata' },
    inFlight: 'in volo',
    shown: 'mostrate',
    match: (n: number) => (n === 1 ? 'corrispondenza' : 'corrispondenze'),
    none: 'Ancora nessuna sortita. Chiedi a Misato, o scrivi ad Aoba su Telegram: ogni richiesta diventa una sortita qui.',
    noMatch: (q: string, f: string) =>
      `Nessuna sortita corrisponde a “${q}” in tutta la storia${f ? ` tra quelle ${f}` : ''}. Prova un’altra parola, o premi Esc nella casella per svuotarla.`,
    noneOf: (f: string) => `Nessuna sortita tra quelle ${f} adesso.`,
    action: (n: number) => `${n} ${n === 1 ? 'azione' : 'azioni'}`,
  },
} satisfies Record<DateLanguage, unknown>;

export function filterLabel(f: SortieFilter, language: DateLanguage): string {
  return WORDS[language].filters[f];
}

export function statusBadge(status: SortieStatus, language: DateLanguage): string {
  return WORDS[language].badge[status];
}

export function actionCount(n: number, language: DateLanguage): string {
  return WORDS[language].action(n);
}

/** dashboard.js renderSorties: which sorties a filter keeps. */
export function inFilter(s: SortieRow, f: SortieFilter): boolean {
  if (f === 'all') return true;
  if (f === 'problem') return s.status === 'failed' || s.status === 'stood-down';
  return s.status === f;
}

/** dashboard.js matchesSearch: every word of the box in the sortie's code, title or why. */
export function matchesSearch(s: SortieRow, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = [s.id, s.title, s.why].filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
}

/** live.js poll: the newest sorties, the older pages loaded and the search's matches, once each, newest first. */
export function mergeSorties(...lists: readonly (readonly SortieRow[])[]): SortieRow[] {
  const byId = new Map<string, SortieRow>();
  for (const list of lists) for (const s of list) if (!byId.has(s.realId)) byId.set(s.realId, s);
  return [...byId.values()].sort((a, b) => b.created.localeCompare(a.created));
}

/** The panel's count line: "2 in flight · 20 shown", or the matches while searching. */
export function sortiesLine(all: readonly SortieRow[], listed: number, q: string, language: DateLanguage): string {
  const w = WORDS[language];
  const flying = all.filter((s) => s.status === 'active' || s.status === 'waiting').length;
  return `${flying} ${w.inFlight} · ${q.trim() ? `${listed} ${w.match(listed)}` : `${all.length} ${w.shown}`}`;
}

/** dashboard.js sortiesEmpty: why the list is empty. */
export function sortiesEmpty(total: number, f: SortieFilter, q: string, language: DateLanguage): string {
  const w = WORDS[language];
  if (!total) return w.none;
  if (q.trim()) return w.noMatch(q.trim(), w.names[f]);
  return w.noneOf(w.names[f]);
}

/** GET /api/sorties/:id: the sortie with each action, its ballot and its status. */
export interface FeedSortieDetail {
  id: string;
  title: string;
  source: string;
  detail: {
    id: string;
    tool: string;
    args: Record<string, unknown>;
    status: string;
    durationMs?: number;
    ballot: {
      effect: string;
      pattern: string;
      executor: string;
      outcome: string;
      reason: string;
      sync?: { value: number; inputs: Record<string, unknown> };
      verdicts?: { seat: string; vote: string; reason: string; shadow?: boolean }[];
    };
  }[];
}

export interface PlanView {
  actions: { id: string; n: number; tool: string; args: string; status: string }[];
  current: {
    tool: string;
    effect: string;
    pattern: string;
    executor: string;
    outcome: string;
    tone: 'ok' | 'warn' | 'danger';
    reason: string;
    sync: { value: number; ok: boolean; formula: string } | null;
    threshold: number;
    verdicts: { seat: string; vote: string; text: string }[];
  } | null;
}

/** dashboard.js renderDetail: the plan (one action at a time) and the current action's ballot. */
export function planView(d: FeedSortieDetail, language: DateLanguage, eva = false): PlanView {
  const actions = d.detail.map((a, i) => ({
    id: a.id,
    n: i + 1,
    tool: a.tool,
    args: JSON.stringify(a.args),
    status: a.status.toUpperCase(),
  }));
  const a = d.detail[d.detail.length - 1];
  if (!a) return { actions, current: null };
  const b = a.ballot;
  return {
    actions,
    current: {
      tool: a.tool,
      effect: b.effect,
      pattern: b.pattern,
      executor: b.executor,
      outcome: b.outcome,
      tone: b.outcome === 'grant' ? 'ok' : b.outcome === 'reject' ? 'danger' : 'warn',
      reason: b.reason,
      sync: b.sync
        ? { value: b.sync.value, ok: b.sync.value >= SYNC_THRESHOLD, formula: syncFormula(b.sync.inputs, language) }
        : null,
      threshold: SYNC_THRESHOLD,
      verdicts: (b.verdicts ?? []).map((v) => ({
        seat: v.seat,
        vote: v.vote,
        text: `${seatLabel(v.seat, language, eva)}${v.shadow ? ' ' + (language === 'it' ? '(ombra)' : '(shadow)') : ''}: ${v.reason}`,
      })),
    },
  };
}

/** B-405: when a sortie started, as the old rows say it: the time today, "yesterday" and the time, or the day and the time. */
export function rowWhen(started: number, now: number, language: DateLanguage): string {
  const at = new Date(started);
  const { short, time } = formatDate(at.toISOString(), language, { now: new Date(now) });
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (at.toDateString() === today.toDateString()) return time;
  return `${at.toDateString() === yesterday.toDateString() ? (language === 'it' ? 'ieri' : 'yesterday') : short} ${time}`;
}
