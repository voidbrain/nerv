import { formatDate } from '../../src/dates.ts';
import type { Speed } from '../../src/forecast.ts';

/** F-258-T10: what the forecast says about real and estimated hours. */
export const measuredWords = {
  it: {
    tlRatio: 'ore reali / stimate',
    tlFewSamples: 'troppo pochi passi misurati',
    tlNoSamples: 'ancora nessun passo misurato',
    tlWaitApart: 'le ore contano solo il lavoro; le date aggiungono l’attesa del rilascio',
  },
  en: {
    tlRatio: 'actual / estimated hours',
    tlFewSamples: 'too few measured steps',
    tlNoSamples: 'no samples yet',
    tlWaitApart: 'hours count the work only; dates add the wait to land',
  },
};

/** The measured ratios with how many steps stand behind them, or that there are too few, or none yet. */
export const ratioText = (s: Speed, t: Record<'tlRatio' | 'tlFewSamples' | 'tlNoSamples', string>): string =>
  s.samples >= 5
    ? `${t.tlRatio} ×${s.medianRatio.toFixed(2)}–×${s.highRatio.toFixed(2)} (${s.samples})`
    : `${t.tlRatio} ×1–×1.5 (${s.samples ? `${t.tlFewSamples}: ${s.samples}` : t.tlNoSamples})`;

const NEW_COUNT = {
  it: 'Dal {on} le ore rimaste contano il tempo di lavoro reale degli agenti. Il lavoro aperto oggi è {now} h; contato come prima era {before} h. La differenza non è lavoro finito.',
  en: 'Since {on} the hours left count the real working time of the agents. The work open today is {now} h; counted as before it was {before} h. The difference is not finished work.',
};

/** F-258-T10: that the way of counting changed, on which day, and the old figure for the same open work. */
export const newCountText = (c: { on: string; now: number; before: number }, language: 'it' | 'en'): string =>
  NEW_COUNT[language]
    .replace('{on}', formatDate(c.on, language).short)
    .replace('{now}', String(Math.round(c.now)))
    .replace('{before}', String(Math.round(c.before)));
