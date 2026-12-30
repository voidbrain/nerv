import { formatDate } from '../../src/dates.ts';
import type { Forecast, Speed } from '../../src/forecast.ts';
import { MIN_SAMPLES } from '../../src/step-actuals.ts';
import type { NewCount } from '../../src/work-hours.ts';

/** F-258-T10: what the forecast says about real and estimated hours. */
export const measuredWords = {
  it: {
    tlRatio: 'ore reali / stimate',
    tlFewSamples: 'troppo pochi passi misurati',
    tlNoSamples: 'ancora nessun passo misurato',
    tlWaitApart: 'le ore contano solo il lavoro; le date aggiungono l’attesa del rilascio',
    ffDraftNoDate:
      'Bozza salvata; di quanti giorni arriva prima non si sa: {why}. Conferma invia la proposta di riordino; Scarta torna all’ordine di prima.',
    rvNoDayYet: 'ancora senza data',
  },
  en: {
    tlRatio: 'actual / estimated hours',
    tlFewSamples: 'too few measured steps',
    tlNoSamples: 'no samples yet',
    tlWaitApart: 'hours count the work only; dates add the wait to land',
    ffDraftNoDate:
      'Draft saved; how many days sooner is not known: {why}. Confirm sends the reorder proposal; Discard goes back to the order before.',
    rvNoDayYet: 'no date yet',
  },
};

/** The measured ratios with how many steps stand behind them, or that there are too few, or none yet. */
export const ratioText = (s: Speed, t: Record<'tlRatio' | 'tlFewSamples' | 'tlNoSamples', string>): string =>
  s.samples >= MIN_SAMPLES
    ? `${t.tlRatio} ×${s.medianRatio.toFixed(2)}–×${s.highRatio.toFixed(2)} (${s.samples})`
    : `${t.tlRatio} ×1–×1.5 (${s.samples ? `${t.tlFewSamples}: ${s.samples}` : t.tlNoSamples})`;

const NO_DATE = {
  it: {
    few: 'non ci sono ancora abbastanza passi finiti per una data: {n} su {of}',
    reading: 'ancora nessuna data: i passi finiti si stanno ancora leggendo',
    failed: 'nessuna data: i passi finiti non si sono potuti leggere',
  },
  en: {
    few: 'not enough finished steps yet for a date: {n} of {of}',
    reading: 'no date yet: the finished steps are still being read',
    failed: 'no date: the finished steps could not be read',
  },
};
/** In place of every date of a forecast that rests on too few measured steps; empty when it has dates. */
export const noDateText = (f: Pick<Forecast, 'tooFew' | 'unread'>, language: 'it' | 'en'): string =>
  f.tooFew === undefined
    ? ''
    : NO_DATE[language][f.unread ?? 'few'].replace('{n}', String(f.tooFew)).replace('{of}', String(MIN_SAMPLES));

const NEW_COUNT = {
  it: {
    since: 'Dal {on} le ore rimaste contano il tempo di lavoro reale degli agenti.',
    all: 'Il lavoro aperto oggi è {now} h; contato come prima era {before} h.',
    shown: 'Il lavoro aperto mostrato qui è {now} h; contato come prima era {before} h.',
    not: 'La differenza non è lavoro finito.',
    one: 'Un passo aperto prima non aveva ore.',
    many: '{n} passi aperti prima non avevano ore.',
  },
  en: {
    since: 'Since {on} the hours left count the real working time of the agents.',
    all: 'The work open today is {now} h; counted as before it was {before} h.',
    shown: 'The open work shown here is {now} h; counted as before it was {before} h.',
    not: 'The difference is not finished work.',
    one: '1 open step had no hours before.',
    many: '{n} open steps had no hours before.',
  },
};
/** Whole hours; a small figure keeps a decimal, and a smaller one two. */
const figure = (h: number) => String(h >= 10 ? Math.round(h) : h >= 0.1 ? Math.round(h * 10) / 10 : h);

/**
 * F-258-T10: that the way of counting changed, on which day, and the old figure for the same open work; `filtered`: the
 * page shows only some of it.
 */
export function newCountText(c: NewCount, language: 'it' | 'en', filtered = false): string {
  const w = NEW_COUNT[language];
  return [
    w.since,
    ...(c.now || c.before ? [filtered ? w.shown : w.all, w.not] : []),
    ...(c.none ? [c.none === 1 ? w.one : w.many] : []),
  ]
    .join(' ')
    .replace('{on}', formatDate(c.on, language).short)
    .replace('{now}', figure(c.now))
    .replace('{before}', figure(c.before))
    .replace('{n}', String(c.none));
}
