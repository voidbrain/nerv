/**
 * F-130-T09: Coming up and model usage of the workspace, ported from the old dashboard (live.js renderNext, usageView,
 * renderBudget and the strip's Model usage tile) so both read the reminders, the request queue and the recorded model
 * calls the same way. Accounting is page-scoped: unknown calls are counted apart and currencies are never combined.
 * Plain TypeScript, no framework; Italian and English.
 */
import type { DateLanguage } from './dates.ts';
import type { UsageRecord } from './model-usage.ts';

/** Model calls per page, as live.js. */
export const USAGE_PAGE = 5;

export interface UsagePage {
  items: (UsageRecord & { sequence: number })[];
  next: number | null;
}

/** GET /api/queue: the requests waiting for a free runner. */
export interface QueueStatus {
  queued: { id: string; title: string; ahead: number; enqueuedAt: string }[];
}

const WORDS = {
  en: {
    unavailable: 'unavailable',
    noCost: 'Cost unavailable',
    estimated: 'estimated',
    none: 'Accounting unavailable until a recorded page loads.',
    subtotal: (s: string) => `Priced subtotal on this page: ${s}. `,
    noPriced: 'No priced calls on this page. ',
    unknown: (n: number) => `${n} call(s) with unavailable cost.`,
    empty: 'No recorded model calls. Ask Misato to start one.',
    noProvider: 'No provider call',
    unknownOutcome: 'Outcome and usage unknown',
    noReturned: 'returned model unavailable',
    requested: 'Requested',
    reported: 'provider reported',
    estimatedTokens: 'estimated',
    tokens: (i: string, o: string, r: string, w: string, src: string) =>
      `Input: ${i} · output: ${o} · cache read: ${r} · cache write: ${w} (${src})`,
    noTokens: 'Tokens unavailable',
    priceAsOf: 'price as of',
    calls: (n: number) => `${n} calls`,
    loaded: 'Loaded page',
    refreshFailed: 'Accounting refresh unavailable',
    ahead: (n: number) => (n ? `queued · ${n} ahead` : 'queued · next'),
    remindersLine: (n: number, of: number) => `Next ${n} of ${of} reminders`,
  },
  it: {
    unavailable: 'non disponibile',
    noCost: 'Costo non disponibile',
    estimated: 'stimato',
    none: 'Contabilità non disponibile finché non si carica una pagina registrata.',
    subtotal: (s: string) => `Subtotale con prezzo in questa pagina: ${s}. `,
    noPriced: 'Nessuna chiamata con prezzo in questa pagina. ',
    unknown: (n: number) => `${n} chiamata/e con costo non disponibile.`,
    empty: 'Nessuna chiamata ai modelli registrata. Chiedi a Misato di avviarne una.',
    noProvider: 'Nessuna chiamata al fornitore',
    unknownOutcome: 'Esito e uso sconosciuti',
    noReturned: 'modello restituito non disponibile',
    requested: 'Richiesto',
    reported: 'dal fornitore',
    estimatedTokens: 'stimati',
    tokens: (i: string, o: string, r: string, w: string, src: string) =>
      `Ingresso: ${i} · uscita: ${o} · cache letta: ${r} · cache scritta: ${w} (${src})`,
    noTokens: 'Token non disponibili',
    priceAsOf: 'prezzo al',
    calls: (n: number) => `${n} chiamate`,
    loaded: 'Pagina caricata',
    refreshFailed: 'Aggiornamento della contabilità non disponibile',
    ahead: (n: number) => (n ? `in coda · ${n} prima` : 'in coda · prossima'),
    remindersLine: (n: number, of: number) => `Prossimi ${n} di ${of} promemoria`,
  },
} satisfies Record<DateLanguage, unknown>;

export interface UsageRow {
  id: string;
  title: string;
  operation: string;
  started: string;
  requested: string;
  tokens: string;
  cost: string;
}

/** live.js usageView: the page's heading and one row per recorded call. */
export function usageView(page: UsagePage | null, language: DateLanguage): { heading: string; rows: UsageRow[] } {
  const w = WORDS[language];
  if (!page) return { heading: w.none, rows: [] };
  const totals = new Map<string, number>();
  let unknown = 0;
  for (const r of page.items) {
    if (r.cost.status === 'estimated')
      totals.set(r.cost.price.currency, (totals.get(r.cost.price.currency) ?? 0) + r.cost.amount);
    else if (r.state !== 'not-called') unknown++;
  }
  const summary = [...totals].map(([currency, amount]) => `${currency} ${amount.toFixed(6)}`).join(' · ');
  const heading = page.items.length ? (summary ? w.subtotal(summary) : w.noPriced) + w.unknown(unknown) : w.empty;
  const count = (n: number | null) => (n === null ? w.unavailable : String(n));
  const rows = page.items.map((r): UsageRow => {
    const o = r.observation;
    return {
      id: r.id,
      title: o
        ? `${o.route} · ${o.returnedModel || w.noReturned}`
        : r.state === 'not-called'
          ? w.noProvider
          : w.unknownOutcome,
      operation: r.operation,
      started: r.started,
      requested: o ? `${w.requested}: ${o.requestedModel} · ${o.outcome} · ${o.durationMs} ms` : '',
      tokens: o
        ? w.tokens(
            count(o.inputTokens),
            count(o.outputTokens),
            count(o.cacheReadTokens),
            count(o.cacheWriteTokens),
            o.estimated ? w.estimatedTokens : w.reported,
          )
        : w.noTokens,
      cost:
        r.cost.status === 'estimated'
          ? `${r.cost.price.currency} ${r.cost.amount.toFixed(6)} ${w.estimated} · ${w.priceAsOf} ${r.cost.price.asOf} · ${r.cost.price.source}`
          : w.noCost,
    };
  });
  return { heading, rows };
}

/** The strip's Model usage tile (live.js renderQuestions). */
export function usageTile(
  page: UsagePage | null,
  failed: boolean,
  language: DateLanguage,
): { value: string; detail: string } {
  const w = WORDS[language];
  return {
    value: page ? w.calls(page.items.length) : '—',
    detail: failed ? w.refreshFailed : `${w.loaded} · ${usageView(page, language).heading}`,
  };
}

/** A queued request's line: how many wait before it. */
export function queuedLine(ahead: number, language: DateLanguage): string {
  return WORDS[language].ahead(ahead);
}

/** Coming up's count line (live.js renderNext). */
export function remindersLine(shown: number, pending: number, language: DateLanguage): string {
  return WORDS[language].remindersLine(shown, Math.max(shown, pending));
}
