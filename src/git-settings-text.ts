/**
 * F-239-T02: the question about a repository's shared Git settings after a stop that interrupted a coding job, in the
 * owner's words (src/shared-git-config.ts finds it, src/git-settings.ts asks it). The page draws the same words. Plain
 * TypeScript.
 */
import type { DateLanguage } from './dates.ts';

export type GitSettingsAnswer = 'keep' | 'restore';

/** A key whose values differ; a value only where both can hold no secret (on or off), `null` for a key that is not there. */
export interface GitSettingsKey {
  key: string;
  before?: string | null;
  now?: string | null;
}
export interface GitSettingsQuestion {
  /** The repository's id, or its folder's name where only that is known. */
  repo: string;
  /** What was compared, as one word: an answer counts only for what it was asked about. */
  id: string;
  /** The answers that are possible: none is given for settings git cannot read, or that nobody kept. */
  answers: GitSettingsAnswer[];
  /** The first `MAX_KEYS` of them; `more` counts the rest. None when only their order differs. */
  keys: GitSettingsKey[];
  more: number;
  /** The settings of now, those of before, and NERV's copy, whose removal by hand keeps those of now. */
  files: { now: string; before: string; copy: string };
  /** The copy cannot be read. */
  damaged: boolean;
}

export const GIT_SETTINGS_WORDS = {
  en: {
    keep: 'Keep the settings of now',
    restore: 'Go back to those of before',
    title: 'Which Git settings does {repo} keep?',
    or: 'or',
    ask: 'Git settings of {repo}: answer on the dashboard, {answers}.',
    byHand: 'Git settings of {repo}: NERV has no answer to offer.',
    why: 'The settings file changed around a stop that interrupted a coding job, and NERV cannot tell who changed it. Until you answer, no job starts there and nothing is pushed or landed; then all goes on by itself.',
    keys: 'What differs: {keys}.',
    order: 'Only their order differs, and it counts.',
    unreadable: 'Git cannot read the settings of now.',
    more: 'and {n} more',
    change: '{key} ({before}, now {now})',
    none: 'not set',
    damaged:
      'NERV\'s copy "{copy}" is damaged. {how}, or repair the settings by hand in "{now}" and then delete that copy.',
    damagedAnswer: 'Answer as above',
    damagedNone: 'Look at the settings of now',
    differs: 'What differs:',
    changed: 'The settings changed again, or the question is answered: look at it again.',
    failed: 'Your answer did not arrive: try again.',
    files: 'Now: "{now}". Before: "{before}". NERV\'s copy: "{copy}".',
  },
  it: {
    keep: 'Tieni le impostazioni di adesso',
    restore: 'Torna a quelle di prima',
    title: 'Quali impostazioni Git tiene {repo}?',
    or: 'oppure',
    ask: 'Impostazioni Git di {repo}: rispondi nella dashboard, {answers}.',
    byHand: 'Impostazioni Git di {repo}: NERV non ha una risposta da proporti.',
    why: 'Il file delle impostazioni è cambiato intorno a uno stop che ha interrotto un job di codice, e NERV non sa chi l’ha cambiato. Finché non rispondi, lì non parte nessun job e non viene inviato né integrato nulla; poi tutto riprende da solo.',
    keys: 'Che cosa è diverso: {keys}.',
    order: 'È diverso solo il loro ordine, che conta.',
    unreadable: 'Git non riesce a leggere le impostazioni di adesso.',
    more: 'e altre {n}',
    change: '{key} ({before}, adesso {now})',
    none: 'non impostata',
    damaged:
      'Il file "{copy}", la copia di NERV, è danneggiato. {how}, oppure correggi a mano le impostazioni in "{now}" e poi elimina quella copia.',
    damagedAnswer: 'Rispondi come sopra',
    damagedNone: 'Guarda le impostazioni di adesso',
    differs: 'Che cosa è diverso:',
    changed: 'Le impostazioni sono cambiate ancora, o la domanda ha già una risposta: guardala di nuovo.',
    failed: 'La tua risposta non è arrivata: riprova.',
    files: 'Adesso: "{now}". Prima: "{before}". Copia di NERV: "{copy}".',
  },
} as const;

const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, name: string) => values[name] ?? all);

/** The differing keys, one line each. */
export function gitSettingsKeys(q: GitSettingsQuestion, language: DateLanguage): string[] {
  const t = GIT_SETTINGS_WORDS[language];
  const keys = q.keys.map(({ key, before, now }) =>
    before === undefined || now === undefined
      ? key
      : fill(t.change, { key, before: before ?? t.none, now: now ?? t.none }),
  );
  return q.more ? [...keys, fill(t.more, { n: String(q.more) })] : keys;
}

/** Why NERV asks and what differs, without the answers: the page has buttons for those. */
export function gitSettingsWhy(q: GitSettingsQuestion, language: DateLanguage): string {
  const t = GIT_SETTINGS_WORDS[language];
  const damaged = fill(t.damaged, { ...q.files, how: q.answers.length ? t.damagedAnswer : t.damagedNone });
  return q.damaged ? `${damaged} ${t.why}` : t.why;
}

/** What differs when no key is named: only the order, or settings git cannot read; null when nothing can be said. */
export function gitSettingsNoKeys(q: GitSettingsQuestion, language: DateLanguage): string | null {
  const t = GIT_SETTINGS_WORDS[language];
  if (q.keys.length) return null;
  return !q.answers.includes('keep') ? t.unreadable : q.answers.includes('restore') ? t.order : null;
}

/** The whole question; the answers come first, so that a cut never takes them away. */
export function gitSettingsText(q: GitSettingsQuestion, language: DateLanguage): string {
  const t = GIT_SETTINGS_WORDS[language];
  const repo = q.repo.slice(0, 60);
  const answers = q.answers.map((a) => `"${t[a]}"`).join(` ${t.or} `);
  const keys = gitSettingsKeys(q, language).join(', ');
  return [
    answers ? fill(t.ask, { repo, answers }) : fill(t.byHand, { repo }),
    gitSettingsWhy(q, language),
    keys ? fill(t.keys, { keys }) : gitSettingsNoKeys(q, language),
    q.damaged ? '' : fill(t.files, q.files),
  ]
    .filter(Boolean)
    .join(' ');
}
