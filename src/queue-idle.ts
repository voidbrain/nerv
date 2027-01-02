/**
 * B-441-T01: a queue that should work and starts nothing. A queue is on (no Pause or Stop, within the queue count),
 * has a batch to run and no job: after 10 minutes like that it is idle, with the supervisor's own wait reason, its
 * kinds, since when and what NERV is doing about it. Served by GET /api/queues/health and named in the idle stall
 * notice (src/stall-notices.ts). Plain TypeScript.
 */
import type { DateLanguage } from './dates.ts';
import type { GoesOn, Subscription, WindowHold } from './window-hold.ts';
import type { Runner } from './queue-runs.ts';

/** Why a queue starts nothing, as the supervisor knows it. */
export type QueueCause =
  | 'pr-limit'
  // F-260-T01: too many check jobs wait on GitHub.
  | 'github-busy'
  // F-256-T18: GitHub did not say which steps are taken: nothing starts on a guess.
  | 'github-unread'
  | 'repo-held'
  // F-256-T13: the lander, a reader or an update has what the repair is for.
  | 'at-work'
  // F-256-T13: the repairs of the last 24 hours reached their limit.
  | 'repair-day'
  // F-256-T13: the repairs are switched off, or the keepers' look is paused.
  | 'repair-off'
  // F-256-T13: somebody has what the repair is for in hand.
  | 'repair-held'
  // F-239-T06: five coding jobs run over all repositories.
  | 'jobs-all'
  // F-239-T02: a job of the same record or area, or one that changes the same file, runs in the repository.
  | 'same-record'
  | 'same-area'
  | 'file-overlap'
  // F-239-T02: the owner has not said yet which shared Git settings of the repository stay after a stop.
  | 'git-settings'
  | 'prerequisite'
  | 'verification'
  | 'pr-check'
  // B-516-T01: the step itself has an open PR from an earlier job, another agent holds its claim, or it is no longer ready.
  | 'in-pr'
  | 'claimed'
  | 'not-ready'
  // F-185-T69: only a session does the step.
  | 'session'
  | 'owner'
  | 'release'
  | 'card'
  // F-268-T03: the queue was saved before a Save was its approval, on another base, or changed with none.
  | 'needs-save'
  | 'approval-limit'
  | 'update-uncertain'
  | 'disk'
  // F-256-T19: the load of the machine was over its cores for ten minutes.
  | 'load'
  // F-268-T07: 90% of the subscription's window is used.
  | 'window'
  | 'index'
  // F-256-T18: a usage limit whose end is known: the provider's reset, or the job's own session that goes on after it.
  | 'limit'
  // The day's API credit is used up.
  | 'credit'
  // The next reading of the agent's limits says whether one stopped its job.
  | 'usage-unread'
  // F-256-T35: its agent is signed out.
  | 'signed-out'
  // The job of a step ended in a way that only the owner settles, and no fault of NERV: a limit whose end is unknown, a
  // step out of time, a fix without its test.
  | 'run-stopped'
  /** B-666: a job ended and its step is still open: the queue lets it go. */
  | 'unfinished'
  // F-185-T52: the step is implemented and only waits for a look at the running NERV, which is the owner's.
  | 'look'
  // A run that broke: the agent is missing, its settings are refused, it crashed.
  | 'run-failed'
  // NERV could not make the start card, or could not start the step.
  | 'start-failed'
  // NERV's own service was too busy to take the start.
  | 'nerv-busy'
  // No batch, or one that is done.
  | 'no-work'
  | 'outside-agent'
  // The owner's Pause or Stop; and a queue above the number of queues.
  | 'paused'
  | 'above'
  // The end that the owner set for the queue has passed.
  | 'run-over'
  | 'declined'
  | 'card-size'
  // The step's agent or repository is not set up in config.json.
  | 'not-set-up'
  | 'other';

/** How long a queue that should work may start nothing before it is idle. */
export const QUEUE_IDLE_AFTER_MS = 10 * 60_000;

/** F-174-T07: the job a queue runs. */
export interface QueueJob {
  step: string;
  jobId: string;
  runner: string;
}

/** What the supervisor says of one queue after a pass (src/queue-supervisor.ts QueueStatus). */
export interface QueueIdleStatus {
  queue: number;
  control: string | null;
  /** B-505-T02: the queue is above the count and drains: nothing new starts until the count rises. */
  drains?: boolean;
  batch: number | null;
  job: QueueJob | null;
  wait: string | null;
  causes: readonly QueueCause[];
  /** B-545: the approval id of the card behind the cause 'card'. */
  approval?: string | null;
  /** F-268-T07: the subscription's window behind the cause 'window'. */
  window?: QueueHealth['window'];
  /** B-604: the queue's latest approval as the pass that says it waits for a Save read it (null: none). */
  standing?: string | null;
  /** B-604: with it, the agent that Save approves: its run's, else config queueRunner. */
  agent?: Runner;
  tierNote?: string;
}

export interface QueueHealth {
  queue: number;
  /**
   * working: a job runs (B-441-T08: only then); waiting: no job, and either it should work for under 10 minutes,
   * or it need not work (above the count, no batch); idle: should work, 10 minutes or more; B-471-T01:
   * paused or stopped: the owner's control.
   */
  state: 'working' | 'waiting' | 'idle' | 'paused' | 'stopped';
  batch: number | null;
  /** F-174-T07: the job it runs; absent when it runs none. */
  job?: QueueJob;
  /** The supervisor's wait reason, in NERV's language; null while it works. */
  wait: string | null;
  causes: QueueCause[];
  /** B-505-T02: a wait with no known end, a drain; the River times none of its batches. */
  noEnd: 'drain' | null;
  /** Since when it starts nothing (ISO); null while it works. */
  since: string | null;
  /** What NERV does about it, in NERV's language; null while it works. */
  action: string | null;
  /** B-545: the approval id of the card the queue waits for; absent when it waits for none. */
  approval?: string;
  /** F-268-T07: the subscription's window that holds the queue. */
  window?: { provider: Subscription } & WindowHold;
  /** F-268-T08: the subscriptions the owner's Go on anyway moves it past 90% of; absent when none. */
  goesOn?: GoesOn[];
  /** B-604: the queue's latest approval, or null, when it waits for the owner's Save: what a press on it names. */
  standing?: string | null;
  /** B-604: with it, the agent that Save approves: its run's, else config queueRunner. */
  agent?: Runner;
  /** F-185-T25: its agent has no current model for the batch's tier, so its default runs; absent otherwise. */
  tierNote?: string;
}

/**
 * What each cause says of the queue. `normal`: it waits as it should, however long, for something outside it that ends
 * by itself or for an answer the owner is asked once per repository. `own`: idle after ten minutes, for a reason that
 * NERV knows and names. `broken`: idle, and nothing explains it. Each cause has its line, so a new one does not compile
 * until somebody has said which it is.
 */
const KINDS: Record<QueueCause, 'normal' | 'own' | 'broken'> = {
  'pr-limit': 'own',
  'github-busy': 'normal',
  'github-unread': 'normal',
  'repo-held': 'own',
  'at-work': 'own',
  'repair-day': 'own',
  'repair-off': 'own',
  'repair-held': 'own',
  'jobs-all': 'own',
  'same-record': 'own',
  'same-area': 'own',
  'file-overlap': 'own',
  'git-settings': 'normal',
  prerequisite: 'own',
  verification: 'own',
  'pr-check': 'own',
  'in-pr': 'own',
  claimed: 'own',
  'not-ready': 'own',
  session: 'own',
  owner: 'own',
  release: 'own',
  card: 'own',
  'needs-save': 'own',
  'approval-limit': 'own',
  'update-uncertain': 'broken',
  disk: 'normal',
  load: 'normal',
  window: 'normal',
  index: 'broken',
  limit: 'normal',
  credit: 'normal',
  'usage-unread': 'normal',
  'signed-out': 'own',
  'run-stopped': 'own',
  unfinished: 'own',
  look: 'own',
  'run-failed': 'broken',
  'start-failed': 'broken',
  'nerv-busy': 'broken',
  'no-work': 'own',
  'outside-agent': 'normal',
  paused: 'normal',
  above: 'normal',
  'run-over': 'own',
  declined: 'own',
  'card-size': 'own',
  'not-set-up': 'own',
  other: 'broken',
};

/** Whether a queue stands still for a reason that NERV knows; no cause at all explains nothing. */
export const explained = (causes: readonly QueueCause[] = []): boolean =>
  causes.length > 0 && causes.every((c) => KINDS[c] !== 'broken');

/** What NERV does about each; null: the wait's own words say it all. */
const ACTIONS: Record<DateLanguage, Record<QueueCause, string | null>> = {
  en: {
    'pr-limit': 'starts the next step once the open PRs fall under the limit',
    'github-busy': 'starts again by itself once fewer checks wait',
    'github-unread': 'asks GitHub again every minute and goes on by itself once it answers',
    'repo-held': 'starts once a job or the lander of the repository ends',
    'at-work': 'starts by itself once that work ends',
    'repair-day': 'the queue lets it go, and it comes back by itself the next day',
    'repair-off': 'the queue lets it go; it comes back when the repairs are on again',
    'repair-held': 'the queue lets it go; it comes back when nobody has it in hand',
    'jobs-all': 'starts by itself once a running coding job or review ends',
    'same-record': "starts once the record's running job ends",
    'same-area': "starts once the area's running job ends",
    'file-overlap': 'starts once the job that changes the same file ends',
    'git-settings': 'goes on by itself after your answer, at the top of the page',
    prerequisite: 'starts once the prerequisite is done or merged',
    // B-441-T08: F-240's verify job, once built, is what verifies it; until then the owner or an agent closes the step.
    verification: 'starts once the prerequisite is verified',
    'pr-check': "starts once the prerequisite's PR passes its checks",
    'in-pr': 'starts again once that PR merges or its fix lands',
    claimed: 'starts the next step; this one is held by another agent',
    'not-ready': "starts once the step's record is ready for the queue again",
    session: 'the queue lets it go; it keeps its place in the order',
    owner: 'waits for your decision or step',
    release: 'starts once the release is published',
    card: 'waits for your card in the inbox',
    'needs-save': 'starts once you press Save in the River',
    'approval-limit': 'starts again once you save the queue in the River: the same limit gives it that many new jobs',
    'update-uncertain': 'waits for you to reconcile (nerv eva reconcile)',
    disk: 'starts once the disk has room again',
    load: 'starts once the load of this machine is under its cores again',
    window: 'goes on by itself when the limit renews',
    index: 'reads the live index again every minute',
    limit: 'goes on by itself when the limit renews',
    credit: 'goes on by itself when there is credit again',
    'usage-unread': 'goes on by itself after that reading',
    'signed-out': 'starts nothing until then',
    'run-stopped': 'starts nothing until then',
    unfinished: 'the queue lets the step go and takes the next one',
    look: 'waits for your look at the running NERV',
    'run-failed': 'starts nothing until then',
    'start-failed': 'checks again every minute',
    'nerv-busy': null,
    'no-work': null,
    'outside-agent': 'starts the next step once that agent ends',
    paused: null,
    above: null,
    'run-over': 'starts again once you save the queue in the River with a later end',
    declined: null,
    'card-size': 'checks again every minute',
    'not-set-up': 'starts once config.json has it',
    other: 'checks again every minute',
  },
  it: {
    'pr-limit': 'avvia il passo successivo quando le PR aperte scendono sotto il limite',
    'github-busy': 'riparte da sola quando i controlli in attesa calano',
    'github-unread': 'chiede di nuovo a GitHub ogni minuto e riparte da sola quando risponde',
    'repo-held': 'avvia quando un job o il lander del repository finisce',
    'at-work': 'parte da sola quando quel lavoro finisce',
    'repair-day': 'la coda la lascia, e torna da sola il giorno dopo',
    'repair-off': 'la coda la lascia; torna quando le riparazioni sono di nuovo accese',
    'repair-held': 'la coda la lascia; torna quando nessuno ci lavora più',
    'jobs-all': 'parte da sola quando un job di codice o una revisione finisce',
    'same-record': 'avvia quando il job in corso dello stesso record finisce',
    'same-area': 'avvia quando il job in corso della stessa area finisce',
    'file-overlap': 'avvia quando il job che cambia lo stesso file finisce',
    'git-settings': 'riparte da sola dopo la tua risposta, in cima alla pagina',
    prerequisite: 'avvia quando il prerequisito è fatto o unito',
    verification: 'avvia quando il prerequisito è verificato',
    'pr-check': 'avvia quando la PR del prerequisito passa i controlli',
    'in-pr': 'riparte quando quella PR è unita o arriva la sua correzione',
    claimed: 'avvia il passo successivo; questo è in mano a un altro agente',
    'not-ready': 'avvia quando il record del passo è di nuovo pronto per la coda',
    session: "la coda lo lascia; tiene il suo posto nell'ordine",
    owner: 'aspetta la tua decisione o il tuo passo',
    release: 'avvia quando la release è pubblicata',
    card: 'aspetta la tua carta nella posta',
    'needs-save': 'parte quando premi Salva nel River',
    'approval-limit': 'riparte quando salvi la coda nel River: lo stesso limite le dà altrettanti job nuovi',
    'update-uncertain': 'aspetta che tu riconcili (nerv eva reconcile)',
    disk: 'avvia quando il disco ha di nuovo spazio',
    load: 'avvia quando il carico di questa macchina torna sotto i suoi core',
    window: 'riparte da sola quando il limite si rinnova',
    index: "rilegge l'indice live ogni minuto",
    limit: 'riparte da sola quando il limite si rinnova',
    credit: "riparte da sola quando c'è di nuovo credito",
    'usage-unread': 'riparte da sola dopo quella lettura',
    'signed-out': 'non avvia niente fino ad allora',
    'run-stopped': 'non avvia niente fino ad allora',
    unfinished: 'la coda lascia il passo e prende il successivo',
    look: 'aspetta il tuo sguardo a NERV in esecuzione',
    'run-failed': 'non avvia niente fino ad allora',
    'start-failed': 'ricontrolla ogni minuto',
    'nerv-busy': null,
    'no-work': null,
    'outside-agent': 'avvia il passo successivo quando quell’agente finisce',
    paused: null,
    above: null,
    'run-over': 'riparte quando salvi la coda nel River con una fine più avanti',
    declined: null,
    'card-size': 'ricontrolla ogni minuto',
    'not-set-up': 'parte quando config.json lo ha',
    other: 'ricontrolla ogni minuto',
  },
};

/** F-185-T69: what a queue says of a step of its batch that only a session does; who does it, the River says. */
export const notForQueue = (language: DateLanguage): string =>
  language === 'it' ? 'non è per una coda' : 'not for a queue';

const actionOf = (causes: readonly QueueCause[], language: DateLanguage): string | null =>
  causes.flatMap((c) => ACTIONS[language][c] ?? []).join('; ') || null;

/** F-185-T52: with several causes at once, what the owner can end stands first, then an agent, NERV, nobody; a stable order. */
const ACTOR_ORDER: readonly CauseActor[] = ['owner', 'agent', 'nerv', 'nobody'];
const endableFirst = (causes: readonly QueueCause[]): QueueCause[] =>
  [...causes].sort((a, b) => ACTOR_ORDER.indexOf(causeActor(a)) - ACTOR_ORDER.indexOf(causeActor(b)));

/**
 * Whether the queue should be working: on, within the count, a batch to run, no job, and no normal wait (KINDS) behind it.
 * F-256-T55: a pass that failed before the batch was read leaves none, and the queue stands all the same.
 */
export const shouldWork = (s: QueueIdleStatus, count: number): boolean =>
  s.control === null &&
  s.queue <= count &&
  (s.batch !== null || s.causes.includes('start-failed')) &&
  !s.job &&
  !s.causes.some((c) => KINDS[c] === 'normal');

/**
 * Keeps, per queue, since when it should work and starts nothing: a queue that works again, or need not, drops out.
 * Returns the new map; `prev` is left as it is. `start`: since when a queue not in `prev` stands; else now.
 */
export function trackIdle(
  prev: ReadonlyMap<number, string>,
  statuses: readonly QueueIdleStatus[],
  count: number,
  now: Date,
  start: (queue: number) => string | null = () => null,
): Map<number, string> {
  const next = new Map<number, string>();
  for (const s of statuses)
    if (shouldWork(s, count)) next.set(s.queue, prev.get(s.queue) ?? start(s.queue) ?? now.toISOString());
  return next;
}

/** Each queue's health: idle once it has started nothing for 10 minutes while it should work. */
export function queueHealth(
  statuses: readonly QueueIdleStatus[],
  since: ReadonlyMap<number, string>,
  now: Date,
  language: DateLanguage,
): QueueHealth[] {
  return healthOf(statuses, since, now, language).map((h, i) => ({
    ...h,
    noEnd: statuses[i]!.drains ? 'drain' : null,
    ...(statuses[i]!.tierNote ? { tierNote: statuses[i]!.tierNote } : {}),
  }));
}

function healthOf(
  statuses: readonly QueueIdleStatus[],
  since: ReadonlyMap<number, string>,
  now: Date,
  language: DateLanguage,
): Omit<QueueHealth, 'noEnd'>[] {
  return statuses.map((s) => {
    const from = since.get(s.queue);
    if (s.job)
      return {
        queue: s.queue,
        state: 'working',
        batch: s.batch,
        job: s.job,
        wait: null,
        causes: [],
        since: null,
        action: null,
      };
    // B-471-T01: the owner's Pause or Stop is its own state, not a wait.
    if (s.control === 'paused' || s.control === 'stopped')
      return {
        queue: s.queue,
        state: s.control,
        batch: s.batch,
        wait: s.wait,
        causes: [],
        since: null,
        action: null,
      };
    if (from === undefined)
      // B-441-T08: no job is not working; NERV's hold, the owner's control or no batch waits, with its own causes.
      return {
        queue: s.queue,
        state: 'waiting',
        batch: s.batch,
        wait: s.wait ?? null,
        causes: endableFirst(s.causes),
        since: null,
        action: actionOf(endableFirst(s.causes), language),
        ...(s.window ? { window: s.window } : {}),
        ...(s.approval ? { approval: s.approval } : {}),
        ...(s.standing !== undefined ? { standing: s.standing, agent: s.agent } : {}),
      };
    const causes: QueueCause[] = s.causes.length ? endableFirst(s.causes) : ['other'];
    return {
      queue: s.queue,
      state: now.getTime() - Date.parse(from) >= QUEUE_IDLE_AFTER_MS ? 'idle' : 'waiting',
      batch: s.batch,
      wait: s.wait,
      causes,
      since: from,
      action: actionOf(causes, language),
      ...(s.approval ? { approval: s.approval } : {}),
      ...(s.standing !== undefined ? { standing: s.standing, agent: s.agent } : {}),
    };
  });
}

/** B-441-T06: the River's words for a queue's health. */
export interface QueueHealthWords {
  rvHealthWorking: string;
  rvHealthWaiting: string;
  rvHealthWaitingSince: string;
  rvHealthIdle: string;
  rvHealthPaused: string;
  rvHealthStopped: string;
  rvHealthOwner: string;
  rvHealthOwnerSince: string;
  rvHealthOwnerDay: string;
  rvHealthWaitingDay: string;
  rvHealthIdleDay: string;
}

/** F-185-T52: who ends a cause: the owner, NERV by itself, an agent, or nobody (the queue is simply not to work). */
export type CauseActor = 'owner' | 'nerv' | 'agent' | 'nobody';

const OWNER_CAUSES: readonly QueueCause[] = [
  'owner',
  'card',
  'needs-save',
  'approval-limit',
  'update-uncertain',
  'git-settings',
  'run-over',
  'declined',
  'look',
  'run-stopped',
  'signed-out',
];
const AGENT_CAUSES: readonly QueueCause[] = ['in-pr', 'claimed', 'outside-agent', 'not-ready', 'unfinished', 'session'];
const NOBODY_CAUSES: readonly QueueCause[] = ['paused', 'above', 'no-work'];

/** Who acts on a cause: a decision, step, card, Save, reconcile or look is the owner's; everything else NERV ends. */
export const causeActor = (c: QueueCause): CauseActor =>
  OWNER_CAUSES.includes(c)
    ? 'owner'
    : AGENT_CAUSES.includes(c)
      ? 'agent'
      : NOBODY_CAUSES.includes(c)
        ? 'nobody'
        : 'nerv';

const needsOwner = (h: QueueHealth): boolean =>
  (h.state === 'waiting' || h.state === 'idle') && h.causes.some((c) => causeActor(c) === 'owner');

/** B-441-T06: how the queue does, for its mark on the River: it works, waits, is stuck, or needs the owner. */
export function queueHealthTone(h: QueueHealth): 'ok' | 'waiting' | 'stuck' | 'owner' {
  if (needsOwner(h)) return 'owner';
  return h.state === 'working' ? 'ok' : h.state === 'idle' ? 'stuck' : 'waiting';
}

/**
 * B-441-T06: a queue's health in a few words for its River head: "working", "waiting since 13:40", "stuck since 12:54",
 * "needs you since 10:08". `day` gives a time on another day as its day alone, null for one today.
 */
export function queueHealthHead(
  h: QueueHealth,
  words: QueueHealthWords,
  when: (iso: string) => string,
  day: (iso: string) => string | null = () => null,
): string {
  if (h.state === 'working') return words.rvHealthWorking;
  if (h.state === 'paused') return words.rvHealthPaused;
  if (h.state === 'stopped') return words.rvHealthStopped;
  const owner = needsOwner(h);
  if (h.since === null) return owner ? words.rvHealthOwner : words.rvHealthWaiting;
  const [time, date] = owner
    ? [words.rvHealthOwnerSince, words.rvHealthOwnerDay]
    : h.state === 'idle'
      ? [words.rvHealthIdle, words.rvHealthIdleDay]
      : [words.rvHealthWaitingSince, words.rvHealthWaitingDay];
  const other = day(h.since);
  return other === null ? time.replace('{time}', when(h.since)) : date.replace('{day}', other);
}

/** F-185-T66: a wait for the Mac says the load of its last look and when it was; a look over two minutes old says so. */
export function loadWait(language: 'en' | 'it', o: { load: number; cores: number }, at: string, old: boolean): string {
  const [l, c] = [o.load.toFixed(1), o.cores];
  return language === 'it'
    ? `aspetta questa macchina: il carico era ${l} su ${c} core alle ${at}${old ? ' (più vecchio di 2 minuti)' : ''}`
    : `waits for this machine: its load was ${l} on ${c} cores at ${at}${old ? ' (older than 2 minutes)' : ''}`;
}

/** B-441-T06: why a queue that starts nothing waits and what NERV does about it ("… · starts once …"); null while it works. */
export const queueHealthWait = (h: QueueHealth): string | null =>
  h.state === 'working' || !h.wait ? null : [h.wait, ...(h.action ? [h.action] : [])].join(' · ');
