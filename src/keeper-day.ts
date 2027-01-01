/**
 * F-256-T13: Misato's one short message a day about the project keepers: what was repaired, what was answered with no
 * change, what stopped after its tries, and what only the owner decides, each once. No news, no message. Plain TypeScript.
 */
import { formatDate } from './dates.ts';
import { inLanguage } from './notice-italian.ts';
import type { Matter, OutcomeRow } from './keeper-outcome.ts';
import type { Unowned } from './solution-look.ts';

/** From this minute of the owner's day. */
export const TELL_FROM_MINUTES = 9 * 60;
/** Questions in one message; the others wait for the next day. */
const QUESTIONS = 3;
const LINES = 4;
const ID = /(?<![\w-])(?:[a-z][a-z0-9-]*:)?[BFK]-\d{3,}(?:-T\d{2,})?(?![\w-])/g;
const AFTER_TITLE = new RegExp(`" \\(${ID.source}\\)`, 'g');

const WORDS = {
  en: {
    title: 'The projects, {day}',
    repaired: 'Repaired',
    answered: 'Looked at, nothing to change',
    stopped: 'Tried and stopped',
    goOn: 'Say how to go on with these, or leave them. NERV tries them again 14 days after the first try.',
    step: 'a step',
    yours: 'For you to decide',
    more: 'and {n} more',
    repository: 'Repositories on no project list: {names}. Add them, or leave them?',
    setting: 'Settings of no project that nobody looks at: {names}. Who looks at them, and how often?',
    matter: { money: 'money', taste: 'taste', risk: 'risk' } satisfies Record<Matter, string>,
  },
  it: {
    title: 'I progetti, {day}',
    repaired: 'Riparato',
    answered: 'Guardato, niente da cambiare',
    stopped: 'Provato e fermato',
    goOn: 'Dimmi come andare avanti, o lasciali così. NERV riprova 14 giorni dopo il primo tentativo.',
    step: 'un passo',
    yours: 'Da decidere tu',
    more: 'e altri {n}',
    repository: 'Repository in nessun elenco di progetti: {names}. Aggiungerli o lasciarli?',
    setting: 'Impostazioni di nessun progetto che nessuno guarda: {names}. Chi le guarda, e ogni quanto?',
    matter: { money: 'soldi', taste: 'gusto', risk: 'rischio' } satisfies Record<Matter, string>,
  },
} as const;

/** A day of its own, not one in the name of a file. */
const DAY = /(?<![\w/.-])\d{4}-\d{2}-\d{2}(?![\w/-]|\.\w)/g;
/**
 * What was found is kept in English, with days as the machine writes them and with the IDs of the backlog, which say
 * nothing to him: the one after a title goes, the others are "a step".
 */
export const plainFinding = (text: string, language: 'en' | 'it'): string =>
  inLanguage(text, language)
    .replace(AFTER_TITLE, '"')
    .replace(ID, WORDS[language].step)
    .replace(DAY, (day) => formatDate(day, language).short);

export interface DayMessage {
  text: string;
  /** What it told, to be marked once it is delivered. */
  rows: OutcomeRow[];
  asks: boolean;
}

export function dayMessage(
  untold: readonly OutcomeRow[],
  unowned: readonly Unowned[],
  day: string,
  language: 'en' | 'it',
): DayMessage | null {
  const w = WORDS[language];
  const plain = (text: string) => plainFinding(text, language);
  const short = (text: string) => {
    const t = plain(text);
    return t.length > 140 ? `${t.slice(0, 139).trimEnd()}…` : t;
  };
  const parts: string[] = [];
  const list = (head: string, lines: string[]) => {
    const all = [...new Set(lines)];
    if (!all.length) return;
    const more = all.length > LINES ? [`- ${w.more.replace('{n}', String(all.length - LINES))}`] : [];
    parts.push([`${head}:`, ...all.slice(0, LINES).map((l) => `- ${l}`), ...more].join('\n'));
  };
  const repaired = untold.filter((o) => o.outcome === 'repair');
  const answered = untold.filter((o) => o.outcome === 'declined' || o.outcome === 'nothing');
  const stopped = untold.filter((o) => o.outcome === 'stopped');
  const line = (o: OutcomeRow, text: string | null) => `${o.project}: ${short(text ?? o.what)}`;
  list(
    w.repaired,
    repaired.map((o) => line(o, o.what)),
  );
  list(
    w.answered,
    answered.map((o) => line(o, `${plain(o.what)} ${o.why ?? ''}`)),
  );
  list(
    w.stopped,
    stopped.map((o) => line(o, o.what)),
  );
  if (stopped.length) parts.push(w.goOn);
  // One repair asks once, for all the projects it is about.
  const asked = [...new Map(untold.filter((o) => o.outcome === 'owner').map((o) => [o.why, o])).values()].slice(
    0,
    QUESTIONS,
  );
  const names = (kind: Unowned['kind']) => unowned.filter((u) => u.kind === kind).map((u) => u.name);
  const his = [
    ...asked.map((o) => `(${w.matter[o.proof as Matter]}) ${plain(o.why ?? '')}`),
    ...(['repository', 'setting'] as const).flatMap((k) =>
      names(k).length ? [w[k].replace('{names}', names(k).join(', '))] : [],
    ),
  ];
  if (his.length) parts.push([`${w.yours}:`, ...his.map((l) => `- ${l}`)].join('\n'));
  if (!parts.length) return null;
  return {
    text: [w.title.replace('{day}', formatDate(day, language).short), ...parts].join('\n\n'),
    rows: untold.filter((o) => o.outcome !== 'owner' || asked.some((a) => a.why === o.why)),
    asks: his.length > 0 || stopped.length > 0,
  };
}
