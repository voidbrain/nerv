// What the River and the Timeline say of a queue: its wait for open pull requests (F-185-T12) and its budget. Plain TypeScript.
import { stillText } from './job-rules.ts';
import type { BatchBudget, PrWait } from './queues.ts';

/** F-185-T12: a queue's open PR wait in the page's words, its repository by `name`. */
export function prWaitText(
  w: PrWait,
  name: string,
  words: Record<
    | 'rvPrWait'
    | 'rvPrWaitUnknown'
    | 'rvPrWaitDrafts'
    | 'rvPrWaitAll'
    | 'rvPrOver'
    | 'rvPrOverUnknown'
    | 'rvPrOverDrafts'
    | 'rvPrOverAll',
    string
  >,
  language: 'en' | 'it' = 'en',
): string {
  // F-185-T42: a full repository the queue passes over. Nothing here says that the queue waits: it may be at work.
  const [ready, drafts, unknown] = w.passed
    ? [w.all ? words.rvPrOverAll : words.rvPrOver, words.rvPrOverDrafts, words.rvPrOverUnknown]
    : [w.all ? words.rvPrWaitAll : words.rvPrWait, words.rvPrWaitDrafts, words.rvPrWaitUnknown];
  if (w.open === null) return unknown.replace('{repo}', name).replace('{why}', w.why ?? '');
  const [text, n, limit] = w.draftCap !== undefined ? [drafts, w.drafts ?? 0, w.draftCap] : [ready, w.open, w.limit];
  const said = text.replace('{repo}', name).replace('{n}', String(n)).replace('{limit}', String(limit));
  const still = stillText(w, language);
  return said.includes('{still}') ? said.replace('{still}', still) : said + still;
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
