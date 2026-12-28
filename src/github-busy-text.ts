/** F-260-T01, B-516-T16: the waiting line of a queue that holds for GitHub's checks. Plain TypeScript. */
import { clockWhen, type DateLanguage } from './dates.ts';
import type { Waiting } from './github-busy.ts';

const WORDS = {
  en: {
    busy: (n: number) => `GitHub is busy: ${n} ${n === 1 ? 'check' : 'checks'} waiting`,
    counted: (at: string) => `, counted at ${at}; `,
    renews: (at: string) => `GitHub answers again at ${at}`,
    long: (since: string, n: number, oldest: string) =>
      `The queues start nothing since ${since} because GitHub is busy: ${n} checks wait for a runner on GitHub, the oldest in a run from ${oldest}.`,
    again: ' The queues start again by themselves once fewer checks wait',
    look: '; if the number does not fall, look at the runners on GitHub.',
    old: (at: string, renews: string | null) =>
      ` They were counted ${at}: GitHub's request limit is used up${renews ? ` and renews ${renews}` : ''}, and then they are counted again.`,
    used: "GitHub's request limit is used up",
  },
  it: {
    busy: (n: number) => `GitHub è occupato: ${n} ${n === 1 ? 'controllo' : 'controlli'} in attesa`,
    counted: (at: string) => `, contati alle ${at}; `,
    renews: (at: string) => `GitHub risponde di nuovo alle ${at}`,
    long: (since: string, n: number, oldest: string) =>
      `Le code non avviano nulla da ${since} perché GitHub è occupato: ${n} controlli aspettano un runner su GitHub, il più vecchio in un'esecuzione da ${oldest}.`,
    again: ' Le code ripartono da sole quando i controlli in attesa calano',
    look: '; se il numero non scende, guarda i runner su GitHub.',
    old: (at: string, renews: string | null) =>
      ` Sono stati contati ${at}: il limite di richieste a GitHub è esaurito${renews ? ` e si rinnova ${renews}` : ''}, poi vengono contati di nuovo.`,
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

/** The notice of a hold that went on for long; `when` says a time with its day. */
export function busyLong(
  waiting: Waiting,
  language: DateLanguage,
  since: number,
  when: (at: number) => string,
): string {
  const w = WORDS[language];
  const { count, oldest, kept } = waiting;
  const head = w.long(when(since), count, when(oldest ?? since));
  if (!kept) return head + w.again + w.look;
  return `${head}${w.old(when(kept.at), kept.renews ? when(kept.renews) : null)}${w.again}.`;
}
