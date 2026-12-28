/** F-260-T01, B-516-T16: the waiting line of a queue that holds for GitHub's checks. Plain TypeScript. */
import { clockWhen, type DateLanguage } from './dates.ts';
import type { Waiting } from './github-busy.ts';

const WORDS = {
  en: {
    busy: (n: number) => `GitHub is busy: ${n} ${n === 1 ? 'check' : 'checks'} waiting`,
    counted: (at: string) => `, counted at ${at}; `,
    renews: (at: string) => `GitHub answers again at ${at}`,
    used: "GitHub's request limit is used up",
  },
  it: {
    busy: (n: number) => `GitHub è occupato: ${n} ${n === 1 ? 'controllo' : 'controlli'} in attesa`,
    counted: (at: string) => `, contati alle ${at}; `,
    renews: (at: string) => `GitHub risponde di nuovo alle ${at}`,
    used: 'il limite di richieste a GitHub è esaurito',
  },
};

/** The checks that wait, and, while GitHub's request limit is used up, when they were counted and when it renews. */
export function busyWait({ count, kept }: Waiting, language: DateLanguage, now: Date, timeZone?: string): string {
  const w = WORDS[language];
  if (!kept) return w.busy(count);
  const at = (ms: number) => clockWhen(new Date(ms).toISOString(), language, { now, timeZone });
  return w.busy(count) + w.counted(at(kept.at)) + (kept.renews ? w.renews(at(kept.renews)) : w.used);
}
