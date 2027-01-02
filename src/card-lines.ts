import { githubCardText } from './needs-view.ts';
import type { Lang } from './lang.ts';

/**
 * B-651-T07: what every approval card says, from one table. Five lines, the same in Telegram and anywhere else a card
 * is written: who asks (the project, with its icon), the step, what is asked as one sentence with a verb, why NERV does
 * not go on alone, and what follows a yes and a no. No tool, seat or inner part is named; the files, the text of a pull
 * request and a job's report stay behind "Details".
 */
type Words = Record<Lang, string>;
interface Kind {
  icon: string;
  /** The step's line when the request carries no title of its own. */
  step: Words;
  ask: Words;
  /** What of the request is added to the asked sentence, when it has one. */
  detail?: (args: Record<string, unknown>) => unknown;
  why: Words;
  yes: Words;
  no: Words;
}
const kind = (
  icon: string,
  step: Words,
  ask: Words,
  why: Words,
  yes: Words,
  no: Words,
  detail?: Kind['detail'],
): Kind => ({
  icon,
  step,
  ask,
  why,
  yes,
  no,
  ...(detail ? { detail } : {}),
});
const github = (ask: Words, yes: Words, no: Words) =>
  kind(
    '🚀',
    { en: 'A pull request', it: 'Una pull request' },
    ask,
    { en: 'It changes the shared code, so you decide.', it: 'Cambia il codice condiviso: decidi tu.' },
    yes,
    no,
  );

/** Every kind of card. A tool without its own falls to `other`; a test refuses a kind without its five lines, in both languages. */
export const CARD_KINDS: Record<string, Kind> = {
  'memory.remember': kind(
    '🧠',
    { en: 'A fact to remember', it: 'Un fatto da ricordare' },
    { en: 'Remember this fact', it: 'Ricordare questo fatto' },
    { en: 'It stays until you remove it.', it: 'Resta finché non lo togli.' },
    { en: 'it is stored', it: 'viene salvato' },
    { en: 'it is forgotten', it: 'viene scartato' },
    (a) => a.text,
  ),
  'memory.edit': kind(
    '🧠',
    { en: 'A change to a fact', it: 'Una modifica a un fatto' },
    { en: 'Change what is remembered', it: 'Cambiare ciò che è ricordato' },
    { en: 'It replaces what you kept.', it: 'Sostituisce ciò che avevi tenuto.' },
    { en: 'the fact changes', it: 'il fatto cambia' },
    { en: 'the old fact stays', it: 'resta il fatto di prima' },
    (a) => (typeof a.oldText === 'string' ? `“${clean(a.oldText)}” → “${clean(a.text)}”` : a.text),
  ),
  'fleet.print': kind(
    '🖨',
    { en: 'A print to prepare', it: 'Una stampa da preparare' },
    { en: 'Prepare the print', it: 'Preparare la stampa' },
    { en: 'The printer never starts on this yes.', it: 'La stampante non parte con questo sì.' },
    { en: 'it is prepared; the printer waits for its own card', it: 'si prepara; la stampante aspetta la sua scheda' },
    { en: 'nothing is prepared', it: 'non si prepara nulla' },
    (a) => a.phrase,
  ),
  'coding.install_package': kind(
    '📦',
    { en: 'A package for a job', it: 'Un pacchetto per un lavoro' },
    { en: 'Install a package', it: 'Installare un pacchetto' },
    { en: 'New code from outside enters the project.', it: 'Entra nel progetto codice dall’esterno.' },
    { en: 'it is installed and the job goes on', it: 'viene installato e il lavoro continua' },
    { en: 'the job goes on without it', it: 'il lavoro continua senza' },
    (a) =>
      a.name === undefined
        ? undefined
        : `${String(a.name)}@${String(a.version)}${a.replaces === undefined ? '' : ` instead of ${String(a.replaces)}`}`,
  ),
  'coding.push_pr': kind(
    '🛠',
    { en: 'Changes ready to publish', it: 'Modifiche pronte da pubblicare' },
    { en: 'Publish the changes as a pull request', it: 'Pubblicare le modifiche come pull request' },
    { en: 'It leaves your machine, so you decide.', it: 'Esce dal tuo computer: decidi tu.' },
    { en: 'it is published', it: 'viene pubblicata' },
    { en: 'it stays here', it: 'resta qui' },
  ),
  'coding.approve_pr': github(
    { en: 'Approve the pull request', it: 'Approvare la pull request' },
    { en: 'it is approved', it: 'viene approvata' },
    { en: 'it waits', it: 'resta in attesa' },
  ),
  'github.land_pr': github(
    { en: 'Land the pull request when it is green', it: 'Unire la pull request quando è verde' },
    { en: 'it lands when green', it: 'viene unita quando è verde' },
    { en: 'it stays open', it: 'resta aperta' },
  ),
  'github.update_branch': github(
    { en: 'Bring the branch up to date', it: 'Aggiornare il branch' },
    { en: 'the branch is updated', it: 'il branch viene aggiornato' },
    { en: 'the branch stays as it is', it: 'il branch resta com’è' },
  ),
  'github.rerun_failed': github(
    { en: 'Run the failed checks again', it: 'Rilanciare i controlli falliti' },
    { en: 'the checks run again', it: 'i controlli ripartono' },
    { en: 'the checks stay failed', it: 'i controlli restano falliti' },
  ),
  'github.train_add': github(
    { en: 'Add the pull request to the next merge train', it: 'Aggiungere la pull request al prossimo treno' },
    { en: 'it joins the train', it: 'entra nel treno' },
    { en: 'it stays out', it: 'resta fuori' },
  ),
  'queue.change': kind(
    '🗂',
    { en: 'A change to the queue', it: 'Una modifica alla coda' },
    { en: 'Change the queue', it: 'Cambiare la coda' },
    { en: 'It changes what runs next.', it: 'Cambia cosa parte dopo.' },
    { en: 'the queue changes', it: 'la coda cambia' },
    { en: 'the queue stays', it: 'la coda resta' },
  ),
  'docs.save': kind(
    '📄',
    { en: 'A document', it: 'Un documento' },
    { en: 'Save the document', it: 'Salvare il documento' },
    { en: 'It is kept in your files.', it: 'Resta nei tuoi file.' },
    { en: 'it is saved', it: 'viene salvato' },
    { en: 'nothing is saved', it: 'non si salva nulla' },
    (a) => a.title,
  ),
  'docs.edit': kind(
    '📄',
    { en: 'A change to a document', it: 'Una modifica a un documento' },
    { en: 'Change the document', it: 'Modificare il documento' },
    { en: 'It replaces text you kept.', it: 'Sostituisce testo che avevi tenuto.' },
    { en: 'it is changed', it: 'viene modificato' },
    { en: 'it stays as it is', it: 'resta com’è' },
    (a) => a.title,
  ),
  'mail.send': kind(
    '✉️',
    { en: 'A mail to send', it: 'Una mail da inviare' },
    { en: 'Send the mail', it: 'Inviare la mail' },
    { en: 'Once sent, it cannot be taken back.', it: 'Una volta inviata non si ritira.' },
    { en: 'it is sent', it: 'viene inviata' },
    { en: 'it is not sent', it: 'non viene inviata' },
    (a) => a.subject,
  ),
  other: kind(
    '🔔',
    { en: 'A request', it: 'Una richiesta' },
    { en: 'Do what was asked', it: 'Fare ciò che è stato chiesto' },
    { en: 'It is not done on its own.', it: 'Non si fa da solo.' },
    { en: 'it is done', it: 'viene fatto' },
    { en: 'it is not done', it: 'non viene fatto' },
  ),
};

const HEAD: Words = { en: 'Needs you', it: 'Serve te' };
const YES: Words = { en: 'Yes', it: 'Sì' };
const NO: Words = { en: 'No', it: 'No' };
/** The longest each line goes, so that the five with their line breaks come to 400 characters at most. */
const MAX = [60, 76, 100, 70, 90] as const;

const clean = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/[\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim() : '';
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** A card's five lines in one language: the project, the step, what is asked, why, and what a yes and a no do. */
export function cardLines(card: { tool: string; args: Record<string, unknown> }, lang: Lang): string[] {
  const k = CARD_KINDS[card.tool] ?? CARD_KINDS.other!;
  const args = card.args;
  const project = clean(args.repo) || clean(args.repoId) || clean(args.project) || 'NERV';
  const step =
    clean(githubCardText(card.tool, args, lang)?.split('\n')[0]) ||
    clean(args.title) ||
    clean(args.jobId) ||
    k.step[lang];
  const detail = clean(k.detail?.(args));
  const lines = [
    `${HEAD[lang]} · ${k.icon} ${project}`,
    step,
    detail ? `${k.ask[lang]}: ${detail}` : k.ask[lang],
    k.why[lang],
    `${YES[lang]}: ${k.yes[lang]}. ${NO[lang]}: ${k.no[lang]}.`,
  ];
  return lines.map((line, i) => cut(line, MAX[i]!));
}

/** The card's text: its five lines, one to a row. */
export const cardText = (card: { tool: string; args: Record<string, unknown> }, lang: Lang): string =>
  cardLines(card, lang).join('\n');
