import type { ChatStop } from './chat-options.ts';
import { toolDocs } from './executors.ts';
import { doneReply, type Step } from './misato.ts';
import { isMisatoRoute, routeName } from './misato-routes.ts';
import type { SortieEvent } from './events.ts';
import type { UsageObservation } from './model-usage.ts';
import { stepTokens } from './run-trace.ts';

/** What the brain says of a request whose steps must be read on this computer. */
export const STAYS_HERE = 'Cloud route refused: the fleet chat and the print requests stay on this computer.';

/** F-011-T20: tells who asked which route a model call used; the call's tokens, for the step that logs them. */
export function heardFrom(stop: ChatStop | undefined, o: UsageObservation | null) {
  if (o) stop?.answered?.(routeName(o.route));
  return stepTokens(o);
}

/** The route that a request keeps: the first one the owner named in it. One named later, with an answer, moves nothing. */
export const keptRoute = (events: SortieEvent[]): string | undefined =>
  events.flatMap((e) =>
    (e.kind === 'misato.request' || e.kind === 'misato.answered') && e.payload.route ? [e.payload.route] : [],
  )[0];

/** For the owner: a route that this NERV does not have. */
export const unknownRoute = (language: 'it' | 'en'): string =>
  language === 'it'
    ? "Questo NERV non offre la scelta fatta sul pannello. Scegline un'altra, o aggiorna NERV."
    : 'This NERV does not offer the choice made on the panel. Choose another, or update NERV.';

/** F-011-T20: why a request ends that keeps a route this NERV does not know. */
export const UNKNOWN_ROUTE = 'The route kept with this request is not known here.';
/** F-142-T04: the route of a request that knows a picture, once one of the models it may ask runs elsewhere. */
export const PICTURE_MOVED = 'picture-moved';
const MOVED_WHY = 'A model that this request may ask no longer runs on this computer, and the request knows a picture.';
/** Why a request with this route cannot go on; undefined for a route that this NERV has. */
export const routeProblem = (route: string | undefined): string | undefined =>
  !route || isMisatoRoute(route) ? undefined : route === PICTURE_MOVED ? MOVED_WHY : UNKNOWN_ROUTE;

const WHY: [RegExp, it: string, en: string][] = [
  [/^The route kept with this request/, unknownRoute('it'), unknownRoute('en')],
  [
    /^A model that this request may ask/,
    'La richiesta parla di un’immagine, e ora uno dei modelli di NERV non lavora più su questo computer.',
    'The request is about a picture, and one of the models of NERV no longer runs on this computer.',
  ],
  [/^Local route/, "In NERV non c'è un modello locale.", 'NERV has no local model.'],
  [/route \(Umbilical\) is disabled/, 'Claude è spento in NERV.', 'Claude is off in NERV.'],
  [/has no API key/, 'NERV non ha una chiave di Claude.', 'NERV has no Claude key.'],
  [/rejected the API key/, 'Claude rifiuta la chiave di NERV.', "Claude refuses NERV's key."],
  [/no monthly limit is set/, 'In NERV manca il limite mensile di spesa.', 'NERV has no monthly limit for its cost.'],
  [/has reached the monthly limit/, 'Il limite del mese per Claude è finito.', "Claude's monthly limit is used up."],
  [
    /spend cannot be estimated/,
    'NERV non sa quanto ha già speso con Claude questo mese.',
    'NERV cannot tell what Claude has cost this month.',
  ],
  [
    /no price snapshot/,
    'NERV non sa quanto costa: manca il prezzo del modello.',
    "NERV cannot tell what it costs: the model's price is missing.",
  ],
  [
    /the owner's question may not be sent/,
    'NERV non permette di mandare le domande a Claude.',
    'NERV does not allow questions to be sent to Claude.',
  ],
  [
    /tool results|Grover data|reminders may not|tainted tool/,
    'Claude non può leggere i dati di NERV che servono: non è permesso.',
    'Claude is not allowed to read the data of NERV that this needs.',
  ],
  [
    /may not be sent to the cloud|Policy/,
    'NERV non permette di mandare a Claude quello che serve.',
    'NERV does not allow what this needs to be sent to Claude.',
  ],
  [
    /stay on this computer/,
    'La chat tra le basi e le stampe restano su questo computer.',
    'The fleet chat and the prints stay on this computer.',
  ],
  [
    /timed out|unreachable|Brain unavailable|rate limited|HTTP (429|5\d\d)/,
    'Claude ora non risponde. Riprova tra poco.',
    'Claude is not answering now. Try again soon.',
  ],
];

/**
 * F-011-T20: `why` a request failed, for the owner who chose its route himself: in plain words, with what was
 * done before or the way out. Any other request keeps `why` as it is, and so does a reason that is not known here.
 */
function chosenRouteWhy(
  route: string | undefined,
  why: string | undefined,
  steps: Step[],
  language: 'it' | 'en',
): string | undefined {
  if (!route || !why) return why;
  if (route === 'local' && !/^Local route .* is not configured/.test(why)) return why;
  const it = language === 'it';
  const known = WHY.find(([is]) => is.test(why));
  const did = steps.filter(
    (s) => s.tool && s.outcome === 'grant' && !s.error && toolDocs.find((d) => d.name === s.tool)?.effect !== 'read',
  );
  return [
    known ? (it ? known[1] : known[2]) : why,
    // Asked again by the other route, what ran would run twice: then no way out is offered.
    did.length
      ? doneReply(
          language,
          did.map((s) => ({ tool: s.tool!, args: s.args ?? {} })),
        )
      : route !== 'local' &&
        route !== PICTURE_MOVED &&
        (it ? 'Con "Locale" risponde questo computer.' : 'With "Local" this computer answers.'),
  ]
    .filter(Boolean)
    .join(' ');
}

/** What the owner reads when a request failed (B-495): always with its reason. */
export function failedReply(route: string | undefined, why: string | undefined, steps: Step[], language: 'it' | 'en') {
  const said = chosenRouteWhy(route, why, steps, language);
  return language === 'it'
    ? `Non ho potuto completare la richiesta: ${said || 'motivo sconosciuto.'}`
    : `I could not complete this request: ${said || 'reason unknown.'}`;
}

/** What he reads for a question that another main base would answer, by its own route: the choice cannot go with it. */
export const otherBaseWhy = (base: string, language: 'it' | 'en'): string =>
  language === 'it'
    ? `Risponde la base ${base}, a cui questa scelta non arriva: la domanda non è partita.`
    : `The base ${base} answers, and this choice does not reach it: the question was not sent.`;

/** An answer sent as Local to a request that another route plans: the question goes on waiting. */
export const notLocalWhy = (language: 'it' | 'en'): string =>
  language === 'it'
    ? 'Questa domanda di Misato viene da una richiesta fatta con Claude: la tua risposta "Locale" non è partita. Per rispondere scegli di nuovo Claude.'
    : 'This question from Misato belongs to a request made with Claude: your "Local" answer was not sent. Choose Claude again to answer it.';

/** Said under an answer whose adviser runs elsewhere, so it was not asked (F-011-T20). */
export const withoutAdviser = (language: 'it' | 'en'): string =>
  language === 'it'
    ? 'Risposta senza il consulente: non lavora su questo computer e hai scelto "Locale".'
    : 'Answered without the adviser: it does not run on this computer, and you chose "Local".';

/** A new request that takes the place of an answer: Local where the question was, unless it names a route itself. */
export const stillLocal = (chosen: string | undefined, stop: ChatStop | undefined): ChatStop | undefined =>
  chosen !== 'local' || stop?.route
    ? stop
    : { signal: new AbortController().signal, opened: () => {}, ...stop, route: 'local' };
