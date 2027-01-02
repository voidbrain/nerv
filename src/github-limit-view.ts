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

const SPEND_WORDS = {
  en: {
    label: 'GitHub spending, last hour',
    rest: 'the rest',
    left: (left: number, time: string) => `${left} left, renews at ${time}`,
    hint: 'Each asker with the points it spent; the rest is what GitHub counted beyond them.',
  },
  it: {
    label: 'Spesa verso GitHub, ultima ora',
    rest: 'il resto',
    left: (left: number, time: string) => `${left} rimaste, si rinnova alle ${time}`,
    hint: 'Ogni richiedente con i punti spesi; il resto è ciò che GitHub ha contato oltre a loro.',
  },
} satisfies Record<DateLanguage, unknown>;

/** `spend` is the doctor's `githubSpend` (src/github-spend.ts): each spender from the largest down, the rest, what is left. */
function spendRow(spend: unknown, language: DateLanguage): HealthRow[] {
  const s = (spend ?? {}) as {
    spenders?: { who: string; points: number }[];
    rest?: number;
    left?: number | null;
    resetAt?: number | null;
  };
  if (!Array.isArray(s.spenders) || !s.spenders.length) return [];
  const w = SPEND_WORDS[language];
  const parts = s.spenders.map((x) => `${x.who} ${x.points}`);
  if (s.rest) parts.push(`${w.rest} ${s.rest}`);
  if (typeof s.left === 'number' && typeof s.resetAt === 'number')
    parts.push(w.left(s.left, formatDate(new Date(s.resetAt).toISOString(), language).time));
  return [{ key: 'github-spend', label: w.label, tone: 'ok', text: parts.join(' · '), hint: w.hint }];
}

/** The doctor's GitHub rows: the limit while it is short, and who spent it in the last hour. */
export function limitRows(doctor: Record<string, unknown>, language: DateLanguage): HealthRow[] {
  return [...githubRow(doctor['github'], language), ...spendRow(doctor['githubSpend'], language)];
}

/** `left` is the doctor's `github`: null while there is room (src/github-limit.ts). */
function githubRow(left: unknown, language: DateLanguage): HealthRow[] {
  const { remaining, resetAt } = (left ?? {}) as { remaining?: unknown; resetAt?: unknown };
  if (typeof remaining !== 'number' || typeof resetAt !== 'number') return [];
  const w = WORDS[language];
  const { time } = formatDate(new Date(resetAt).toISOString(), language);
  return [{ key: 'github', label: w.label, tone: 'warn', text: w.text(remaining, time), hint: w.hint }];
}
