// What the River and the Timeline say of a queue: its wait for open pull requests (F-185-T12) and its budget. Plain TypeScript.
import { stillText } from './job-rules.ts';
import type { BatchBudget, PrWait } from './queues.ts';

/** F-185-T42: a full repository whose steps a queue passes over. The queue works, so nothing here says that it waits. */
const PASSED = {
  en: '{repo} is passed over: {n} {kind}, limit {limit}. The queue takes steps of other projects.',
  it: '{repo} è saltato: {n} {kind}, limite {limit}. La coda prende passi di altri progetti.',
};
const KIND = { en: ['ready PRs', 'draft PRs'], it: ['PR pronte', 'PR in bozza'] } as const;
const PASSED_UNKNOWN = {
  en: '{repo} is passed over: its open PRs cannot be counted. The queue takes steps of other projects.',
  it: '{repo} è saltato: le sue PR aperte non si possono contare. La coda prende passi di altri progetti.',
};

/** F-185-T12: a queue's open PR wait in the page's words, its repository by `name`. */
export function prWaitText(
  w: PrWait,
  name: string,
  words: { rvPrWait: string; rvPrWaitUnknown: string; rvPrWaitDrafts: string },
  language: 'en' | 'it' = 'en',
): string {
  if (w.passed)
    return (w.open === null ? PASSED_UNKNOWN : PASSED)[language]
      .replace('{repo}', name)
      .replace('{n}', String(w.draftCap === undefined ? w.open : (w.drafts ?? 0)))
      .replace('{kind}', KIND[language][w.draftCap === undefined ? 0 : 1])
      .replace('{limit}', String(w.draftCap ?? w.limit));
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
