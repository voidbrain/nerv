/** B-602: the River's words for what a queue waits for or stops at, in both languages. Plain TypeScript. */
import type { DateLanguage } from './dates.ts';

/** B-602: the words for a card NERV has yet to make (opencode-local). */
export const APPROVAL_NEXT: Record<DateLanguage, string> = {
  en: 'asks for your approval next',
  it: 'sta per chiedere la tua approvazione',
};

/** B-602: the queue's own words when it waits for the owner's Save (src/queue-supervisor.ts `needsSave`). */
export const NEEDS_SAVE: Record<DateLanguage, string> = {
  en: 'waits for your Save: press Save in the River',
  it: 'aspetta il tuo Salva: premi Salva nel River',
};

/** B-602: the same for a queue's head, where no card of it is drawn. */
export const JOBS_USED: Record<DateLanguage, string> = { en: 'jobs used up', it: 'job finiti' };

/**
 * B-602: that a queue stops after the `n` jobs its limit leaves of a larger batch; with none left, the queue's own words
 * for it (src/queue-supervisor.ts `jobsUsed`, B-604): only a Save gives it new ones.
 */
export const STOPS_AFTER: Record<DateLanguage, (n: number) => string> = {
  en: (n) =>
    n === 0
      ? 'its jobs are used up: a Save in the River gives it new ones'
      : n === 1
        ? 'stops after this job'
        : `stops after these ${n} jobs`,
  it: (n) =>
    n === 0
      ? 'i suoi job sono finiti: un Salva nel River gliene dà di nuovi'
      : n === 1
        ? 'si ferma dopo questo job'
        : `si ferma dopo questi ${n} job`,
};
