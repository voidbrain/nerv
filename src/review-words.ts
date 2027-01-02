/**
 * F-192-T04: what a review says, in each place it is said: the comment on GitHub, the owner's notice, and `nerv review`.
 * The repositories are public, so what a security review found, or a finding marked as one, is only counted there; the
 * words stay in NERV. Plain TypeScript.
 */
import type { LanguageCode } from './config.ts';
import { inItalian } from './notice-italian.ts';
import { REVIEW_LARGE_TOKENS, REVIEW_TRIES, reviewStand, type ReviewFinding, type ReviewRow } from './pr-reviews.ts';

type Tool = { buildComment(v: { verdict: string; head: string; kind: string; findings: string }): string };
// A computed specifier: the tool is plain JavaScript beside the sources (and copied into the install folder).
const tool = (): Promise<Tool> => import(new URL('../tools/post-review.mjs', import.meta.url).href) as Promise<Tool>;

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** No name in a finding calls anybody on GitHub. */
const quiet = (words: string) => words.replace(/@/g, '@\u200b').replace(/\s+/g, ' ').trim();
const kept = (row: Pick<ReviewRow, 'class'>, f: ReviewFinding) => row.class === 'security' || f.security;

/** The comment with the verdict, in the one shape of tools/post-review.mjs. */
export async function verdictComment(row: ReviewRow): Promise<string> {
  const open = row.findings.filter((f) => !kept(row, f));
  const closed = row.findings.length - open.length;
  const lines = open.map(
    (f, i) => `${i + 1}. ${f.blocking ? 'Must be mended' : 'Note'}: ${quiet(f.where)}: ${quiet(f.what)}`,
  );
  if (closed)
    lines.push(
      `${lines.length ? '\n' : ''}${many(closed, 'finding')} not written here; the owner has the words in NERV.`,
    );
  const by = `Read by ${row.model ?? 'a reader'}, run ${row.reader ?? 'unknown'}. Built by ${row.builders.join(', ')}.`;
  return (await tool()).buildComment({
    verdict: row.state === 'approved' ? 'APPROVE' : 'CHANGES',
    head: row.head,
    kind: row.class,
    findings: [...(lines.length ? lines : ['None.']), '', by].join('\n'),
  });
}

const name = (row: Pick<ReviewRow, 'repo' | 'pr'>) => `${row.repo}#${row.pr}`;

/** The owner's notice of a review that found something he must read in NERV. */
export function keptNotice(row: ReviewRow, language: LanguageCode): string | null {
  const n = row.findings.filter((f) => kept(row, f)).length;
  if (!n) return null;
  return language === 'it'
    ? `La revisione di ${name(row)} ha ${n === 1 ? 'un punto' : `${n} punti`} che su GitHub non è scritto. Leggi con: nerv review show ${name(row)}.`
    : `The review of ${name(row)} has ${many(n, 'finding')} that GitHub does not show. Read with: nerv review show ${name(row)}.`;
}

export function lateNotice(row: ReviewRow, language: LanguageCode): string {
  return language === 'it'
    ? `La revisione di ${name(row)} non è ancora iniziata: ${row.note ? inItalian(row.note) : 'aspetta il suo turno'}. Finché manca, la modifica non viene integrata.`
    : `The review of ${name(row)} has not begun yet: ${row.note ?? 'it waits for its turn'}. Until it is there, the change does not land.`;
}

export function failedNotice(row: ReviewRow, language: LanguageCode): string {
  const tries = row.tries > 1 ? (language === 'it' ? ` in ${row.tries} tentativi` : ` in ${row.tries} tries`) : '';
  return language === 'it'
    ? `La revisione di ${name(row)} non è riuscita${tries}: ${row.note ? inItalian(row.note) : 'nessuna risposta'}. La modifica non viene integrata. Riprova con: nerv review again ${name(row)}.`
    : `The review of ${name(row)} failed${tries}: ${row.note ?? 'no answer'}. The change does not land. Try again with: nerv review again ${name(row)}.`;
}

/** Many reviews that are late, or that failed, in one message. */
export function manyNotice(what: 'late' | 'failed', rows: readonly ReviewRow[], language: LanguageCode): string {
  const which = rows.map(name).join(', ');
  const why = rows[0]!.note;
  if (language === 'it')
    return `${rows.length} revisioni ${what === 'late' ? 'non sono ancora iniziate' : 'non sono riuscite'}: ${which}${why ? ` (la prima: ${inItalian(why)})` : ''}. Finché mancano, queste modifiche non vengono integrate.`;
  return `${rows.length} reviews ${what === 'late' ? 'have not begun yet' : 'failed'}: ${which}${why ? ` (the first: ${why})` : ''}. Until they are there, these changes do not land.`;
}

const millions = (n: number) => (n / 1e6).toFixed(1);

/** The day's tokens passed the plan; `big`: the reviews of that day that used more than 3 million each, named with their change. */
export function budgetNotice(
  tokens: number,
  budget: number,
  language: LanguageCode,
  big: readonly ReviewRow[] = [],
): string {
  const m = (n: number) => `${Math.round(n / 1e6)}`;
  const named = big.map((r) => `${name(r)} (${millions(r.tokens)})`).join(', ');
  return language === 'it'
    ? `Le revisioni delle ultime 24 ore hanno usato ${m(tokens)} milioni di token, più dei ${m(budget)} previsti per un giorno.${named ? ` Oltre 3 milioni ciascuna: ${named}.` : ''} Continuano: NERV te lo dice una volta ogni 24 ore.`
    : `The reviews of the last 24 hours used ${m(tokens)} million tokens, more than the ${m(budget)} million planned for a day.${named ? ` Over 3 million each: ${named}.` : ''} They go on: NERV tells you once in 24 hours.`;
}

/** F-192-T20: one review used more than 3 million tokens; told once, and it goes on. */
export function largeNotice(row: ReviewRow, language: LanguageCode): string {
  const [n, m] = [millions(row.tokens), REVIEW_LARGE_TOKENS / 1e6];
  return language === 'it'
    ? `La revisione di ${name(row)} ha usato ${n} milioni di token, più dei ${m} che dovrebbero bastare. Non si è fermata per questo.`
    : `The review of ${name(row)} used ${n} million tokens, more than the ${m} million one should need. This did not stop it.`;
}

/** F-192-T21: the use of the subscription cannot be read, and reviews go on slower. */
export function unreadNotice(language: LanguageCode): string {
  return language === 'it'
    ? "NERV non riesce a leggere l'uso dell'abbonamento Claude da più di 30 minuti: le revisioni vanno avanti più piano, una alla volta."
    : 'NERV cannot read the use of the Claude subscription for over 30 minutes: reviews go on slower, one at a time.';
}

/** One review as `nerv review list` prints it. */
export function reviewLine(row: ReviewRow, now: Date): string {
  const stand = reviewStand(row, now);
  const words: Record<typeof stand, string> = {
    approved: 'approved',
    changes: `asks for changes (${many(row.findings.length, 'finding')})`,
    failed: `failed after ${many(row.tries, 'try').replace('trys', 'tries')}`,
    running: `running since ${row.started?.slice(11, 16)} UTC`,
    stuck: `stuck since ${row.started?.slice(0, 16)} UTC`,
    waiting: 'waiting',
    late: `late, asked ${row.asked.slice(0, 16)} UTC`,
  };
  const said = row.state === 'gone' ? 'no longer needed' : words[stand];
  const tries = row.tries > 1 && row.state !== 'failed' ? `, try ${row.tries} of ${REVIEW_TRIES}` : '';
  return [
    `${name(row)} ${row.head.slice(0, 8)}`,
    row.class,
    `${said}${tries}`,
    ...(row.model
      ? [
          row.tokens > REVIEW_LARGE_TOKENS
            ? `${row.model}, ${millions(row.tokens)} million tokens, a large review`
            : `${row.model}, ${row.tokens} tokens`,
        ]
      : []),
    ...(row.note ? [row.note] : []),
  ].join(' · ');
}

/** `nerv review show`: the reviews of one PR with every word of theirs. For the owner's eyes: not for GitHub. */
export function reviewText(rows: readonly ReviewRow[], now: Date): string {
  return rows
    .map((row) =>
      [
        reviewLine(row, now),
        ...(row.why ? [`  ${row.why}`] : []),
        ...row.findings.map(
          (f) =>
            `  - ${f.blocking ? 'must be mended' : 'note'}${f.security ? ', security' : ''}: ${f.where}: ${f.what}`,
        ),
      ].join('\n'),
    )
    .join('\n');
}
