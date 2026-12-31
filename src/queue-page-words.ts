// What the River and the Timeline say of a queue: its wait for open pull requests (F-185-T12) and its budget. Plain TypeScript.
import { stillText } from './job-rules.ts';
import type { BatchBudget, PrWait } from './queues.ts';

/** F-185-T42: after the wait of a full repository whose steps a queue passes over. */
const GOES_ON = {
  en: 'meanwhile the queue takes steps of other projects',
  it: 'intanto la coda prende passi di altri progetti',
};

/** F-185-T12: a queue's open PR wait in the page's words, its repository by `name`. */
export function prWaitText(
  w: PrWait,
  name: string,
  words: { rvPrWait: string; rvPrWaitUnknown: string; rvPrWaitDrafts: string },
  language: 'en' | 'it' = 'en',
): string {
  if (w.passed) {
    const { passed: _, ...full } = w;
    return `${prWaitText(full, name, words, language)} · ${GOES_ON[language]}`;
  }
  if (w.open === null) return words.rvPrWaitUnknown.replace('{repo}', name).replace('{why}', w.why ?? '');
  const [text, n, limit] =
    w.draftCap !== undefined ? [words.rvPrWaitDrafts, w.drafts ?? 0, w.draftCap] : [words.rvPrWait, w.open, w.limit];
  const said = text.replace('{repo}', name).replace('{n}', String(n)).replace('{limit}', String(limit));
  return said + stillText(w, language);
}

/** F-185-T17: the budget and its basis in the page's words, the queue by `name`. */
export function batchBudgetText(
  b: BatchBudget,
  name: string,
  words: { tlBudget: string; tlBudgetDefault: string; decimalMark: string },
): string {
  const num = (h: number) => String(Math.round(h * 100) / 100).replace('.', words.decimalMark);
  return (b.batches.length ? words.tlBudget : words.tlBudgetDefault)
    .replace('{queue}', name)
    .replace('{h}', num(b.hours))
    .replace('{list}', b.batches.map(num).join('; '));
}
