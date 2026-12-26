/**
 * F-130-T06: the sorties list and Misato's plan of the workspace, ported from the old dashboard (dashboard.js
 * renderSorties, sortiesEmpty, matchesSearch and renderDetail; live.js liveOlder and liveSearch) so both filter, page
 * and explain a sortie the same way. Plain TypeScript, no framework; Italian and English.
 */
import { shortId, type SortieRow, type SortieStatus } from './dashboard-view.ts';
import { formatDate, type DateLanguage } from './dates.ts';
import type { Speared } from './speared.ts';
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
    showAll: 'Show all',
    brief: 'the brief',
    from: (base: string) => `from ${base}`,
    patterns: { green: 'ran without a card', orange: 'asked the MAGI', blue: 'needed you' },
    searched: (q: string, found: string) => `“${q}” from the search in Sorties: ${found} here.`,
    action: (n: number) => `${n} ${n === 1 ? 'action' : 'actions'}`,
    spear: {
      button: 'Spear this sortie',
      yes: 'Spear it',
      no: 'Cancel',
      ask: (id: string) =>
        `Stop ${id}? Unused grants are revoked and waiting cards stood down. What already ran is not undone.`,
      done: (withdrawn: string) => `Stopped: ${withdrawn}.`,
      withdrawn: (grants: number, cards: number) =>
        `${grants} ${grants === 1 ? 'grant' : 'grants'} revoked, ${cards} ${cards === 1 ? 'card' : 'cards'} stood down`,
      already: 'Already done:',
      undo: (tool: string | null) => (tool ? `undo: ${tool}` : 'no undo'),
      nothing: 'Nothing had been changed yet.',
      ended: (id: string) => `${id} had already ended.`,
      left: (withdrawn: string) => `What it had left was withdrawn: ${withdrawn}.`,
      unchanged: 'Nothing was stopped or changed.',
      running: 'Still running, it may finish:',
      broken: 'Failed, it may have changed something:',
      remote: (n: number) =>
        `${n} ${n === 1 ? 'request for another base is' : 'requests for another base are'} being cancelled; ${n === 1 ? 'it' : 'they'} may still happen there.`,
      failed: 'Not stopped:',
    },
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
    showAll: 'Mostra tutte',
    brief: 'il brief',
    from: (base: string) => `da ${base}`,
    patterns: { green: 'eseguita senza scheda', orange: 'ha chiesto ai MAGI', blue: 'serviva a te' },
    searched: (q: string, found: string) => `“${q}” dalla ricerca in Sortite: ${found} qui.`,
    action: (n: number) => `${n} ${n === 1 ? 'azione' : 'azioni'}`,
    spear: {
      button: 'Ferma questa sortita',
      yes: 'Fermala',
      no: 'Annulla',
      ask: (id: string) =>
        `Fermare ${id}? I permessi non usati sono revocati e le schede in attesa ritirate. Ciò che è già stato fatto non si annulla.`,
      done: (withdrawn: string) => `Fermata: ${withdrawn}.`,
      withdrawn: (grants: number, cards: number) =>
        `${grants} ${grants === 1 ? 'permesso revocato' : 'permessi revocati'}, ${cards} ${cards === 1 ? 'scheda ritirata' : 'schede ritirate'}`,
      already: 'Già fatto:',
      undo: (tool: string | null) => (tool ? `si annulla con: ${tool}` : 'non si può annullare'),
      nothing: 'Niente era ancora cambiato.',
      ended: (id: string) => `${id} era già finita.`,
      left: (withdrawn: string) => `Ciò che aveva lasciato è stato ritirato: ${withdrawn}.`,
      unchanged: 'Niente è stato fermato o cambiato.',
      running: 'Ancora in corso, può finire:',
      broken: 'Fallito, può aver cambiato qualcosa:',
      remote: (n: number) =>
        n === 1
          ? '1 richiesta per un’altra base è in annullamento; può ancora avvenire lì.'
          : `${n} richieste per un’altra base sono in annullamento; possono ancora avvenire lì.`,
      failed: 'Non fermata:',
    },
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

const searchWords = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);

/** Whether a text has every word of the search box. */
export function hasWords(text: string, q: string): boolean {
  const low = text.toLowerCase();
  return searchWords(q).every((w) => low.includes(w));
}

/** dashboard.js matchesSearch: every word of the box in the sortie's code, title, reply or why. */
export function matchesSearch(s: SortieRow, q: string): boolean {
  return hasWords([s.id, s.title, s.reply, s.why].filter(Boolean).join(' '), q);
}

/** F-130-T42: a text cut where the searched words are, for the row to mark them. */
export function markWords(text: string, q: string): { text: string; hit: boolean }[] {
  const words = searchWords(q).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return [{ text, hit: false }];
  // A split on one group puts what matched at the odd places.
  return text
    .split(new RegExp(`(${words.join('|')})`, 'gi'))
    .map((part, i) => ({ text: part, hit: i % 2 === 1 }))
    .filter((part) => part.text);
}

/** F-130-T42: what Comms and Lilith say while the search in Sorties filters them too. */
export function searchNote(q: string, found: number, language: DateLanguage): string {
  const w = WORDS[language];
  return w.searched(q.trim(), `${found} ${w.match(found)}`);
}

/** F-130-T42: where a sortie came from; nothing for this base's own chat. */
export function originLabel(origin: string | undefined, language: DateLanguage, eva: boolean): string {
  if (origin === 'telegram') return 'Telegram';
  if (origin === 'brief') return eva ? 'Hyuga' : WORDS[language].brief;
  return origin?.startsWith('base:') ? WORDS[language].from(origin.slice(5)) : '';
}

/** "Pattern green: ran without a card", as the old rows' badges say it. */
export function patternLabel(pattern: string, language: DateLanguage): string {
  const meaning = (WORDS[language].patterns as Record<string, string>)[pattern];
  return `Pattern ${pattern}${meaning ? `: ${meaning}` : ''}`;
}

export function showAllLabel(language: DateLanguage): string {
  return WORDS[language].showAll;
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
  status: string;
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

/** F-130-T37: the words of stopping one sortie (live.js liveSpear). */
export function spearWords(language: DateLanguage) {
  return WORDS[language].spear;
}

/**
 * What POST /api/sorties/:id/spear did, from the sortie as read after it: what was done, what still runs, what failed,
 * and what another base may still do. An action that only read is left out.
 */
export function spearText(d: FeedSortieDetail, result: Speared, language: DateLanguage): string {
  const w = WORDS[language].spear;
  const actions = new Map(d.detail.map((a) => [a.id, a]));
  const far = result.remotePending ?? 0;
  if (result.ended) {
    const left = result.revoked || result.stoodDown ? w.left(w.withdrawn(result.revoked, result.stoodDown)) : '';
    return [w.ended(shortId(d.id)), left, far ? w.remote(far) : '', left || far ? '' : w.unchanged]
      .filter(Boolean)
      .join(' ');
  }
  // An action that handed work to another base is not done while that work has no answer.
  const handed = result.happened.filter((h) => h.tool === 'kaji.run').length;
  const said = { done: [] as string[], running: [] as string[], failed: [] as string[] };
  for (const h of result.happened) {
    const a = actions.get(h.actionId);
    if (a?.ballot.effect === 'read' || (h.tool === 'kaji.run' && far >= handed)) continue;
    if (a?.status === 'done') said.done.push(`${h.tool} (${w.undo(h.inverse)})`);
    else said[a?.status === 'failed' ? 'failed' : 'running'].push(h.tool);
  }
  const parts = [
    said.done.length ? `${w.already} ${said.done.join(', ')}.` : '',
    said.running.length ? `${w.running} ${said.running.join(', ')}.` : '',
    said.failed.length ? `${w.broken} ${said.failed.join(', ')}.` : '',
    far ? w.remote(far) : '',
  ].filter(Boolean);
  return [w.done(w.withdrawn(result.revoked, result.stoodDown)), ...(parts.length ? parts : [w.nothing])].join(' ');
}
