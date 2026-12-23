/**
 * F-130-T07: the Sephirot, a sortie's way through the stages, for the workspace: the stage states, routes, MAGI votes
 * and times of the old dashboard (dashboard.js stepState, edgeShown, passedEdge, loopTaken and renderFlow; live.js
 * toSortie and loadEvents), read from the sortie, its actions and its recorded events only. Plain TypeScript, no
 * framework; Italian and English, in Eva's voice or the plain one.
 */
import { toSortie, type FeedSortie, type SortieRow } from './dashboard-view.ts';
import type { DateLanguage } from './dates.ts';
import { SYNC_THRESHOLD } from './needs-view.ts';
import type { FeedSortieDetail } from './sorties-view.ts';
import type { TraceEvent } from './trace-event.ts';

export const STAGES = [
  'detect',
  'intake',
  'route',
  'consult',
  'plan',
  'magi',
  'sync',
  'apt',
  'plug',
  'eva',
  'debrief',
] as const;
export type Stage = (typeof STAGES)[number];
/** '' is a stage the sortie did not come to; `skip` one that this sortie went past. */
export type StageState = '' | 'done' | 'on' | 'wait' | 'skip';
/** What a route did: taken, taken by the owner's decision, one that only some sorties take, or not taken. */
export type RouteTone = 'ok' | 'decision' | 'dim' | 'faded';
type RouteKind = 'loop' | 'answer' | 'declined' | 'relay';
type FlowAction = FeedSortieDetail['detail'][number];

/** GET /api/sorties/:id: the sortie, its actions, and the model timings that the old page read too. */
export type FlowDetail = FeedSortie & FeedSortieDetail & { timings?: { role: string; durationMs: number }[] };

/** The routes of the map, as dashboard.js EDGES. */
const ROUTES: readonly (readonly [Stage, Stage, RouteKind?])[] = [
  ['detect', 'intake'],
  ['detect', 'route'],
  ['intake', 'route'],
  ['route', 'plan'],
  ['consult', 'plan'],
  ['plan', 'magi'],
  ['magi', 'sync'],
  ['sync', 'apt'],
  ['sync', 'plug'],
  ['apt', 'plug'],
  ['plug', 'eva'],
  ['eva', 'debrief'],
  ['magi', 'plan', 'loop'],
  ['apt', 'plan', 'loop'],
  ['eva', 'plan', 'loop'],
  // Misato answered with no action: straight to Debrief.
  ['plan', 'debrief', 'answer'],
  // B-096: the owner declined at Misato's apartment, or the card expired: nothing went to the plug.
  ['apt', 'debrief', 'declined'],
  // F-051: forwarded to the main base over the Kaji line.
  ['detect', 'debrief', 'relay'],
];

/** What a sortie's events and actions say about its way through the stages. */
export interface Flow {
  status: SortieRow['status'];
  trust: string;
  phase: Stage;
  /** When the current stage began (ms). */
  phaseStarted: number;
  states: Record<Stage, StageState>;
  /** Milliseconds each stage took, where the service recorded them. */
  times: Partial<Record<Stage, number>>;
  advisor: string;
  /** The base the sortie was forwarded to, or the one it came from. */
  forwarded: string;
  origin: string;
  actions: readonly FlowAction[];
  /** A frame of the replay: no times, and the vote only once its stage is passed. */
  replay?: true;
}

type Payload = Record<string, unknown>;
const obj = (v: unknown): Payload => (v && typeof v === 'object' ? (v as Payload) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const STAGE_OF_ROLE: Record<string, Stage> = {
  consultant: 'consult',
  misato: 'plan',
  casper: 'magi',
  executor: 'eva',
  kaji: 'detect',
};

/** The stage a running sortie is on after an event (live.js loadEvents), or none. */
function stageAfter(kind: string, p: Payload, consultant: boolean): Stage | undefined {
  if (kind === 'ballot') return p.outcome === 'grant' ? 'plug' : p.outcome === 'approval' ? 'apt' : 'plan';
  const next: Record<string, Stage> = {
    'misato.request': consultant ? 'consult' : 'plan',
    'misato.consult': 'plan',
    'misato.resumed': 'plan',
    'misato.asked': 'apt',
    'misato.answered': 'plan',
    'action.done': 'plan',
    'action.failed': 'plan',
    'approval.requested': 'apt',
    'approval.approve': 'plug',
    'misato.reply': 'debrief',
  };
  return next[kind];
}

/** A sortie's flow. `consultant`: a generic consultant model is set, so a request first asks for advice. */
export function sortieFlow(detail: FlowDetail, events: readonly TraceEvent[], consultant: boolean): Flow {
  const sortie = toSortie(detail);
  const times: Partial<Record<Stage, number>> = {};
  const took = (stage: Stage, ms: unknown) => {
    if (typeof ms === 'number') times[stage] = (times[stage] ?? 0) + ms;
  };
  let phase: Stage = 'plan',
    phaseStarted = sortie.started,
    advisor = '',
    forwarded = '',
    origin = '',
    advised = false,
    answered = false;
  const own = events.filter((e) => e.sortieId === sortie.realId).sort((a, b) => a.sequence - b.sequence);
  for (const e of own) {
    const p = obj(e.payload);
    if (e.kind === 'misato.reply') answered = true;
    if (e.kind === 'kaji.forwarded') forwarded = str(obj(p.base).name) || 'the main base';
    // The main base dropped out and this base did the work itself.
    if (e.kind === 'misato.consult' || e.kind === 'ballot' || e.kind === 'misato.step') forwarded = '';
    if (e.kind === 'misato.request' && str(p.conversation).startsWith('kaji:'))
      origin = str(p.conversation).slice(5).split('-').slice(0, 2).join('-');
    if (e.kind === 'misato.consult') {
      advised = true;
      advisor = [str(obj(p.pilot).name) || 'Generic pilot', str(p.model)].filter(Boolean).join(' · ');
      took('consult', p.durationMs);
    }
    if (e.kind === 'misato.step' || e.kind === 'misato.reply' || e.kind === 'misato.asked') took('plan', p.durationMs);
    if (e.kind === 'ballot' && Array.isArray(p.verdicts)) {
      const votes = p.verdicts.map(obj).filter((v) => !v.shadow && typeof v.durationMs === 'number');
      if (votes.length) took('magi', Math.max(...votes.map((v) => v.durationMs as number)));
    }
    if (e.kind === 'action.done' || e.kind === 'action.failed') took('eva', p.durationMs);
    if (e.kind === 'kaji.answered') took('detect', p.transferMs);
    const next = stageAfter(e.kind, p, consultant);
    if (next) [phase, phaseStarted] = [next, Date.parse(e.created)];
  }
  for (const t of detail.timings ?? []) {
    const stage = STAGE_OF_ROLE[t.role];
    if (stage && times[stage] === undefined) times[stage] = t.durationMs;
  }
  const { status } = sortie;
  const running = status === 'active' || status === 'waiting';
  if (status === 'waiting') phase = 'apt';
  else if (!running) phase = 'debrief';
  // One pass through the stages is one action: only the latest counts, so a stage that an earlier action passed and
  // this one went round is not shown as passed.
  const latest = detail.detail.at(-1);
  const ran = latest?.status === 'done' || latest?.status === 'failed';
  const passed: Record<Stage, boolean> = {
    detect: true,
    intake: true,
    route: true,
    consult: advised,
    plan: !!latest || status === 'waiting' || answered,
    magi: !!latest,
    sync: !!latest,
    apt: latest?.ballot.outcome === 'approval',
    plug: ran || latest?.status === 'proposed',
    eva: ran,
    debrief: !running,
  };
  const state = (id: Stage): StageState => {
    if (forwarded && id !== 'detect' && id !== 'debrief') return 'skip';
    if (id === 'consult' && !advised && phase !== 'consult') return 'skip';
    if (id === phase) return status === 'waiting' ? 'wait' : status === 'active' ? 'on' : 'done';
    return passed[id] ? 'done' : '';
  };
  const states = Object.fromEntries(STAGES.map((id) => [id, state(id)])) as Record<Stage, StageState>;
  // The owner's 2026-12-10 rule (B-096): a sortie that ended at Misato's apartment went round the plug and the cages.
  if (declined({ states, forwarded, actions: detail.detail, passedApt: passed.apt })) states.plug = states.eva = 'skip';
  return {
    status,
    trust: sortie.trust,
    phase,
    phaseStarted,
    states,
    times,
    advisor,
    forwarded,
    origin,
    actions: detail.detail,
  };
}

const reached = (s: StageState) => s === 'done' || s === 'on' || s === 'wait';

function declined(f: Pick<Flow, 'states' | 'forwarded' | 'actions'> & { passedApt?: boolean }): boolean {
  return (
    !f.forwarded &&
    (f.passedApt ?? f.states.apt === 'done') &&
    f.states.debrief === 'done' &&
    f.actions.length > 0 &&
    !f.actions.some((a) => a.status === 'done' || a.status === 'failed')
  );
}

/**
 * The old page's replay (dashboard.js replayFrame): the sortie with its first `k` stages passed and the next one on;
 * null once every stage has been shown.
 */
export function replayFrame(f: Flow, k: number): Flow | null {
  const order = STAGES.filter((id) => reached(f.states[id]));
  const phase = order[k];
  if (!phase) return null;
  const states = { ...f.states };
  order.forEach((id, i) => (states[id] = i < k ? 'done' : i === k ? 'on' : ''));
  return { ...f, status: 'active', phase, states, times: {}, replay: true };
}

/** B-112: whether the sortie went back to Misato from this stage. */
function wentBack(f: Flow, from: Stage): boolean {
  if (f.replay && f.states[from] !== 'done') return false;
  const later = (i: number) => i < f.actions.length - 1;
  if (from === 'eva') return f.actions.some((a, i) => later(i) && (a.status === 'done' || a.status === 'failed'));
  if (from === 'magi')
    return f.actions.some((a, i) => a.ballot.outcome === 'reject' && (later(i) || f.states.plan === 'done'));
  if (f.states.apt !== 'done') return false;
  return (
    f.actions.every((a) => a.ballot.outcome === 'grant') ||
    f.actions.some((a, i) => a.ballot.outcome === 'approval' && later(i))
  );
}

export interface FlowRoute {
  from: Stage;
  to: Stage;
  kind?: RouteKind;
  tone?: RouteTone;
}

/**
 * The routes to draw. With no sortie, all of them, the conditional ones dimmed and dashed. With one, a route lights
 * only when the sortie took it, in the decision colour through Misato's apartment; one into a skipped stage is faded,
 * and a conditional route is there only for a sortie that took it.
 */
export function flowRoutes(f: Flow | null): FlowRoute[] {
  const tone = (from: Stage, to: Stage, kind?: RouteKind): RouteTone | undefined | null => {
    if (!f) return kind && kind !== 'loop' ? 'dim' : undefined;
    const { states } = f;
    if (kind === 'relay') return !f.forwarded ? null : reached(states.debrief) ? 'ok' : undefined;
    if (kind === 'answer') {
      if (f.actions.length || f.forwarded || states.plan !== 'done') return null;
      return reached(states.debrief) ? 'ok' : undefined;
    }
    if (kind === 'declined') return declined(f) ? 'decision' : null;
    if (kind === 'loop') return !wentBack(f, from) ? undefined : from === 'apt' ? 'decision' : 'ok';
    if (states[from] === 'skip' || states[to] === 'skip') return 'faded';
    if (states[from] !== 'done' || !reached(states[to])) return undefined;
    // B-112: a shortcut lights only when the stage it goes round did not run.
    const round: Partial<Record<string, Stage>> = { 'detect>route': 'intake', 'sync>plug': 'apt' };
    const bypassed = round[`${from}>${to}`];
    if (bypassed && states[bypassed] === 'done') return undefined;
    return from === 'apt' || to === 'apt' ? 'decision' : 'ok';
  };
  const routes = ROUTES.flatMap(([from, to, kind]): FlowRoute[] => {
    const t = tone(from, to, kind);
    return t === null ? [] : [{ from, to, ...(kind ? { kind } : {}), ...(t ? { tone: t } : {}) }];
  });
  // Drawn in this order: a taken route lies over the one that runs the other way between the same two stages.
  const weight = (r: FlowRoute) => (r.tone === 'ok' || r.tone === 'decision' ? 1 : 0);
  return routes.sort((a, b) => weight(a) - weight(b));
}

/** "850 ms", "4.2 s", "3 min 4 s": a stage's time. */
export function stageTime(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.floor((ms % 60_000) / 1000)} s`;
}

const WORDS = {
  en: {
    title: 'Decision timeline',
    titleEva: 'Sephirot · sortie flow',
    none: 'Every route is drawn. Pick a sortie to see the way it took.',
    reading: 'Reading the sortie…',
    timeline: 'Timeline',
    votes: 'The vote',
    stages: {
      detect: 'Ingress',
      intake: 'Intake',
      route: 'Route',
      consult: 'Consult',
      plan: 'Plan',
      magi: 'Review',
      sync: 'Confidence',
      apt: 'Approval',
      plug: 'Grant',
      eva: 'Sandbox',
      debrief: 'Done',
    },
    stagesEva: {
      detect: 'Detection',
      intake: 'Naoko desk',
      route: 'Gendo',
      consult: 'Advise',
      plan: 'Misato plan',
      magi: 'MAGI',
      sync: 'Sync',
      apt: "Misato's apt",
      plug: 'Entry plug',
      eva: 'EVA cages',
      debrief: 'Debrief',
    },
    states: { '': 'not reached', done: 'done', on: 'now', wait: 'waits for you', skip: 'skipped' },
    trust: (t: string) => `provenance: ${t}`,
    forwardedTo: (b: string) => `forwarded to ${b}`,
    awaiting: (b: string) => `awaiting ${b}`,
    returned: (b: string) => `returned from ${b}`,
    from: (b: string) => `from ${b}`,
    replyTo: (b: string) => `reply to ${b}`,
    advisedBy: (a: string) => `advised by ${a}`,
    noAdvice: 'no advice',
    action: (n: number) => `action ${n}`,
    noAction: 'no action',
    signed: 'field signed',
    toOwner: 'to the owner',
    pilot: (p: string) => `pilot ${p || 'unassigned'}`,
    seats: { melchior: 'Rules', balthasar: 'Protect', casper: 'Intent' },
    vote: { approve: 'approve', reject: 'reject', abstain: 'abstain', pending: 'voting', none: '—' },
    notNeeded: 'not needed',
    shadow: 'shadow, not counted',
    veto: 'veto only',
    graph: {
      graph: 'Map',
      textList: 'List',
      view: 'view',
      dependsOn: 'After',
      unlocks: 'Then',
      lineFrom: 'Route from',
      lineTo: 'to',
      toneOk: 'taken',
      toneDecision: 'taken by the owner’s decision',
      toneDim: 'only for some sorties',
      toneFaded: 'not taken',
    },
  },
  it: {
    title: 'Percorso della decisione',
    titleEva: 'Sephirot · flusso della sortita',
    none: 'Tutte le vie sono disegnate. Scegli una sortita per vedere la strada che ha preso.',
    reading: 'Lettura della sortita…',
    timeline: 'Cronologia',
    votes: 'Il voto',
    stages: {
      detect: 'Ingresso',
      intake: 'Accettazione',
      route: 'Percorso',
      consult: 'Consiglio',
      plan: 'Piano',
      magi: 'Verifica',
      sync: 'Fiducia',
      apt: 'Approvazione',
      plug: 'Permesso',
      eva: 'Sandbox',
      debrief: 'Fine',
    },
    stagesEva: {
      detect: 'Rilevamento',
      intake: 'Banco di Naoko',
      route: 'Gendo',
      consult: 'Consiglio',
      plan: 'Piano di Misato',
      magi: 'MAGI',
      sync: 'Sync',
      apt: 'Casa di Misato',
      plug: 'Entry plug',
      eva: 'Gabbie EVA',
      debrief: 'Debrief',
    },
    states: { '': 'non raggiunta', done: 'fatta', on: 'adesso', wait: 'aspetta te', skip: 'saltata' },
    trust: (t: string) => `provenienza: ${t}`,
    forwardedTo: (b: string) => `inoltrata a ${b}`,
    awaiting: (b: string) => `in attesa di ${b}`,
    returned: (b: string) => `tornata da ${b}`,
    from: (b: string) => `da ${b}`,
    replyTo: (b: string) => `risposta a ${b}`,
    advisedBy: (a: string) => `consigliata da ${a}`,
    noAdvice: 'nessun consiglio',
    action: (n: number) => `azione ${n}`,
    noAction: 'nessuna azione',
    signed: 'permesso firmato',
    toOwner: 'decidi tu',
    pilot: (p: string) => `pilota ${p || 'non assegnato'}`,
    seats: { melchior: 'Regole', balthasar: 'Protezione', casper: 'Intento' },
    vote: { approve: 'approva', reject: 'respinge', abstain: 'si astiene', pending: 'al voto', none: '—' },
    notNeeded: 'non serve',
    shadow: 'ombra, non conta',
    veto: 'solo veto',
    graph: {
      graph: 'Mappa',
      textList: 'Elenco',
      view: 'vista',
      dependsOn: 'Dopo',
      unlocks: 'Poi',
      lineFrom: 'Via da',
      lineTo: 'a',
      toneOk: 'presa',
      toneDecision: 'presa per decisione tua',
      toneDim: 'solo per alcune sortite',
      toneFaded: 'non presa',
    },
  },
} as const;

/** Eva's name of each stage on the tree of life. */
const SEPHIROT: Record<Stage, string> = {
  detect: 'Keter',
  intake: 'Binah',
  route: 'Chokhmah',
  consult: 'Gevurah',
  plan: 'Chesed',
  magi: 'Tiferet',
  sync: 'Hod',
  apt: 'Netzach',
  plug: 'Yesod',
  eva: 'Malkuth',
  debrief: 'Da’at',
};

/** Where each stage stands on the map (px; a card is 224 × 104): no route runs behind a third card. */
const PLACE: Record<Stage, readonly [number, number]> = {
  detect: [144, 16],
  debrief: [408, 16],
  eva: [672, 16],
  intake: [16, 168],
  plan: [408, 168],
  apt: [672, 168],
  plug: [936, 168],
  route: [144, 320],
  consult: [408, 320],
  magi: [672, 320],
  sync: [936, 320],
};

export interface StageCard {
  id: Stage;
  n: number;
  name: string;
  sephirah: string;
  state: StageState;
  stateText: string;
  tone: 'ok' | 'warn' | 'info' | 'neutral';
  /** What the stage did for this sortie; '' says nothing. */
  note: string;
  time: string;
  x: number;
  y: number;
}
export interface SeatCard {
  seat: string;
  name: string;
  vote: string;
  tone: 'ok' | 'warn' | 'danger' | 'info' | 'neutral';
  note: string;
}

export function flowWords(language: DateLanguage, eva: boolean) {
  const w = WORDS[language];
  return { ...w, title: eva ? w.titleEva : w.title };
}

/** The map's stages in words, for a sortie or for none. `now` counts the time of the running stage. */
export function flowStages(f: Flow | null, now: number, language: DateLanguage, eva: boolean): StageCard[] {
  const w = WORDS[language];
  const latest = f?.actions.at(-1) as (FlowAction & { evaInstance?: { pilot?: string | null } }) | undefined;
  const ballot = latest?.ballot;
  const note = (id: Stage): string => {
    if (!f) return id === 'sync' ? `≥ ${SYNC_THRESHOLD}%` : '';
    if (f.forwarded && id === 'detect') return w.forwardedTo(f.forwarded);
    if (f.forwarded && id === 'debrief')
      return f.status === 'active' ? w.awaiting(f.forwarded) : w.returned(f.forwarded);
    if (f.states[id] === 'skip') return id === 'consult' && !f.forwarded ? w.noAdvice : '';
    if (f.origin && id === 'detect') return w.from(f.origin);
    if (f.origin && id === 'debrief') return w.replyTo(f.origin);
    if (id === 'intake') return w.trust(f.trust);
    if (id === 'consult') return f.advisor && w.advisedBy(f.advisor);
    if (id === 'plan') return latest ? w.action(f.actions.length) : w.noAction;
    if (id === 'magi') return latest?.tool ?? '';
    if (id === 'sync' && ballot?.sync)
      return `${ballot.sync.value}% · ${ballot.outcome === 'grant' ? w.signed : w.toOwner}`;
    if (id === 'eva' && f.states.eva && ballot) {
      const pilot = latest.evaInstance ? w.pilot(latest.evaInstance.pilot ?? '') : '';
      return [ballot.executor, pilot].filter(Boolean).join(' · ');
    }
    return '';
  };
  return STAGES.map((id, i) => {
    const state = f?.states[id] ?? '';
    const ms = f?.replay ? undefined : state === 'on' ? now - f!.phaseStarted : state === 'done' ? f!.times[id] : undefined;
    return {
      id,
      n: i + 1,
      name: eva ? w.stagesEva[id] : w.stages[id],
      sephirah: eva ? SEPHIROT[id] : '',
      state,
      stateText: f ? w.states[state] : '',
      // Misato's apartment passed means the owner decided: it takes the decision colour, like its routes.
      tone:
        state === 'wait' || (state === 'done' && id === 'apt')
          ? 'warn'
          : state === 'done'
            ? 'ok'
            : state === 'on'
              ? 'info'
              : 'neutral',
      note: note(id),
      time: ms === undefined ? '' : stageTime(ms),
      x: PLACE[id][0],
      y: PLACE[id][1],
    };
  });
}

/** The MAGI's seats for the latest action, then any extra seat; the outcome, pattern and reason of its ballot. */
export function flowVote(f: Flow | null, language: DateLanguage, eva: boolean) {
  const w = WORDS[language];
  const ballot = f?.replay && f.states.magi !== 'done' ? undefined : f?.actions.at(-1)?.ballot;
  const verdicts = ballot?.verdicts;
  const tone = (vote: string): SeatCard['tone'] =>
    vote === 'approve' ? 'ok' : vote === 'reject' ? 'danger' : vote === 'abstain' ? 'warn' : 'neutral';
  const word = (vote: string) => (vote in w.vote ? w.vote[vote as keyof typeof w.vote] : vote);
  const seats = (['melchior', 'balthasar', 'casper'] as const).map((seat): SeatCard => {
    const v = verdicts?.find((x) => x.seat === seat);
    const voting = !v && f?.states.magi === 'on';
    return {
      seat,
      name: eva ? seat.toUpperCase() : w.seats[seat],
      vote: v ? word(v.vote) : voting ? w.vote.pending : verdicts && seat === 'casper' ? w.notNeeded : w.vote.none,
      tone: v ? tone(v.vote) : voting ? 'info' : 'neutral',
      note: eva ? w.seats[seat] : '',
    };
  });
  const extras = (verdicts ?? [])
    .filter((v) => v.seat.startsWith('extra:'))
    .map((v): SeatCard => ({
      seat: v.seat,
      name: v.seat.slice(6),
      vote: word(v.vote),
      tone: tone(v.vote),
      note: v.shadow ? w.shadow : w.veto,
    }));
  return {
    seats: [...seats, ...extras],
    result: ballot
      ? {
          outcome: ballot.outcome,
          tone:
            ballot.outcome === 'grant'
              ? ('ok' as const)
              : ballot.outcome === 'reject'
                ? ('danger' as const)
                : ('warn' as const),
          pattern: ballot.pattern,
          reason: ballot.reason,
        }
      : null,
  };
}
