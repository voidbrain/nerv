/** B-516-T16: Health's line while GitHub's hourly request limit is short. Plain TypeScript, for the page too. */
import { formatDate, type DateLanguage } from './dates.ts';
import type { HealthRow } from './health-view.ts';

const WORDS = {
  en: {
    label: 'GitHub request limit',
    text: (left: number, time: string) => `nearly used up · ${left} requests left, renews at ${time}`,
    hint: "Nothing to do. The lists of pull requests wait until then and show what was read last; opening a job's pull request and landing go first.",
  },
  it: {
    label: 'Limite di richieste a GitHub',
    text: (left: number, time: string) => `quasi esaurito · ${left} richieste rimaste, si rinnova alle ${time}`,
    hint: "Non serve fare nulla. Gli elenchi delle pull request aspettano fino ad allora e mostrano l'ultima lettura; l'apertura della pull request di un lavoro e l'atterraggio hanno la precedenza.",
  },
} satisfies Record<DateLanguage, unknown>;

/** `left` is the doctor's `github`: null while there is room (src/github-limit.ts). */
export function githubRow(left: unknown, language: DateLanguage): HealthRow[] {
  const { remaining, resetAt } = (left ?? {}) as { remaining?: unknown; resetAt?: unknown };
  if (typeof remaining !== 'number' || typeof resetAt !== 'number') return [];
  const w = WORDS[language];
  const { time } = formatDate(new Date(resetAt).toISOString(), language);
  return [{ key: 'github', label: w.label, tone: 'warn', text: w.text(remaining, time), hint: w.hint }];
}
