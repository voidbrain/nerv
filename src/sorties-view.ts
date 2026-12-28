/**
 * F-130-T06: the sorties list and Misato's plan of the workspace, ported from the old dashboard (dashboard.js
 * renderSorties, sortiesEmpty, matchesSearch and renderDetail; live.js liveOlder and liveSearch) so both filter, page
 * and explain a sortie the same way. Plain TypeScript, no framework; Italian and English.
 */
import { mapStatus, shortId, type SortieRow, type SortieStatus } from './dashboard-view.ts';
import { formatDate, type DateLanguage } from './dates.ts';
import type { SortieStory } from './sortie-story.ts';
import type { Speared } from './speared.ts';
import { formatDurationMs, formatSortieTimings, type ModelRound, type SortieTiming } from './timing.ts';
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
    terminal: 'terminal',
    panel: 'panel',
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
    /** F-257-T02: a failed sortie is sent again. */
    again: {
      button: 'Retry request',
      busy: 'Sending again',
      failed: 'Not sent again:',
      sent: (id: string, n: number) => `Sent again as ${id}, attempt ${n}.`,
      waits: 'It waits for your approval.',
      not: 'It did not start:',
    },
    /** F-130-T41: the request an ended sortie left for another base. */
    recall: {
      button: (n: number) => (n === 1 ? 'Cancel that request' : 'Cancel those requests'),
      yes: 'Cancel it',
      no: 'Keep it',
      ask: (n: number) =>
        n === 1
          ? 'Cancel the request for another base? It may still happen there.'
          : 'Cancel the requests for another base? They may still happen there.',
      waiting: (n: number) =>
        `${n} ${n === 1 ? 'request for another base has' : 'requests for another base have'} no answer yet.`,
    },
    story: {
      who: { misato: 'Misato, from a chat', hyuga: 'the brief', owner: 'you, as a direct action' },
      started: (who: string, status: string) => `Started by ${who} · ${status}`,
      status: {
        waiting: 'waiting for you',
        active: 'running',
        done: 'done',
        failed: 'failed',
        'stood-down': 'stopped',
      },
      generic: 'Generic pilot',
      advice: (who: string) => `Advised by ${who} before Misato planned (advice only, no vote)`,
      timings: 'Timings:',
      round: { consultant: 'Consultant thinking', misato: 'Misato thinking' },
      reply: 'Reply:',
      empty: {
        waiting: 'Misato is planning. No actions yet.',
        active: 'Misato is planning. No actions yet.',
        failed: 'The sortie failed before any action ran.',
        'stood-down': 'The sortie stopped before any action ran.',
        done: 'No actions: Misato answered without using a tool.',
      },
      far: (base: string, status: SortieStatus) =>
        `${status === 'failed' ? 'No answer received from' : status === 'active' || status === 'waiting' ? 'Waiting for' : 'Answered on'} ${base}. No actions ran on this base.`,
      inspect: (base: string) => `Inspect on ${base}`,
      again: (base: string) => `Read again from ${base}`,
      reading: (base: string) => `Reading from ${base}`,
      failed: (base: string) => `Could not inspect on ${base}:`,
      none: (base: string) => `No tool actions ran on ${base}.`,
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
    terminal: 'terminale',
    panel: 'pannello',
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
    again: {
      button: 'Ripeti la richiesta',
      busy: 'Invio di nuovo',
      failed: 'Non inviata di nuovo:',
      sent: (id: string, n: number) => `Inviata di nuovo come ${id}, tentativo ${n}.`,
      waits: 'Aspetta la tua approvazione.',
      not: 'Non è partita:',
    },
    recall: {
      button: (n: number) => (n === 1 ? 'Annulla quella richiesta' : 'Annulla quelle richieste'),
      yes: 'Annullala',
      no: 'Lasciala',
      ask: (n: number) =>
        n === 1
          ? 'Annullare la richiesta per un’altra base? Può ancora avvenire lì.'
          : 'Annullare le richieste per un’altra base? Possono ancora avvenire lì.',
      waiting: (n: number) =>
        `${n} ${n === 1 ? 'richiesta per un’altra base non ha' : 'richieste per un’altra base non hanno'} ancora risposta.`,
    },
    story: {
      who: { misato: 'Misato, da una chat', hyuga: 'il brief', owner: 'te, come azione diretta' },
      started: (who: string, status: string) => `Avviata da ${who} · ${status}`,
      status: { waiting: 'aspetta te', active: 'in corso', done: 'fatta', failed: 'fallita', 'stood-down': 'fermata' },
      generic: 'Pilota generico',
      advice: (who: string) => `Consigliata da ${who} prima del piano di Misato (solo un consiglio, nessun voto)`,
      timings: 'Tempi:',
      round: { consultant: 'Il consulente pensa', misato: 'Misato pensa' },
      reply: 'Risposta:',
      empty: {
        waiting: 'Misato fa il piano. Ancora nessuna azione.',
        active: 'Misato fa il piano. Ancora nessuna azione.',
        failed: 'La sortita è fallita prima di ogni azione.',
        'stood-down': 'La sortita è stata fermata prima di ogni azione.',
        done: 'Nessuna azione: Misato ha risposto senza usare strumenti.',
      },
      far: (base: string, status: SortieStatus) =>
        `${status === 'failed' ? `Nessuna risposta da ${base}` : status === 'active' || status === 'waiting' ? `Aspetta ${base}` : `Ha risposto ${base}`}. Nessuna azione su questa base.`,
      inspect: (base: string) => `Guarda su ${base}`,
      again: (base: string) => `Rileggi da ${base}`,
      reading: (base: string) => `Leggo da ${base}`,
      failed: (base: string) => `Non letta su ${base}:`,
      none: (base: string) => `Nessuno strumento usato su ${base}.`,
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

/** F-130-T42: where a sortie came from; under Eva, as on the old page, this base's own channels too (B-405-T03). */
export function originLabel(origin: string | undefined, language: DateLanguage, eva: boolean): string {
  if (origin === 'telegram') return 'Telegram';
  if (origin === 'page') return eva ? 'dashboard' : '';
  if (origin === 'terminal' || origin === 'panel') return eva ? WORDS[language][origin] : '';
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
  waiting?: number;
  question?: { text: string; expires: string };
  why?: string;
  timings?: SortieTiming[];
  rounds?: ModelRound[];
  story?: SortieStory;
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
  actions: { id: string; n: number; tool: string; args: string; status: string; took: string }[];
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

const voteText = (v: { seat: string; reason: string; shadow?: boolean }, language: DateLanguage, eva: boolean) =>
  `${seatLabel(v.seat, language, eva)}${v.shadow ? ' ' + (language === 'it' ? '(ombra)' : '(shadow)') : ''}: ${v.reason}`;

/** dashboard.js renderDetail: the plan (one action at a time) and the current action's ballot. */
export function planView(d: FeedSortieDetail, language: DateLanguage, eva = false): PlanView {
  const actions = d.detail.map((a, i) => ({
    id: a.id,
    n: i + 1,
    tool: a.tool,
    args: JSON.stringify(a.args),
    status: a.status.toUpperCase(),
    took: a.durationMs === undefined ? '' : formatDurationMs(a.durationMs),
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
        text: voteText(v, language, eva),
      })),
    },
  };
}

/** F-130-T41: what the plan tells beside its actions, as live.js renderDetail and dashboard.js withRounds did. */
export interface PlanStory {
  who: string;
  advice: string;
  timings: string;
  /** Why it has no actions; empty when it has some. */
  empty: string;
  reply: string;
  /** The rows of the plan in order: a model round, or the action with that id. */
  rows: { action?: string; round?: string }[];
  /** The base that has the rest, with its sortie once it answered. */
  forwarded: { id: string; name: string; sortieId: string } | null;
}

export function planStory(d: FeedSortieDetail, language: DateLanguage): PlanStory {
  const w = WORDS[language].story;
  const { advisor, forwarded, reply } = d.story ?? {};
  const status = mapStatus({ status: d.status, waiting: d.waiting ?? 0, question: d.question });
  const who = d.source === 'misato' || d.source === 'hyuga' ? d.source : 'owner';
  const rounds = (d.rounds ?? []).map((r) => ({
    of: r.actionId,
    round: [w.round[r.role], r.model, formatDurationMs(r.durationMs)].filter(Boolean).join(' · '),
  }));
  // A round is written when its step is, after the action it proposed: a round that names its action goes before it.
  const rows: PlanStory['rows'] = [];
  for (const a of d.detail) {
    const own = rounds.findIndex((r) => r.of === a.id);
    if (own >= 0) rows.push(...rounds.splice(0, own + 1).map(({ round }) => ({ round })));
    rows.push({ action: a.id });
  }
  rows.push(...rounds.map(({ round }) => ({ round })));
  return {
    who: w.started(w.who[who], w.status[status]),
    advice: advisor ? w.advice([advisor.name ?? w.generic, advisor.model].filter(Boolean).join(' · ')) : '',
    timings: d.timings?.length ? `${w.timings} ${formatSortieTimings(d.timings, language)}` : '',
    empty: d.detail.length ? '' : forwarded ? w.far(forwarded.base.name, status) : w.empty[status],
    reply: reply ? `${w.reply} ${reply}` : '',
    rows,
    forwarded: forwarded?.sortieId ? { ...forwarded.base, sortieId: forwarded.sortieId } : null,
  };
}

/** The words of stopping a sortie, or of cancelling what an ended one left at another base; null: nothing to stop. */
export function stopWords(d: FeedSortieDetail, language: DateLanguage) {
  const { spear, recall } = WORDS[language];
  if (d.status === 'open') return { button: spear.button, yes: spear.yes, no: spear.no, ask: spear.ask(shortId(d.id)) };
  const n = d.story?.far?.waiting ?? 0;
  return n ? { button: recall.button(n), yes: recall.yes, no: recall.no, ask: recall.ask(n) } : null;
}

/** What an ended sortie still has at another base. */
export function farText(d: FeedSortieDetail, language: DateLanguage): string {
  const { waiting = 0, cancelling = 0 } = (d.status === 'open' ? undefined : d.story?.far) ?? {};
  const { spear, recall } = WORDS[language];
  return [waiting ? recall.waiting(waiting) : '', cancelling ? spear.remote(cancelling) : ''].filter(Boolean).join(' ');
}

/** GET /api/bases/:id/sorties/:id: the sortie as the base that ran it tells it. */
export interface FarSortie {
  base: { id: string; name: string };
  sortie: FeedSortieDetail;
}

export function farWords(base: string, language: DateLanguage) {
  const w = WORDS[language].story;
  return {
    inspect: w.inspect(base),
    again: w.again(base),
    reading: w.reading(base),
    failed: w.failed(base),
    none: w.none(base),
  };
}

export function farView(f: FarSortie, language: DateLanguage, eva = false) {
  const { sortie } = f;
  const status = mapStatus({ status: sortie.status, waiting: sortie.waiting ?? 0, question: sortie.question });
  return {
    line: [WORDS[language].story.status[status], sortie.why].filter(Boolean).join(' · '),
    actions: sortie.detail.map((a) => ({
      id: a.id,
      tool: a.tool,
      ballot: `${a.ballot.pattern} · ${a.ballot.outcome} (${a.ballot.executor})`,
      votes: (a.ballot.verdicts ?? []).map((v) => ({ seat: v.seat, vote: v.vote, text: voteText(v, language, eva) })),
    })),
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

/** F-257-T02: the words of sending a failed sortie again. */
export function againWords(language: DateLanguage) {
  return WORDS[language].again;
}

/** The answer of POST /api/sorties/:id/retry (RetriedSortie, src/store-sorties.ts), as the page reads it. */
export interface SentAgain {
  sortieId: string;
  attempt: number;
  outcome: string;
  reason: string;
}

/** F-257-T02: the new attempt, and that it waits for the owner. */
export function againText(r: SentAgain, language: DateLanguage): string {
  const w = WORDS[language].again;
  return `${w.sent(shortId(r.sortieId), r.attempt)} ${r.outcome === 'approval' ? w.waits : `${w.not} ${r.reason}`}`;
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

/** B-405-T03: what a sortie cost, as the old page wrote it; nothing where the ledger has no cost. */
export function sortieCost(spent: number | undefined): string {
  return spent ? `$${spent.toFixed(3)}` : '';
}
