/**
 * F-185-T04 (docs/design/F-185-T04.md, items 1 to 10): the number of queues starts and stops agents. For each queue up
 * to the saved Queues in parallel, the supervisor proposes one Blue queue.start_batch card per batch, and once the owner
 * approves it starts the batch's steps one at a time through the nervous RPC `queue.startStep` (coding jobs live in
 * the nervous process; this module never builds its own). It ticks on a timer and after a settings save, and learns a
 * job's end or a step's progress from the store on its next tick. A queue above the count drains: its running job
 * finishes, nothing new starts. Plain TypeScript; the runtime gives it the live index, the gate and the RPC.
 */
import type { NoticeLevel } from './notice-levels.ts';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { jobBrief } from './batch-brief.ts';
import { EvaJobs } from './eva-jobs.ts';
import { agentCanStart, type WorkGraphNode } from './live-index.ts';
import type { GrantState, QueueGrant, QueueJob, StandingGrant } from './queue-grants.ts';
import {
  afterRunFailure,
  classifyRunFailure,
  describeFailure,
  queueState,
  allowanceProvider,
  quotaResetAt,
  runnersWithRoom,
  type QueueState,
  type RunFailure,
} from './queue-health.ts';
import { landGreenText, type LandGreenResult } from './queue-land.ts';
import { RpcFault } from './rpc.ts';
import { heldText, nervHold, QUEUE_HOLD_STUCK_MS, type NervHold } from './queue-hold.ts';
import { queueHealth, trackIdle, type QueueCause, type QueueHealth } from './queue-idle.ts';
import {
  queueName,
  runnerAgent,
  runRows,
  stepRunner,
  type QueueRun,
  type Runner,
  type RunnerChoice,
} from './queue-runs.ts';
import {
  allowRequest,
  cardRequest,
  nightRequest,
  onGrantRunner,
  ownCardNote,
  QUEUE_PROMPT,
  type AllowCard,
  type StartBatchCard,
  type StartStepParams,
  type StartStepReply,
} from './queue-start.ts';
import { nearWhen } from './dates.ts';
import { closeBatch, nextBatchText, reportByNerv, withNextBatch } from './queue-close.ts';
import {
  QueueStore,
  VERIFY_BRIEF,
  type QueueBatch,
  type QueueControl,
  type QueueNext,
  type StuckReason,
} from './queue-store.ts';
import { ownerOnly, sweepProposal, type StepEvidence } from './queue-sweep.ts';
import type { UndoableNeed } from './queue-undoable.ts';
import { nextInQueue, type OpenPrCount, type PrWait, type QueueWait, type RunningJob } from './queues.ts';
import { BUSY_GAP_MS, BUSY_SAID_AFTER_MS, RESUME_SHARE, WAITING_CHECKS_LIMIT, type Waiting } from './github-busy.ts';
import {
  TakenUnread,
  unreadPr,
  waitingJobCards,
  withTaken,
  type TakenSteps,
  type WaitingJobCard,
} from './step-taken.ts';
import { AGY_USAGE_EVERY_MS } from './agy-usage.ts';
import type { AllowanceSnapshot } from './usage-allowance.ts';
export type { StartStepReply } from './queue-start.ts';

/** B-447-T05: a standing queue approval proposed with no end time and no step limit ends this long after its proposal. */
const STANDING_DEFAULT_MS = 12 * 3_600_000;

export interface QueueSupervisorDeps {
  /** The service's database: the queue tables and the EVA receipts (the repository locks). */
  db: DatabaseSync;
  /** The saved forecast settings: `queues` is the number of queues that run (none saved: none run). */
  settings(): { queues?: number; runs?: readonly QueueRun[] };
  /** The live index's work graph; null when it cannot be read. */
  nodes(): Promise<readonly WorkGraphNode[] | null>;
  /** config.json codingRepos ids. */
  repos(): readonly string[];
  /** config.json queueRunner, or its default. */
  queueRunner(): RunnerChoice;
  /** The owner's local model, for opencode-local. */
  localModel(): string | undefined;
  language(): 'en' | 'it';
  /** The owner's note on a step (F-169-T02), as the agent is told it. */
  note(ref: string): string | undefined;
  /** A card's decision and expiry; null when there is no such card. */
  approval(id: string): { decision: string | null; expires: string } | null;
  /** B-444-T07: declines a pending queue card whose grant is gone (absent: such cards wait for their expiry). */
  cancelCard?(id: string): Promise<unknown>;
  /** The approvals path (`runtime.act`, as `/api/actions` uses). */
  act(action: {
    request: string;
    tool: string;
    args: Record<string, unknown>;
  }): Promise<{ approvalId?: string; outcome: string; reason: string }>;
  /** The nervous RPC `queue.startStep`. */
  startStep(params: StartStepParams): Promise<StartStepReply>;
  /**
   * F-185-T34: the nervous RPC `queue.coverBatch`: a batch of a queue whose grant holds starts with no card (its start
   * card approved by the grant). Absent: no queue card, one start card per batch (F-185-T04).
   */
  coverBatch?(params: { grant: string; request: string; card: StartBatchCard }): Promise<{ approvalId: string }>;
  /** F-185-T37: the closing sweep's evidence for a finished batch (absent: none is read, nothing is proposed to close). */
  sweepEvidence?(batch: QueueBatch): ReadonlyMap<string, StepEvidence> | Promise<ReadonlyMap<string, StepEvidence>>;
  /** F-185-T37: freezes the queue's next batch once its batch is closed (`queue N next`; absent: nothing freezes). */
  next?(queue: number): Promise<QueueNext>;
  /** config.json timeZone, for the queue card's end (absent: the machine's). */
  timeZone?(): string | undefined;
  /** F-164-T93: the nervous RPC `queue.stopJob`: stops the queue's running job, its step back to Ready. */
  stopJob?(queue: number): Promise<unknown>;
  /** F-185-T11: a repository's open PR count (absent: not checked). */
  openPrs?(repo: string): OpenPrCount;
  /** B-516-T01: a repository's open PRs and claims as GitHub has them now; rejects when unread (absent: not asked). */
  taken?(repo: string): Promise<TakenSteps>;
  prLimit?: number;
  /** F-260-T01: the check jobs that wait on GitHub in these repositories; rejects when unknown (absent: not asked). */
  waitingChecks?(repos: readonly string[]): Promise<Waiting>;
  /** F-260-T01: no new step above this many (default WAITING_CHECKS_LIMIT; 0: the rule is off). */
  waitingChecksLimit?: number;
  /** F-221-T01: one inbox message when a queue gets Stuck (absent: none is sent). */
  notify?(message: string, level: NoticeLevel): void;
  /**
   * B-435-T04: NERV's quiet hours (the watch's `quietHours`, as stall notices use them): a stuck queue's card is held,
   * not dropped, and said at the first pass after they end if the queue is still stuck (absent: never quiet).
   */
  quiet?(now: Date): boolean;
  /** F-185-T35: when the quiet hours running now end; null outside them (absent: no night card). */
  quietEnd?(now: Date): Date | null;
  /** B-463-T01: when the quiet hours running now began; null outside them (absent: no night card). */
  quietStart?(now: Date): Date | null;
  /** F-221-T01: the providers' allowance snapshots (F-170-T06), for when a usage limit resets (absent: unknown). */
  allowances?(): readonly AllowanceSnapshot[];
  /** B-440-T01: GB free on the data volume; below DISK_MIN_FREE_GB no new job starts (absent: not checked). */
  freeGB?(): number;
  /** B-441-T11: the PR numbers opened from `branch` in voidbrain/`repo`, open or not (absent: none known). */
  branchPrs?(repo: string, branch: string): Promise<readonly number[]>;
  /** B-440-T01: sweeps one coding repository's idle worktrees (absent: no sweep runs). */
  sweep?(repo: string): Promise<void>;
  /** B-441-T12: starts the repository's lander for its green, reviewed PRs and names the failing ones (absent: none). */
  landGreen?(repo: string): Promise<LandGreenResult>;
  /** F-240-T02: the lander's rows (src/lander.ts), to see which PRs a train landed (absent: no verify job starts). */
  landings?(): readonly { id: number; repo: string; pr: number; state: string }[];
  /** F-240-T02: starts the verify job (docs/decisions/verify-job.md) for the steps of a landed train, one repository. */
  startVerify?(job: { repo: string; steps: string[] }): Promise<void>;
  /** B-441-T12: one line in the queue log (absent: none is written). */
  log?(line: string): void;
  /** B-449-T03: whether a process of the runner runs on this machine (absent: an outside claim never times out). */
  agentAlive?(runner: string): boolean;
  now?(): Date;
}

/** B-490-T01, B-581: a full process queue (nothing sent) or a late answer (outcome unknown): no refusal, asked again. */
const isBusy = (e: unknown): e is RpcFault => e instanceof RpcFault && (e.code === -32001 || e.code === -32004);

/** B-449-T03: an outside agent's claim with no live process ends once it is this old. */
export const OUTSIDE_AGENT_TIMEOUT_MS = 2 * 60 * 60_000;

/** B-441-T12: a held repository's lander is asked for at most this often. */
export const LAND_EVERY_MS = 10 * 60_000;

/** B-482: a done step of a closed batch is swept again at most this often, until its verdict settles. */
export const LATE_SWEEP_EVERY_MS = 30 * 60_000;
/** B-482: at most this many steps per pass (each reads gh three times). */
const LATE_SWEEP_STEPS = 3;
/** B-482 review of #2169: the owner hears the late sweep's verdicts in one digest at most this often. */
export const LATE_DIGEST_EVERY_MS = 4 * 60 * 60_000;

/** B-440-T01: below this much free space (GB) the queues start nothing new. */
export const DISK_MIN_FREE_GB = 20;
/** B-440-T01: the nightly sweep runs from this hour, in the owner's time zone. */
const NIGHT_SWEEP_HOUR = 3;
/** F-185-T37: the first wait before a closed batch's freeze that found nothing or failed is asked again; it doubles. */
const FREEZE_RETRY_MS = 5 * 60_000;
const FREEZE_RETRY_MAX_MS = 60 * 60_000;

/** What a queue is doing, for the views (F-185-T21). */
export interface QueueStatus {
  queue: number;
  /** F-221-T01: Running, Waiting, Stuck or Idle; F-164-T93: Paused while the owner's control holds it. */
  state: QueueState;
  /** F-164-T93: the owner's Pause or Stop, or null while it runs. */
  control: QueueControl | null;
  /** B-441-T04: NERV's own pause while every open step waits on other work (src/queue-hold.ts), or null. */
  held: string | null;
  /** B-441-T04, review of #1907: NERV's hold has lasted past QUEUE_HOLD_STUCK_MS: the queue is stuck. */
  heldStuck?: boolean;
  /** B-505-T02: the queue is above the count: its running job finishes and nothing new starts. */
  drains?: boolean;
  batch: number | null;
  grant: GrantState | null;
  job: { step: string; jobId: string; runner: string } | null;
  /** Why it starts nothing now, in NERV's language; null while a job runs or nothing is pending. */
  wait: string | null;
  /** B-441-T01: the kinds behind `wait`, for the queue health (src/queue-idle.ts). */
  causes: QueueCause[];
  /** B-545: the approval id of the card behind the cause 'card'. */
  approval?: string | null;
  waiting: QueueWait[];
}

/** F-221-T01: a queue's run failure in this pass: Stuck on one, or waiting until a limit resets. */
interface Health {
  stuck: RunFailure | null;
  until: string | null;
}

/** Below the ledger's 8192-byte cap on an action's arguments. */
const CARD_MAX_BYTES = 8000;

/** B-492-T01: how long a window named without its share holds a queue. */
const UNKNOWN_SHARE_MS = 60 * 60_000;
const WORDS = {
  en: {
    noBatch: 'no batch frozen',
    outside: (runner: string) => `run by ${runner} outside NERV`,
    card: 'waits for your start card',
    declined: 'declined: save the queue count to ask again',
    expired: 'expired: save the queue count to ask again',
    notApproved: 'refused when approved: save the queue count to ask again',
    noCard: (why: string) => `no card: ${why}`,
    coverLate: (why: string) => `no card yet: ${why} Tried again on the next pass.`,
    reconcile: 'waits for you to reconcile (nerv eva reconcile)',
    drains: 'drains after this step',
    above: 'above the queue count: resumes when it rises',
    done: (batch: number) => `batch ${batch} done: next batch's card`,
    index: 'the live index cannot be read',
    busy: (repo: string) => `repository ${repo} busy`,
    noAdapter: (step: string, runner: string) => `${step}: ${runner} has no headless job adapter`,
    notRepo: (step: string, repo: string) => `${step}: ${repo} is not in codingRepos`,
    waitsOn: (step: string, on: string, queue: string) => `${step} waits on ${on} (${queue})`,
    queue: (letter: string) => letter,
    parked: 'parked',
    verification: 'awaiting verification',
    verificationSkip: (on: string) => `waits on ${on}, awaiting verification`,
    // B-516-T01: a batch step the queue will not start now, said on the River.
    inPrWait: (step: string, pr: number) =>
      `${step} is already in PR #${pr}: it does not start again until that PR merges or its fix lands`,
    claimedWait: (step: string, by: string | undefined) =>
      `${step} is claimed${by ? ` by ${by}` : ''}: the queue takes the next step`,
    notReadyWait: (step: string) => `${step} is no longer ready for the queue`,
    jobCardWait: (step: string, job: string) => `${step} is done in ${job}, whose Open PR card waits for you`,
    jobOpeningWait: (step: string, job: string) => `${step} is done in ${job}, and its approved PR is not open yet`,
    githubBusy: (n: number) => `GitHub is busy: ${n} ${n === 1 ? 'check' : 'checks'} waiting`,
    githubBusyLong: (since: string, n: number, oldest: string) =>
      `The queues start nothing since ${since} because GitHub is busy: ${n} checks wait for a runner on GitHub, the oldest in a run from ${oldest}. The queues start again by themselves once fewer checks wait; if the number does not fall, look at the runners on GitHub.`,
    takenCut: (repo: string, n: number) =>
      `${repo} has more than ${n} open PRs and the list was cut: nothing starts there until fewer are open`,
    takenFilesCut: (step: string, pr: number) =>
      `${step} may already be in PR #${pr}, which changes more files than GitHub lists: it waits until that PR merges or closes`,
    takenUnread: (repo: string, e: unknown) =>
      `the open PRs and claims of ${repo} cannot be read: ${
        e instanceof TakenUnread && e.timedOut
          ? 'GitHub did not answer in time'
          : e instanceof TakenUnread && e.status
            ? `GitHub answered HTTP ${e.status}`
            : 'GitHub could not be asked'
      }`,
    prs: (w: PrWait) =>
      w.open === null
        ? `the open PRs of ${w.repo} cannot be counted`
        : w.draftCap !== undefined
          ? `${w.repo} has ${w.drafts} draft PRs (cap ${w.draftCap}): fix or close some`
          : `${w.repo} has ${w.open} ready PRs (limit ${w.limit})`,
    tried: 'job ended, step still open: waits for you',
    unreported: (letter: string, step: string) =>
      `${letter}: the job on ${step} ended without reporting its step: it is still open. Mark it done or skipped, or start it again.`,
    fromPr: (letter: string, step: string, pr: number) =>
      `${letter}: the job on ${step} ended without reporting; marked done from its PR #${pr}.`,
    failed: (why: string) => `start failed: ${why}`,
    tooLarge: "the card would be over 8 KB: shorten the owner's notes on its steps",
    resets: (at: string) => `waits for the provider's reset at ${at}`,
    usageReading: 'waits for the next reading of Antigravity’s limits',
    usageUnknown: 'waits for the next reading of Antigravity’s limits: the last one gives no share for a window',
    selfResume: (at: string) => `the job's own session resumes on its own at ${at}`,
    switchOffer: (letter: string, held: string, other: string, at: string) =>
      `${letter} is held by ${held}'s limit until ${at}. ${other} is signed in and has room: approve this card to finish the batch on ${other}, or decline to wait for the reset.`,
    stuck: (letter: string, step: string, why: string) => `${letter} is stuck on ${step}: ${why}`,
    lateHead: 'Closing sweep: PRs that merged after their batch closed.',
    lateClose:
      'Can close (PR merged, CI on main green on the first attempt; NERV does not open the records-only PR yet, a verify queue closes them meanwhile):',
    lateOwner: 'Steps only you can check (kept implemented):',
    held: (letter: string, on: string) =>
      `${letter} is paused by NERV: every open step waits on ${on}. It resumes by itself once that clears.`,
    log: 'Last lines of the log:',
    paused: 'paused: Resume takes its next ready step',
    pausing: 'pauses after this step',
    stopped: 'stopped: Resume starts its step again',
    queueCard: 'waits for your queue card',
    grantEnd: "the queue grant's end passed",
    grantChanged: "the queue's runner or model changed",
    runEnded: "the queue's end passed: nothing more starts",
    stepsDone: "the queue grant's steps are done",
    aboveCount: 'the queue is above the queue count',
    stuckHead: (letter: string) =>
      `${letter} cannot start anything: no step can run now, so no batch was frozen. Why, and what would unstick it:`,
    and: 'and',
    waitsOnPrerequisite: (steps: string, on: string, many: boolean) =>
      many
        ? `${steps} wait on ${on}: they can start once that step is done or merged.`
        : `${steps} waits on ${on}: it can start once that step is done or merged.`,
    heldByQueue: (steps: string, letter: string, many: boolean) =>
      many
        ? `${steps} are in ${letter}'s batch: they are free once ${letter} is done with them or stops.`
        : `${steps} is in ${letter}'s batch: it is free once ${letter} is done with it or stops.`,
    inPr: (step: string, pr: number) => `${step} is already in PR #${pr}: merging or closing that PR moves it on.`,
    night: (step: string) => `${step} is drafted for a night queue: confirm or clear the night's drafts.`,
    releaseWait: (step: string, on: string) => `${step} waits for a release with ${on}`,
    release: (step: string, on: string) =>
      `${step} waits for a release with ${on}: it can start once that release is published.`,
    skippedTwice: (step: string, note: string) =>
      `${step} was skipped twice${note ? ` (${note})` : ''}: fix that, then name it on the queue's run.`,
    skippedOnce: (step: string, note: string) =>
      `${step} was skipped${note ? ` (${note})` : ''} and nothing changed for it since: it can start again once its status, readiness, block or hours, a prerequisite or its PR changes, when you name it on the queue's run (once), or when you freeze it by hand.`,
    undoable: (step: string, need: UndoableNeed) =>
      `${step} ${{ owner: 'needs your decision or approval first', check: 'needs a browser, visual, live, device or printer check a job cannot make', package: 'needs a new package or a Bricks part first' }[need]}: it can start once its task file changes, or when you name it on the queue's run.`,
    noneReady:
      'No step in the work graph is ready for an agent: marking one ready, or finishing what the steps wait on, gives the queue work.',
    disk: (gb: string) => `waits for disk space: ${gb} GB free, under ${DISK_MIN_FREE_GB} GB`,
    diskCard: (gb: string) =>
      `The disk is nearly full: ${gb} GB free, under ${DISK_MIN_FREE_GB} GB. The queues start no new job until space is back; the worktree sweep runs now.`,
    diskStill: (gb: string) =>
      `The worktree sweep is done and the disk is still low: ${gb} GB free, still under ${DISK_MIN_FREE_GB} GB. Free space by hand; the queues stay paused until then.`,
  },
  it: {
    noBatch: 'nessun lotto congelato',
    outside: (runner: string) => `in mano a ${runner} fuori da NERV`,
    card: 'aspetta la tua carta di avvio',
    declined: 'rifiutata: salva il numero di code per chiedere di nuovo',
    expired: 'scaduta: salva il numero di code per chiedere di nuovo',
    notApproved: "rifiutata all'approvazione: salva il numero di code per chiedere di nuovo",
    noCard: (why: string) => `nessuna carta: ${why}`,
    coverLate: (why: string) => `ancora nessuna carta: ${why} Riprovo al prossimo giro.`,
    reconcile: 'aspetta che tu riconcili (nerv eva reconcile)',
    drains: 'si svuota dopo questo passo',
    above: 'oltre il numero di code: riprende quando sale',
    done: (batch: number) => `lotto ${batch} finito: carta del prossimo lotto`,
    index: "l'indice live non si legge",
    busy: (repo: string) => `repository ${repo} occupato`,
    noAdapter: (step: string, runner: string) => `${step}: ${runner} non ha un adattatore per job headless`,
    notRepo: (step: string, repo: string) => `${step}: ${repo} non è in codingRepos`,
    waitsOn: (step: string, on: string, queue: string) => `${step} aspetta ${on} (${queue})`,
    queue: (letter: string) => letter,
    parked: 'parcheggiato',
    verification: 'in attesa di verifica',
    verificationSkip: (on: string) => `aspetta ${on}, in attesa di verifica`,
    // B-516-T01: un passo del lotto che la coda non avvia ora, detto sulla River.
    inPrWait: (step: string, pr: number) =>
      `${step} è già nella PR #${pr}: non riparte finché quella PR non è unita o non arriva la sua correzione`,
    claimedWait: (step: string, by: string | undefined) =>
      `${step} è rivendicato${by ? ` da ${by}` : ''}: la coda prende il passo successivo`,
    notReadyWait: (step: string) => `${step} non è più pronto per la coda`,
    jobCardWait: (step: string, job: string) => `${step} è fatto in ${job}: la carta per aprire la sua PR ti aspetta`,
    jobOpeningWait: (step: string, job: string) =>
      `${step} è fatto in ${job}: la sua PR è approvata ma non ancora aperta`,
    githubBusy: (n: number) => `GitHub è occupato: ${n} ${n === 1 ? 'controllo' : 'controlli'} in attesa`,
    githubBusyLong: (since: string, n: number, oldest: string) =>
      `Le code non avviano nulla da ${since} perché GitHub è occupato: ${n} controlli aspettano un runner su GitHub, il più vecchio in un'esecuzione da ${oldest}. Le code ripartono da sole quando i controlli in attesa calano; se il numero non scende, guarda i runner su GitHub.`,
    takenCut: (repo: string, n: number) =>
      `${repo} ha più di ${n} PR aperte e l'elenco è tagliato: lì non parte nulla finché non sono meno`,
    takenFilesCut: (step: string, pr: number) =>
      `${step} potrebbe essere già nella PR #${pr}, che cambia più file di quanti GitHub ne elenca: aspetta che quella PR sia unita o chiusa`,
    takenUnread: (repo: string, e: unknown) =>
      `le PR aperte e le rivendicazioni di ${repo} non si leggono: ${
        e instanceof TakenUnread && e.timedOut
          ? 'GitHub non ha risposto in tempo'
          : e instanceof TakenUnread && e.status
            ? `GitHub ha risposto HTTP ${e.status}`
            : 'non è stato possibile interrogare GitHub'
      }`,
    prs: (w: PrWait) =>
      w.open === null
        ? `le PR aperte di ${w.repo} non si contano`
        : w.draftCap !== undefined
          ? `${w.repo} ha ${w.drafts} PR in bozza (tetto ${w.draftCap}): sistemane o chiudine`
          : `${w.repo} ha ${w.open} PR pronte (limite ${w.limit})`,
    tried: 'job finito, passo ancora aperto: aspetta te',
    unreported: (letter: string, step: string) =>
      `${letter}: il job su ${step} è finito senza riportare il suo passo: è ancora aperto. Segnalo fatto o saltato, oppure riavvialo.`,
    fromPr: (letter: string, step: string, pr: number) =>
      `${letter}: il job su ${step} è finito senza riportare; segnato fatto dalla sua PR #${pr}.`,
    failed: (why: string) => `avvio fallito: ${why}`,
    tooLarge: 'la carta supererebbe 8 KB: accorcia le note del proprietario sui suoi passi',
    resets: (at: string) => `aspetta il ripristino del fornitore alle ${at}`,
    usageReading: 'aspetta la prossima lettura dei limiti di Antigravity',
    usageUnknown: 'aspetta la prossima lettura dei limiti di Antigravity: l’ultima non dà la quota di una finestra',
    selfResume: (at: string) => `la sessione del job riparte da sola alle ${at}`,
    switchOffer: (letter: string, held: string, other: string, at: string) =>
      `${letter} è ferma per il limite di ${held} fino a ${at}. ${other} ha l'accesso e ha margine: approva questa carta per finire il lotto con ${other}, oppure rifiuta e aspetta il ripristino.`,
    stuck: (letter: string, step: string, why: string) => `${letter} è bloccata su ${step}: ${why}`,
    lateHead: 'Sweep di chiusura: PR unite dopo la chiusura del loro lotto.',
    lateClose:
      'Si possono chiudere (PR unita, CI su main verde al primo tentativo; NERV non apre ancora la PR dei soli record, intanto le chiude una coda di verifica):',
    lateOwner: 'Passi che solo tu puoi controllare (restano implementati):',
    held: (letter: string, on: string) =>
      `${letter} è in pausa da NERV: ogni passo aperto aspetta ${on}. Riprende da sola quando si sblocca.`,
    log: 'Ultime righe del log:',
    paused: 'in pausa: Riprendi avvia il prossimo passo pronto',
    pausing: 'va in pausa dopo questo passo',
    stopped: 'fermata: Riprendi riavvia il suo passo',
    queueCard: 'aspetta la tua carta della coda',
    grantEnd: 'il permesso della coda è scaduto',
    grantChanged: 'il runner o il modello della coda è cambiato',
    runEnded: 'la fine della coda è passata: non parte altro',
    stepsDone: 'i passi del permesso della coda sono finiti',
    aboveCount: 'la coda è oltre il numero di code',
    stuckHead: (letter: string) =>
      `${letter} non può avviare nulla: nessun passo può partire ora, quindi nessun lotto è stato congelato. Perché, e cosa la sbloccherebbe:`,
    and: 'e',
    waitsOnPrerequisite: (steps: string, on: string, many: boolean) =>
      many
        ? `${steps} aspettano ${on}: possono partire quando quel passo è finito o unito.`
        : `${steps} aspetta ${on}: può partire quando quel passo è finito o unito.`,
    heldByQueue: (steps: string, letter: string, many: boolean) =>
      many
        ? `${steps} sono nel lotto di ${letter}: si liberano quando ${letter} li ha finiti o si ferma.`
        : `${steps} è nel lotto di ${letter}: si libera quando ${letter} lo ha finito o si ferma.`,
    inPr: (step: string, pr: number) => `${step} è già nella PR #${pr}: unire o chiudere quella PR lo sblocca.`,
    night: (step: string) => `${step} è in bozza per una coda notturna: conferma o svuota le bozze della notte.`,
    releaseWait: (step: string, on: string) => `${step} aspetta un rilascio con ${on}`,
    release: (step: string, on: string) =>
      `${step} aspetta un rilascio con ${on}: può partire quando quel rilascio è pubblicato.`,
    skippedTwice: (step: string, note: string) =>
      `${step} è stato saltato due volte${note ? ` (${note})` : ''}: risolvi il motivo, poi indicalo nella corsa della coda.`,
    skippedOnce: (step: string, note: string) =>
      `${step} è stato saltato${note ? ` (${note})` : ''} e da allora non è cambiato nulla: può ripartire quando cambiano il suo stato, la prontezza, il blocco o le ore, un prerequisito o la sua PR, quando lo indichi nella corsa della coda (una volta), o quando lo congeli a mano.`,
    undoable: (step: string, need: UndoableNeed) =>
      `${step} ${{ owner: 'aspetta prima la tua decisione o approvazione', check: 'richiede un controllo nel browser, visivo, dal vivo, su un dispositivo o sulla stampante che un job non può fare', package: 'richiede prima un nuovo pacchetto o una parte di Bricks' }[need]}: può partire quando il suo file di task cambia, o quando lo indichi nella corsa della coda.`,
    noneReady:
      'Nessun passo del grafo di lavoro è pronto per un agente: segnarne uno pronto, o finire ciò che i passi aspettano, dà lavoro alla coda.',
    disk: (gb: string) => `aspetta spazio su disco: ${gb} GB liberi, sotto i ${DISK_MIN_FREE_GB} GB`,
    diskCard: (gb: string) =>
      `Il disco è quasi pieno: ${gb} GB liberi, sotto i ${DISK_MIN_FREE_GB} GB. Le code non avviano nuovi job finché lo spazio non torna; la pulizia dei worktree parte ora.`,
    diskStill: (gb: string) =>
      `La pulizia dei worktree è finita e il disco è ancora basso: ${gb} GB liberi, ancora sotto i ${DISK_MIN_FREE_GB} GB. Libera spazio a mano; le code restano in pausa fino ad allora.`,
  },
} as const;

export class QueueSupervisor {
  private readonly deps: QueueSupervisorDeps;
  private readonly store: QueueStore;
  private statuses: QueueStatus[] = [];
  /** B-441-T01: since when each queue that should work has started nothing. */
  private idleSince = new Map<number, string>();
  /** B-441-T04, review of #1907: each held queue's spell: since when, and whether its notice went out. */
  private holds = new Map<number, { since: string; said: boolean }>();
  /** What each queue held in this pass waits on. */
  private heldOn = new Map<number, NervHold>();
  private ticking?: Promise<void>;
  private again = false;
  /** A settings save since the last pass: a refused card may be proposed again. */
  private resaved = false;
  /** F-164-T93: queues resumed since the last pass: a Stuck queue's refused card is proposed again. */
  private readonly resumed = new Set<number>();
  private timer?: NodeJS.Timeout;
  /** B-440-T01: the last batch of each queue whose end has swept the repositories. */
  private readonly sweptBatch = new Map<number, number>();
  /**
   * F-185-T37: a closed batch whose next freeze found nothing or failed: not asked again before `until`, unless the
   * startable steps (`graph`, null when unread) or the queue count changed since (review of #2027); Resume clears it.
   */
  private readonly freezeWait = new Map<
    number,
    { batch: number; until: number; ms: number; graph: string | null; count: number }
  >();
  /** B-440-T01: the local day of the last nightly sweep ('' before the first); undefined until the first pass. */
  private nightlyDay?: string;
  /** B-440-T01: whether the disk was low in the last pass (one notice per spell). */
  private diskLow = false;
  /** B-440-T01, review of #1932: the low spell's notice was said (it waits for quiet hours to end). */
  private diskSaid = false;
  /** F-260-T01: this pass's read, whether the queues hold for GitHub, and whether the log already said it is unread. */
  private busyRead: Promise<Waiting | null> | undefined;
  private busy = false;
  private busyUnread = '';
  /** B-441-T12: when each repository's lander was last asked for (ms). */
  private readonly landAsked = new Map<string, number>();
  /** B-441-T14: the free GB after the low-disk sweep when it is still under the minimum, until said once. */
  private diskStill: number | null = null;
  private diskStillSaid = false;
  /** B-440-T01: the repositories a sweep is running in now, with that sweep. */
  private readonly sweeping = new Map<string, Promise<void>>();
  /** B-441-T14, review of #2024: counts low spells, so a sweep that ends in a later spell says nothing for it. */
  private diskSpell = 0;
  /** B-482 review of #2169: when the owner last got the late sweep's digest (this service run). */
  private lateDigest?: number;
  /** B-490-T02: when this supervisor started; a refusal from before it may be one the code before B-490-T01 wrote. */
  private readonly started: string;

  constructor(deps: QueueSupervisorDeps) {
    this.deps = deps;
    this.started = (deps.now?.() ?? new Date()).toISOString();
    this.store = new QueueStore(deps.db);
    new EvaJobs(deps.db);
  }

  /** Each queue's state after the last pass. */
  status(): QueueStatus[] {
    return this.statuses.map((s) => ({ ...s, waiting: [...s.waiting] }));
  }

  /** Ticks every `everyMs` (60 s in the service). */
  start(everyMs = 60_000): void {
    this.stop();
    this.timer = setInterval(
      () => void this.tick().catch(() => console.error('Queue supervisor tick failed.')),
      everyMs,
    );
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The owner saved the queue count: a declined or expired card may be asked again. */
  saved(): Promise<void> {
    this.resaved = true;
    return this.tick();
  }

  /**
   * The owner saved the forecast settings: a changed queue count, or any save while a queue is Stuck (its fix text
   * says to save the count), asks for a refused card again; any other save only ticks.
   */
  settingsSaved(countChanged: boolean): Promise<void> {
    return countChanged || this.statuses.some((s) => s.state === 'stuck') ? this.saved() : this.tick();
  }

  /**
   * F-164-T93: the owner's Pause, Stop or Resume of one queue, or Pause all and Resume all. Pause lets the running
   * step finish and takes no more; Stop stops the running job now, its work kept on its branch and its step back to
   * Ready; Resume takes the next ready step, the stopped one first, and asks for a new card when the queue was Stuck
   * (a card the owner declined stays declined). The Stop reaches the running job in the pass that follows, and again in
   * every pass until the job is marked stopped, so a Stop stored mid-pass or a failed call still stops it.
   */
  async control(queue: number | 'all', action: 'pause' | 'stop' | 'resume'): Promise<void> {
    this.setControl(queue, action);
    return this.tick();
  }

  /** B-545: the control stored, without the pass that obeys it. */
  setControl(queue: number | 'all', action: 'pause' | 'stop' | 'resume'): void {
    const now = this.deps.now?.() ?? new Date();
    if (queue === 'all') {
      if (action === 'pause') this.store.pauseAll(now);
      else if (action === 'resume')
        for (const q of this.store.resumeAll()) {
          this.resumed.add(q);
          this.freezeWait.delete(q);
        }
      else throw new Error('Stop acts on one queue; all queues take Pause or Resume.');
    } else if (action === 'resume') {
      this.store.setControl(queue, null);
      this.resumed.add(queue);
      this.freezeWait.delete(queue);
    } else if (action === 'pause') this.store.setControl(queue, 'paused', now);
    else if (action === 'stop') this.store.setControl(queue, 'stopped', now);
    else throw new Error('A queue takes pause, stop or resume.');
  }

  /** One pass at a time; a tick asked for during a pass runs once after it. */
  tick(): Promise<void> {
    if (this.ticking) {
      this.again = true;
      return this.ticking;
    }
    this.ticking = (async () => {
      // Yield first, so `ticking` is set before the pass runs: a tick asked for from inside it waits its turn.
      await null;
      try {
        do {
          this.again = false;
          await this.pass();
        } while (this.again);
      } finally {
        this.ticking = undefined;
      }
    })();
    return this.ticking;
  }

  private get words() {
    return WORDS[this.deps.language()];
  }

  private async pass(): Promise<void> {
    const now = this.deps.now?.() ?? new Date();
    const settings = this.deps.settings();
    const count = settings.queues ?? 0;
    const resaved = this.resaved;
    this.resaved = false;
    const resumed = new Set(this.resumed);
    this.resumed.clear();
    let nodes: readonly WorkGraphNode[] | null | undefined;
    const graph = async () => (nodes === undefined ? (nodes = await this.deps.nodes().catch(() => null)) : nodes);
    await this.sayStuck(now, settings, graph);
    this.heldOn.clear();
    this.busyRead = undefined;
    this.nightlySweep(now);
    await this.cancelOrphans(now);
    const lowGB = this.checkDisk(now);
    if (lowGB === null) await this.proposeNight(now, settings, count);
    const queues = new Set([...this.store.batches().keys(), ...Array.from({ length: count }, (_, i) => i + 1)]);
    const out: QueueStatus[] = [];
    const healths = new Map<QueueStatus, Health>();
    for (const queue of [...queues].sort((a, b) => a - b)) {
      const st: QueueStatus = {
        queue,
        state: 'idle',
        control: this.store.control(queue),
        held: null,
        batch: null,
        grant: null,
        job: null,
        wait: null,
        causes: [],
        waiting: [],
      };
      out.push(st);
      const health: Health = { stuck: null, until: null };
      healths.set(st, health);
      const running = this.store.grants.running(queue);
      if (running) st.job = { step: running.step, jobId: running.jobId, runner: running.runner };
      // F-164-T93: a stopped queue's job that no Stop has reached yet (the nervous side marks it once it stops it).
      if (st.control === 'stopped' && running && !running.stopped)
        await this.deps
          .stopJob?.(queue)
          .catch(() => console.error(`${queueName(queue)} stop failed; the next pass retries.`));
      const b = this.store.current(queue);
      if (!b) {
        st.wait = this.words.noBatch;
        continue;
      }
      st.batch = b.batch;
      // B-440-T01: a batch whose steps are all done frees its worktrees' installs, once.
      if (!running && !b.steps.some((s) => s.state === 'open') && this.sweptBatch.get(queue) !== b.batch) {
        this.sweptBatch.set(queue, b.batch);
        this.sweepAll();
      }
      // F-185-T37: a finished batch no agent runs closes by itself, and the next one freezes.
      if (!running && !b.steps.some((s) => s.state === 'open')) await this.closeFinished(queue, b, count, graph);
      // F-185-T34: a queue grant past its end, or for another runner or model than the queue's now, ends first.
      if (this.deps.coverBatch && !st.control && queue <= count) this.holdStanding(queue, settings, now);
      const g = this.store.grants.get(queue, b.batch);
      st.grant = g?.state ?? null;
      if (st.control) {
        // F-164-T93: a paused queue lets its running step finish and takes no more; a stopped one starts nothing.
        st.wait = st.control === 'stopped' ? this.words.stopped : running ? this.words.pausing : this.words.paused;
        continue;
      }
      if (queue > count) {
        // Review of #1888: a queue above the count runs on no grant; its running job's push asks.
        if (this.deps.coverBatch) this.store.grants.endStanding(queue, this.words.aboveCount, now);
        // Draining: the running job finishes; nothing new starts until the count rises again.
        st.wait = running ? this.words.drains : this.words.above;
        st.drains = true;
        continue;
      }
      let outside = this.store.agent(queue, b.batch);
      // B-449-T03: a claim older than the timeout whose runner has no live process ends by itself.
      if (
        outside &&
        !outside.ended &&
        !running &&
        this.deps.agentAlive &&
        now.getTime() - Date.parse(outside.since) > OUTSIDE_AGENT_TIMEOUT_MS &&
        !this.deps.agentAlive(outside.runner)
      )
        outside = this.store.end(queue, now);
      if (outside && !outside.ended && !running) {
        st.wait = this.words.outside(outside.runner);
        continue;
      }
      // B-440-T01: a low disk starts nothing new (a running job finishes).
      if (lowGB !== null) {
        st.wait = this.words.disk(lowGB.toFixed(1));
        st.causes = ['disk'];
        continue;
      }
      await this.queuePass(queue, b, g, { now, settings, resaved, resumed: resumed.has(queue), graph, st, health });
    }
    await this.lateSweep(now, graph);
    await this.verifyLanded();
    this.trackHolds(out, now);
    this.nameReleaseWaits(out);
    for (const [st, h] of healths) {
      st.state = queueState({
        paused: st.control !== null || (st.held !== null && !st.heldStuck),
        stuck: h.stuck,
        running: st.job !== null,
        waits: h.until ? { until: h.until } : st.waiting.length ? { on: st.waiting.map((w) => w.on) } : null,
        openSteps: 0,
      }).state;
      if (st.heldStuck && st.control === null) st.state = 'stuck';
    }
    this.statuses = out;
    this.idleSince = trackIdle(this.idleSince, out, count, now);
    // A hold past its limit is idle since the hold began, so health names it at once.
    for (const st of out) if (st.heldStuck) this.idleSince.set(st.queue, this.holds.get(st.queue)!.since);
  }

  /**
   * F-185-T37: every step of the latest batch is done or skipped and no job runs. An agent outside NERV that has not
   * ended holds the closing; a closing an agent wrote first stays (only an open sweep and a missing report are
   * written). Once closed, the next batch freezes (a Pause, Stop, night queue or queue above the count does not), and
   * NERV's own report names what the freeze did under Next batch. A freeze that finds nothing or fails is asked again
   * after a wait that doubles (FREEZE_RETRY_MS up to FREEZE_RETRY_MAX_MS), not every pass: each ask reads the live index.
   * Review of #2027: a change in the startable steps of the pass's graph, a rise in the queue count or a Resume ends the
   * wait, so the queue moves in the pass after a step becomes startable or a PR lands.
   */
  private async closeFinished(
    queue: number,
    b: QueueBatch,
    count: number,
    graph: () => Promise<readonly WorkGraphNode[] | null>,
  ): Promise<void> {
    const outside = this.store.agent(queue, b.batch);
    if (outside && !outside.ended) return;
    const now = this.deps.now?.() ?? new Date();
    const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
    try {
      const closing = this.store.closing(queue, b.batch);
      if (!closing || closing.sweep === 'open' || !closing.report) {
        const evidence = (await this.deps.sweepEvidence?.(b)) ?? new Map<string, StepEvidence>();
        const items = sweepProposal(b, evidence);
        const done = closeBatch(b, items, evidence, this.store.grants.jobs(queue, b.batch));
        if (!closing?.report) this.store.report(queue, done.report, now);
        if (!closing || closing.sweep === 'open') this.store.sweep(queue, 'skipped', done.note.slice(0, 500), now);
      }
    } catch (e) {
      console.error(
        `${queueName(queue)} could not close batch ${b.batch} by itself: ${message(e)}; the next pass tries again.`,
      );
      return;
    }
    if (!this.deps.next || this.store.control(queue) || queue > count || this.store.night(queue)) return;
    const nodes = await graph();
    const startable = nodes
      ? nodes
          .filter(agentCanStart)
          .map((n) => n.id)
          .sort()
          .join(' ')
      : null;
    const wait = this.freezeWait.get(queue);
    const changed = !!wait && ((startable !== null && startable !== wait.graph) || count > wait.count);
    if (wait?.batch === b.batch && now.getTime() < wait.until && !changed) return;
    const backOff = () => {
      const ms = wait?.batch === b.batch && !changed ? Math.min(wait.ms * 2, FREEZE_RETRY_MAX_MS) : FREEZE_RETRY_MS;
      this.freezeWait.set(queue, { batch: b.batch, until: now.getTime() + ms, ms, graph: startable, count });
      return ms;
    };
    let next: string;
    try {
      const r = await this.deps.next(queue);
      if (r.frozen && r.batch) {
        this.freezeWait.delete(queue);
        this.again = true;
        next = nextBatchText(
          r.note,
          r.batch.steps.map((s) => s.step),
        );
      } else {
        backOff();
        next = nextBatchText(r.note, []);
      }
    } catch (e) {
      const ms = backOff();
      console.error(
        `${queueName(queue)} closed batch ${b.batch} but could not start the next batch: ${message(e)}; tried again in ${ms / 60_000} min.`,
      );
      next = nextBatchText(`could not start the next batch: ${message(e)}`, []);
    }
    const report = this.store.closing(queue, b.batch)?.report;
    if (report && reportByNerv(report)) this.store.reportNext(queue, b.batch, withNextBatch(report, next));
  }

  /**
   * F-240-T02: after a train landed, one verify job per repository starts for the queue steps whose PRs it merged
   * (docs/decisions/verify-job.md). Each lander row is handled once, kept across restarts; a merged row whose PR belongs
   * to no queue step is marked with the rest and starts nothing. A job that fails to start leaves its rows unmarked,
   * so the next pass tries again.
   */
  private async verifyLanded(): Promise<void> {
    const { landings, startVerify } = this.deps;
    if (!landings || !startVerify) return;
    const seen = this.store.verifiedLandings();
    const byRepo = new Map<string, { id: number; pr: number }[]>();
    for (const l of landings())
      if (l.state === 'merged' && !seen.has(l.id)) byRepo.set(l.repo, [...(byRepo.get(l.repo) ?? []), l]);
    for (const [repo, rows] of byRepo) {
      const steps = this.store.doneStepsOfPrs(
        repo,
        rows.map((r) => r.pr),
      );
      try {
        if (steps.length) await startVerify({ repo, steps });
        this.store.markVerified(rows.map((r) => r.id));
      } catch (e) {
        console.error(
          `Verify job for ${repo} did not start: ${e instanceof Error ? e.message : String(e)}; tried again.`,
        );
      }
    }
  }

  /**
   * B-482: a batch's closing sweep runs when its jobs end, before trains land their PRs. Each done step of a closed batch
   * whose PR was not settled is swept again, at most every LATE_SWEEP_EVERY_MS: close once its PR merged with CI green
   * on main, owner when only the owner can check it and its PR merged, wait otherwise. A step closed in the graph is not
   * read; one missing from it waits. The owner hears each close and owner verdict once, by repository, in a digest at
   * most every LATE_DIGEST_EVERY_MS, held while NERV is quiet. The evidence is read asynchronously (review of #2169).
   */
  private async lateSweep(now: Date, graph: () => Promise<readonly WorkGraphNode[] | null>): Promise<void> {
    if (!this.deps.sweepEvidence) return;
    const due = this.store.lateSweepDue(now, LATE_SWEEP_EVERY_MS, LATE_SWEEP_STEPS);
    if (due.length) {
      const nodes = await graph();
      if (!nodes) return;
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const open = due.filter((d) => byId.has(d.step) && byId.get(d.step)!.state !== 'done');
      // A step closed in the graph has nothing left to sweep: settled with no word to the owner. Review of #2169: one
      // missing from the graph (a repository the index no longer covers) waits, never settled as close.
      const settled = due.filter((d) => byId.get(d.step)?.state === 'done');
      const missing = due.filter((d) => !byId.has(d.step));
      this.store.recordLate(
        [
          ...settled.map((d) => ({
            step: d.step,
            pr: d.pr,
            verdict: 'close' as const,
            reason: 'closed in the work graph',
          })),
          ...missing.map((d) => ({
            step: d.step,
            pr: d.pr,
            verdict: 'wait' as const,
            reason: 'not in the work graph',
          })),
        ],
        now,
      );
      this.store.markLateSaid(
        settled.map((d) => d.step),
        now,
      );
      if (open.length) {
        const batch: QueueBatch = {
          queue: 0,
          batch: 0,
          frozen: now.toISOString(),
          steps: open.map((d) => ({ step: d.step, state: 'done', pr: d.pr, note: null, updated: null })),
        };
        try {
          const evidence = await this.deps.sweepEvidence(batch);
          // Review of #2169: a step only the owner can check goes to the owner once its PR merged, not before.
          const merged = (step: string) => {
            const pr = evidence.get(step)?.pr;
            return !!pr && typeof pr !== 'string' && pr.state === 'MERGED';
          };
          const items = sweepProposal(batch, evidence);
          this.store.recordLate(
            items.map((i) => ({
              step: i.step,
              pr: i.pr,
              verdict: i.verdict === 'close' ? 'close' : ownerOnly(i) && merged(i.step) ? 'owner' : 'wait',
              reason: i.reason,
            })),
            now,
          );
        } catch (e) {
          console.error(`Late closing sweep failed: ${e instanceof Error ? e.message : String(e)}; tried again later.`);
        }
      }
    }
    if (!this.deps.notify || this.deps.quiet?.(now)) return;
    // Review of #2169: one digest at most every LATE_DIGEST_EVERY_MS; the verdicts in between wait for the next.
    if (this.lateDigest !== undefined && now.getTime() - this.lateDigest < LATE_DIGEST_EVERY_MS) return;
    const unsaid = this.store.lateSweeps().filter((l) => l.verdict !== 'wait' && l.said === null);
    if (!unsaid.length) return;
    this.lateDigest = now.getTime();
    const w = this.words;
    const pr = (l: { pr: number | null }) => (l.pr ? ` · #${l.pr}` : '');
    const close = unsaid.filter((l) => l.verdict === 'close');
    const repos = [...new Set(close.map((l) => l.step.slice(0, l.step.indexOf(':'))))].sort();
    const owner = unsaid.filter((l) => l.verdict === 'owner');
    this.deps.notify(
      [
        w.lateHead,
        ...(close.length
          ? [
              w.lateClose,
              ...repos.map(
                (r) =>
                  `- ${r}: ${close
                    .filter((l) => l.step.startsWith(`${r}:`))
                    .map((l) => `${l.step}${pr(l)}`)
                    .join(', ')}`,
              ),
            ]
          : []),
        ...(owner.length ? [w.lateOwner, ...owner.map((l) => `- ${l.step}${pr(l)} · ${l.reason}`)] : []),
      ].join('\n'),
      'info',
    );
    this.store.markLateSaid(
      unsaid.map((l) => l.step),
      now,
    );
  }

  /**
   * B-441-T04, review of #1907: a held queue's notice goes out once per hold spell, held while NERV is quiet and said
   * at the first pass after if the queue is still held; a hold that lasts past QUEUE_HOLD_STUCK_MS is stuck, so the
   * queue's health reports it idle with its cause. A queue no longer held ends its spell.
   */
  private trackHolds(out: QueueStatus[], now: Date): void {
    for (const st of out) {
      const on = this.heldOn.get(st.queue);
      if (!st.held || !on) {
        this.holds.delete(st.queue);
        continue;
      }
      const hold = this.holds.get(st.queue) ?? { since: now.toISOString(), said: false };
      this.holds.set(st.queue, hold);
      st.causes = on.causes;
      st.heldStuck = now.getTime() - Date.parse(hold.since) >= QUEUE_HOLD_STUCK_MS;
      if (!hold.said && this.deps.notify && !this.deps.quiet?.(now)) {
        hold.said = true;
        this.deps.notify(this.words.held(queueName(st.queue), on.on.join(', ')), 'info');
      }
    }
  }

  /** B-441-T01: a queue with nothing to run whose last freeze left steps out for a release waits for that release. */
  private nameReleaseWaits(out: QueueStatus[]): void {
    for (const st of out) {
      if (st.control || st.wait !== (st.batch === null ? this.words.noBatch : this.words.done(st.batch))) continue;
      const waits = this.store
        .keptStuck(st.queue)
        .flatMap((r) => (r.kind === 'release' ? [this.words.releaseWait(r.step, r.on)] : []));
      if (!waits.length) continue;
      st.wait = waits.join('; ');
      st.causes = ['release'];
    }
  }

  /**
   * B-440-T01: the free space when it is under the minimum, else null. The first pass of a low spell sweeps every
   * repository and says it once in the inbox; a pass with space back ends the spell. Review of #1932: the notice is
   * held while NERV is quiet, as the stuck card, and said at the first pass after if the disk is still low.
   */
  private checkDisk(now: Date): number | null {
    const free = this.deps.freeGB?.();
    if (free === undefined || free >= DISK_MIN_FREE_GB) {
      this.diskLow = false;
      this.diskSaid = false;
      return null;
    }
    if (!this.diskLow) {
      this.diskLow = true;
      this.diskStill = null;
      this.diskStillSaid = false;
      const spell = ++this.diskSpell;
      // B-441-T14: once the sweeps end, one line in the queue log with what they freed; the notice says if still low.
      // Review of #2024: a sweep still running from an earlier spell is waited for, and only this spell's line is said.
      void this.sweepAll()
        .then(() => {
          if (spell !== this.diskSpell) return;
          const after = this.deps.freeGB?.();
          if (after === undefined) return;
          const freed = Math.max(0, after - free);
          console.log(
            `Worktree sweep on low disk: freed ${freed.toFixed(1)} GB, ${after.toFixed(1)} GB free` +
              (after < DISK_MIN_FREE_GB ? `, still under ${DISK_MIN_FREE_GB} GB.` : '.'),
          );
          if (after < DISK_MIN_FREE_GB && this.diskLow) this.diskStill = after;
        })
        .catch((error: unknown) => {
          // Review of #2024: a failing free-space read after the sweep is logged; unhandled, it would end the service.
          console.error(`Worktree sweep on low disk: ${error instanceof Error ? error.message : String(error)}`);
        });
    }
    if (this.deps.notify && !this.deps.quiet?.(now)) {
      const still = this.diskStill !== null && !this.diskStillSaid;
      if (!this.diskSaid || still) {
        this.diskSaid = true;
        // F-249-T02: one message, one level: once the sweep is known not to be enough, only that is said, with the space free now.
        if (still) {
          this.diskStillSaid = true;
          this.deps.notify(this.words.diskStill(free.toFixed(1)), 'important');
        } else this.deps.notify(this.words.diskCard(free.toFixed(1)), 'info');
      }
    }
    return free;
  }

  /** B-440-T01: once a night, from NIGHT_SWEEP_HOUR in the owner's time zone; a service started later that day waits. */
  private nightlySweep(now: Date): void {
    const parts = new Intl.DateTimeFormat('en-CA', {
      ...(this.deps.timeZone?.() ? { timeZone: this.deps.timeZone() } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const part = (type: string) => parts.find((p) => p.type === type)!.value;
    const day = `${part('year')}-${part('month')}-${part('day')}`;
    const due = Number(part('hour')) >= NIGHT_SWEEP_HOUR;
    if (this.nightlyDay === undefined) this.nightlyDay = due ? day : '';
    else if (due && this.nightlyDay !== day) {
      this.nightlyDay = day;
      this.sweepAll();
    }
  }

  /**
   * F-260-T01: the checks waiting on GitHub while the queues hold for them, else null: held above the limit, let go at
   * RESUME_SHARE of it. Read once a pass, for all queues. An unknown count holds nothing: the rule only spares GitHub,
   * and a GitHub that is down already stops every start (the open PRs and claims cannot be read either).
   */
  private githubBusy(): Promise<Waiting | null> {
    return (this.busyRead ??= (async () => {
      const limit = this.deps.waitingChecksLimit ?? WAITING_CHECKS_LIMIT;
      if (!this.deps.waitingChecks || limit === 0) return null;
      let waiting: Waiting | null = null;
      let unread = '';
      try {
        waiting = await this.deps.waitingChecks(this.deps.repos());
        if (waiting.unread.length)
          unread = `The checks waiting on GitHub cannot be read for ${waiting.unread.join(', ')}: they are not counted.`;
      } catch (e) {
        unread = `The checks waiting on GitHub cannot be read (${e instanceof Error ? e.message : String(e)}): the queues do not wait for them.`;
      }
      if (unread && unread !== this.busyUnread) this.deps.log?.(unread);
      this.busyUnread = unread;
      this.busy = !!waiting && waiting.count > (this.busy ? Math.floor(limit * RESUME_SHARE) : limit);
      if (this.busy) return waiting;
      // An unread or partly read count does not end the hold: after a restart no last count fills the gap. BUSY_GAP_MS ends it then.
      if (waiting && !waiting.unread.length && this.store.busyHold()) this.store.setBusyHold(null);
      return null;
    })());
  }

  /**
   * F-260-T01: a hold that went on for BUSY_SAID_AFTER_MS is said once, for all queues, out of quiet hours. F-249-T02:
   * that is info; past QUEUE_HOLD_STUCK_MS it is said once as important, as NERV's own hold of a queue is. F-260-T03:
   * the important one is said in quiet hours too while a night queue should be working, as the stall notices are.
   */
  private sayBusy(waiting: Waiting, now: Date): void {
    const t = now.getTime();
    const kept = this.store.busyHold();
    const hold = kept && t - kept.seen <= BUSY_GAP_MS ? { ...kept, seen: t } : { since: t, seen: t, said: null };
    this.store.setBusyHold(hold);
    if (t - hold.since < BUSY_SAID_AFTER_MS || !this.deps.notify) return;
    const level = t - hold.since >= QUEUE_HOLD_STUCK_MS ? 'important' : 'info';
    if (hold.said === 'important' || hold.said === level) return;
    if (this.deps.quiet?.(now) && !(level === 'important' && this.store.nightCovers(now))) return;
    const when = (at: number) => nearWhen(at, t, this.deps.language(), { timeZone: this.deps.timeZone?.() });
    this.deps.notify(this.words.githubBusyLong(when(hold.since), waiting.count, when(waiting.oldest ?? t)), level);
    this.store.setBusyHold({ ...hold, said: level });
  }

  /**
   * B-441-T12: a queue over its repository's open-PR limit asks for the repository's lander (green, reviewed,
   * non-draft PRs) in the background, at most once per LAND_EVERY_MS per repository; the one line (what started, what
   * fails) goes to the queue log, and to the inbox unless NERV is quiet. A count that cannot be read lands nothing.
   */
  private landOverLimit(queue: number, wait: PrWait, now: Date): void {
    const land = this.deps.landGreen;
    if (!land || wait.open === null || wait.draftCap !== undefined) return;
    const last = this.landAsked.get(wait.repo);
    if (last !== undefined && now.getTime() - last < LAND_EVERY_MS) return;
    this.landAsked.set(wait.repo, now.getTime());
    const open = wait.open;
    void land(wait.repo)
      .then((result) => {
        const line = landGreenText(queue, wait.repo, open, wait.limit, result);
        this.deps.log?.(line);
        if (!this.deps.quiet?.(now)) this.deps.notify?.(line, 'debug');
      })
      .catch((error: unknown) =>
        console.error(
          `Lander start for ${wait.repo} failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  }

  /**
   * B-440-T01: sweeps every coding repository in the background (one sweep per repository at a time). Review of #2024:
   * a repository already being swept is not swept again, and the promise waits for that sweep too.
   */
  private sweepAll(): Promise<void> {
    const sweep = this.deps.sweep;
    if (!sweep) return Promise.resolve();
    const all: Promise<void>[] = [];
    for (const repo of this.deps.repos()) {
      const running = this.sweeping.get(repo);
      if (running) {
        all.push(running);
        continue;
      }
      const run = sweep(repo)
        .catch(() => console.error(`Worktree sweep of ${repo} failed.`))
        .finally(() => this.sweeping.delete(repo));
      this.sweeping.set(repo, run);
      all.push(run);
    }
    return Promise.all(all).then(() => undefined);
  }

  /** B-441-T01: each queue's health after the last pass: idle after 10 minutes on with a batch and no job. */
  health(now: Date = this.deps.now?.() ?? new Date()): QueueHealth[] {
    // B-545: a control changed since the last pass is said at once; what that pass knew of the wait is out of date.
    const statuses = this.statuses.map((s) => {
      const control = this.store.control(s.queue);
      return control === s.control ? s : { ...s, control, wait: null, held: null, causes: [], approval: null };
    });
    return queueHealth(statuses, this.idleSince, now, this.deps.language());
  }

  /** B-545: the queue waits for the owner's card. */
  private waitCard(st: QueueStatus, wait: string, approval: string | null): void {
    st.wait = wait;
    st.causes = ['card'];
    st.approval = approval;
  }

  private async queuePass(
    queue: number,
    b: QueueBatch,
    g: QueueGrant | null,
    ctx: {
      now: Date;
      settings: { runs?: readonly QueueRun[]; queues?: number };
      resaved: boolean;
      resumed: boolean;
      graph: () => Promise<readonly WorkGraphNode[] | null>;
      st: QueueStatus;
      health: Health;
    },
  ): Promise<void> {
    const { st } = ctx;
    const open = b.steps.some((s) => s.state === 'open');
    const propose = () =>
      !open
        ? void (st.wait = this.words.done(b.batch))
        : this.deps.coverBatch
          ? this.underGrant(queue, b, ctx)
          : this.propose(queue, b, ctx);
    if (!g) return propose();
    if (g.state === 'proposed') {
      const decided = this.cardDecided(queue, b.batch, g, ctx.now);
      if (decided === null) {
        return this.waitCard(st, this.words.card, g.approval);
      }
      st.wait = decided;
      if (!ctx.resaved) return;
      this.store.grants.refuse(queue, b.batch, decided, ctx.now);
      return propose();
    }
    if (g.state === 'refused') {
      // F-221-T01: a grant refused by a Stuck run stays Stuck until the owner saves the queue count, or (F-164-T93)
      // resumes the queue; a declined or expired card is asked again only by a save.
      const last = this.store.grants.jobs(queue, b.batch, g.round).at(-1);
      const stuck = last?.state === 'failed' && last.notified !== null;
      if (ctx.resaved || (ctx.resumed && stuck)) return propose();
      if (this.oldCoverTimeout(g)) return propose();
      if (stuck) ctx.health.stuck = this.failure(last);
      // F-221-T02: a switch card the owner declined (or let expire) while a limit held the queue: back to waiting for
      // the reset, then a card for the queue's own runner again, once. Review of #1993: only the round marked as the
      // switch offer re-asks, never one read from a runner difference; a declined or expired own-runner card waits for
      // a save.
      const held = this.store.grants.jobs(queue, b.batch).at(-1);
      if (g.switchTo && held?.state === 'failed' && held.notified === null) {
        const limit = this.failure(held);
        if ((limit.cause === 'quota' || limit.cause === 'rate-limit') && limit.resetAt) {
          if (Date.parse(limit.resetAt) <= ctx.now.getTime()) return propose();
          ctx.health.until = limit.resetAt;
          return void (st.wait = this.words.resets(limit.resetAt));
        }
      }
      return void (st.wait = g.reason);
    }
    if (g.state === 'interrupted') {
      if (this.uncertain(queue)) {
        st.causes = ['update-uncertain'];
        return void (st.wait = this.words.reconcile);
      }
      return propose();
    }
    if (g.state === 'ended') return void (st.wait = this.words.done(b.batch));
    return this.advance(queue, b, g, ctx);
  }

  /**
   * B-435-T04: a queue whose freeze found nothing to run gets one information card (an inbox notice, no approval)
   * saying why, once per stuck spell (the store keeps the same causes as one); held while NERV is quiet. Review of
   * #1884: when it is said, a queue paused, stopped, a night queue or above the count drops it unsaid, and its reasons
   * are read again, so a card held overnight says only what still holds, or nothing when the queue could move.
   */
  private async sayStuck(
    now: Date,
    settings: { runs?: readonly QueueRun[]; queues?: number },
    graph: () => Promise<readonly WorkGraphNode[] | null>,
  ): Promise<void> {
    if (!this.deps.notify || this.deps.quiet?.(now)) return;
    for (const { queue } of this.store.unsaidStuck()) {
      if (this.store.control(queue) || this.store.night(queue) || queue > (settings.queues ?? 0)) {
        this.store.dropStuck(queue);
        continue;
      }
      const nodes = await graph();
      if (!nodes) return;
      const named = runRows(settings, now.getTime())[0]!.agents.find((a) => a.queue === queue)?.run?.steps ?? [];
      const reasons = this.store.stuckNow(queue, nodes, now, named);
      if (!reasons) continue;
      this.deps.notify(this.stuckCard(queue, reasons), 'important');
      this.store.markStuckSaid(queue, now);
    }
  }

  /** B-435-T04: the stuck card's words: the queue, then each reason with what would unstick it, grouped by cause. */
  private stuckCard(queue: number, reasons: readonly StuckReason[]): string {
    const w = this.words;
    const list = (steps: string[]) =>
      steps.length > 1 ? `${steps.slice(0, -1).join(', ')} ${w.and} ${steps.at(-1)}` : steps[0]!;
    const groups = new Map<string, string[]>();
    const lines: (() => string)[] = [];
    const group = (key: string, step: string, line: (steps: string[]) => string) => {
      const g = groups.get(key);
      if (g) return void g.push(step);
      const steps = [step];
      groups.set(key, steps);
      lines.push(() => line(steps));
    };
    for (const r of reasons)
      if (r.kind === 'prerequisite')
        group(`on:${r.on}`, r.step, (s) => w.waitsOnPrerequisite(list(s), r.on, s.length > 1));
      else if (r.kind === 'queue')
        group(`queue:${r.queue}`, r.step, (s) => w.heldByQueue(list(s), queueName(r.queue), s.length > 1));
      else if (r.kind === 'pr') lines.push(() => w.inPr(r.step, r.pr));
      else if (r.kind === 'night') lines.push(() => w.night(r.step));
      else if (r.kind === 'release') lines.push(() => w.release(r.step, r.on));
      else if (r.kind === 'skipped')
        lines.push(() => (r.once ? w.skippedOnce(r.step, r.note) : w.skippedTwice(r.step, r.note)));
      else if (r.kind === 'undoable') lines.push(() => w.undoable(r.step, r.need));
      else lines.push(() => w.noneReady);
    return [w.stuckHead(queueName(queue)), ...lines.map((l) => `- ${l()}`)].join('\n');
  }

  /**
   * A proposed grant's card: null while it waits for the owner; else why it ended (declined, expired, or approved but
   * refused by its re-check), and a denied or expired card's grant is refused at once.
   */
  private cardDecided(queue: number, batch: number, g: QueueGrant, now: Date): string | null {
    if (!g.approval) {
      // A pass makes its card right after the claim; a claim left without one (a crash in between) is refused.
      const reason = this.words.noCard('the card was not made');
      this.store.grants.refuse(queue, batch, reason, now);
      return reason;
    }
    const a = this.deps.approval(g.approval);
    if (a && a.decision === null && a.expires > now.toISOString()) return null;
    if (a?.decision === 'approve') return this.words.notApproved;
    const reason = a?.decision === 'reject' ? this.words.declined : this.words.expired;
    this.store.grants.refuse(queue, batch, reason, now);
    return reason;
  }

  /** F-185-T34: the runner, model and end a queue grant for this queue is bound to: the queue's + Queue run, else config. */
  private queueChoice(
    queue: number,
    settings: { runs?: readonly QueueRun[]; queues?: number },
    now: Date,
  ): { runner: Runner; model: string; until: string | null; steps: number | null } {
    const run = runRows(settings, now.getTime())[0]!.agents.find((a) => a.queue === queue)?.run ?? null;
    const base = run ? { runner: run.runner, model: run.model } : this.deps.queueRunner();
    const model = base.runner === 'opencode-local' ? (this.deps.localModel() ?? 'default') : base.model;
    const until = run?.until && 'at' in run.until ? new Date(run.until.at).toISOString() : null;
    // Review of #1888: a run of N steps binds its grant to N steps.
    const steps = run?.until && 'steps' in run.until ? run.until.steps : null;
    return { runner: base.runner, model, until, steps };
  }

  /** F-185-T34: an approved queue grant ends once its end passes or the queue's runner or model changes. */
  private holdStanding(queue: number, settings: { runs?: readonly QueueRun[]; queues?: number }, now: Date): void {
    const s = this.store.grants.standing(queue);
    if (s?.state !== 'approved') return;
    if (s.until !== null && s.until <= now.toISOString())
      return this.store.grants.endStanding(queue, this.words.grantEnd, now);
    // Its steps started and the last one ended: it ends (that job's push was covered when it ended).
    if (s.steps !== null && this.stepsDone(s) && !this.store.grants.running(queue))
      return this.store.grants.endStanding(queue, this.words.stepsDone, now);
    const c = this.queueChoice(queue, settings, now);
    if (c.runner !== s.runner || c.model !== s.model)
      this.store.grants.endStanding(queue, this.words.grantChanged, now);
  }

  /**
   * F-185-T34: a batch that needs its start, on a queue with a coverBatch RPC: the queue card first; once approved, the
   * batch starts under it with no card, or asks with its own card when a step runs on another runner or model.
   */
  private async underGrant(
    queue: number,
    b: QueueBatch,
    ctx: {
      now: Date;
      settings: { runs?: readonly QueueRun[]; queues?: number };
      resaved: boolean;
      resumed: boolean;
      graph: () => Promise<readonly WorkGraphNode[] | null>;
      st: QueueStatus;
      health: Health;
    },
  ): Promise<void> {
    const { st } = ctx;
    // B-447-T06 (owner B-447-T04 "2 B"): an opencode-local queue runs unsandboxed and is never under a queue card.
    if (this.queueChoice(queue, ctx.settings, ctx.now).runner === 'opencode-local')
      return this.propose(queue, b, ctx, true);
    const s = this.store.grants.standing(queue);
    if (s?.state === 'proposed') {
      const decided = this.allowDecided(s, ctx.now);
      if (decided === null) return this.waitCard(st, this.words.queueCard, s.approval);
      st.wait = decided;
      return ctx.resaved ? this.proposeAllow(queue, ctx) : undefined;
    }
    // A declined or expired queue card is asked again only by a save; an ended grant (Pause, Stop, its end) at once.
    if (s?.state === 'refused' && !ctx.resaved) return void (st.wait = s.reason);
    // Review of #1888: a run of N steps whose grant started them all is over; only a save asks again.
    if (s?.state === 'ended' && s.steps !== null && this.stepsDone(s) && !ctx.resaved) {
      // B-441-T07: the queue health names the used-up step limit, not 'other'.
      st.causes = ['approval-limit'];
      return void (st.wait = this.words.runEnded);
    }
    if (!this.store.grants.standingLive(s, ctx.now)) return this.proposeAllow(queue, ctx);
    const nodes = await ctx.graph();
    if (!nodes) {
      st.causes = ['index'];
      return void (st.wait = this.words.index);
    }
    const card = this.card(queue, b, nodes, ctx.settings, ctx.now);
    if (!onGrantRunner(s, card.steps)) return this.propose(queue, b, ctx);
    if (Buffer.byteLength(JSON.stringify(card)) > CARD_MAX_BYTES) return void (st.wait = this.words.tooLarge);
    if (!this.store.grants.propose(queue, b.batch, b.frozen, card.steps, ctx.now))
      return void (st.wait = this.words.card);
    try {
      await this.deps.coverBatch!({ grant: s.id, request: cardRequest(card, this.deps.language()), card });
    } catch (e) {
      // B-490-T01: the next pass covers the batch again; the nervous side refuses a second cover of a batch it already
      // started.
      if (isBusy(e)) {
        this.store.grants.retry(queue, b.batch, e.message, ctx.now);
        st.grant = this.store.grants.get(queue, b.batch)?.state ?? null;
        return void (st.wait = this.words.coverLate(e.message));
      }
      const reason = this.words.noCard(e instanceof Error ? e.message : String(e));
      this.store.grants.refuse(queue, b.batch, reason, ctx.now);
      st.grant = 'refused';
      return void (st.wait = reason);
    }
    const g = this.store.grants.get(queue, b.batch);
    st.grant = g?.state ?? null;
    if (g?.state === 'approved') return this.advance(queue, b, g, ctx);
  }

  /**
   * B-490-T02: a batch grant refused, before this supervisor started, by a coverBatch that timed out or that a full
   * process queue never sent: the code before B-490-T01 refused it until a save. It is covered again; once re-proposed
   * it no longer carries that refusal, and this code never writes one, so it is tried again once.
   */
  private oldCoverTimeout(g: QueueGrant): boolean {
    return (
      Boolean(this.deps.coverBatch) &&
      g.decided !== null &&
      g.decided < this.started &&
      /^(no card|nessuna carta): (nervous queue\.coverBatch timed out after \d+ ms; outcome may be unknown\.|Process queue is full\.)$/.test(
        g.reason ?? '',
      )
    );
  }

  /** Review of #1888: every step the grant may start has started. */
  private stepsDone(s: StandingGrant): boolean {
    return s.steps !== null && this.store.grants.stepsUsed(s.id).length >= s.steps;
  }

  /** F-185-T34: a proposed queue grant's card: null while it waits; else why it ended, and the grant is refused. */
  private allowDecided(s: StandingGrant, now: Date): string | null {
    const a = s.approval ? this.deps.approval(s.approval) : null;
    // B-444-T08: an approved card on a still-proposed grant is the executor's to finish: the Ledger records the owner's
    // approval before the queue.allow executor runs, and that executor refuses the grant itself when its re-check fails.
    // Only a card past its expiry with the grant still proposed (the executor never ran) is refused here.
    if (a && (a.decision === null || a.decision === 'approve') && a.expires > now.toISOString()) return null;
    const reason = !s.approval
      ? this.words.noCard('the card was not made')
      : a?.decision === 'approve'
        ? this.words.notApproved
        : a?.decision === 'reject'
          ? this.words.declined
          : this.words.expired;
    this.store.grants.refuseStanding(s.id, reason, now);
    return reason;
  }

  /**
   * F-185-T35 (owner 2026-12-17, "a global allow card will let the nite work continue without stops"): in quiet hours,
   * every queue that works (a running job or an open step) with no queue grant of any kind yet gets one grant ending
   * with quiet hours, all proposed with one queue.allow_night card; each batch under it then starts as under any queue
   * grant. A queue with a grant, a card waiting, a declined card, a Pause or Stop, or a run of N steps is left to its own.
   */
  private async proposeNight(
    now: Date,
    settings: { runs?: readonly QueueRun[]; queues?: number },
    count: number,
  ): Promise<void> {
    const end = this.deps.coverBatch && this.deps.quietEnd?.(now);
    const start = this.deps.quietStart?.(now);
    if (!end || !start) return;
    // B-463-T01: one night card per night. A night card made since tonight's quiet hours began belongs to tonight,
    // answered or not (read from the ledger, so a restart keeps it): a pass that finds it makes none.
    const made = this.deps.db
      .prepare("SELECT 1 FROM actions WHERE tool = 'queue.allow_night' AND created >= ? LIMIT 1")
      .get(start.toISOString());
    if (made) return;
    const claimed: { id: string; queue: number; runner: Runner; model: string; until: string }[] = [];
    // Review of #1991, owner B-447 "2 B": an opencode-local queue (unsandboxed) gets no night grant; the card names it.
    const own: number[] = [];
    for (let queue = 1; queue <= count; queue++) {
      const b = this.store.current(queue);
      if (!b || this.store.control(queue)) continue;
      if (!this.store.grants.running(queue) && !b.steps.some((s) => s.state === 'open')) continue;
      const have = this.store.grants.standing(queue);
      if (have && have.state !== 'ended') continue;
      if (have && have.steps !== null) continue;
      const c = this.queueChoice(queue, settings, now);
      if (c.steps !== null) continue;
      if (c.runner === 'opencode-local') {
        own.push(queue);
        continue;
      }
      const until = c.until !== null && c.until < end.toISOString() ? c.until : end.toISOString();
      if (until <= now.toISOString()) continue;
      const s = this.store.grants.proposeStanding(queue, { ...c, until, steps: null }, now);
      if (s) claimed.push({ id: s.id, queue, runner: c.runner, model: c.model, until });
    }
    if (!claimed.length) return;
    // B-444-T07: each queue's entry carries its grant's id, so an approval can only match this card's own grants.
    const queues = claimed.map(({ id, queue, runner, model, until }) => ({ queue, runner, model, until, grant: id }));
    const timeZone = this.deps.timeZone?.();
    try {
      const res = await this.deps.act({
        request: nightRequest({ queues }, this.deps.language(), { now, own, ...(timeZone ? { timeZone } : {}) }),
        tool: 'queue.allow_night',
        args: { queues },
      });
      if (!res.approvalId) throw new Error(res.reason);
      for (const c of claimed) this.store.grants.setStandingApproval(c.id, res.approvalId);
    } catch (e) {
      // B-581: as proposeAllow; each queue may ask again.
      if (isBusy(e)) return claimed.forEach((c) => this.store.grants.endStanding(c.queue, e.message, now));
      const reason = this.words.noCard(e instanceof Error ? e.message : String(e));
      for (const c of claimed) this.store.grants.refuseStanding(c.id, reason, now);
    }
  }

  /**
   * B-444-T07: a pending queue.allow or queue.allow_night card whose grant is no longer proposed (Pause, Stop, its end, a
   * new card replacing it) is declined at once, so the owner is not left a card that can approve nothing. A card names its
   * grants (`grant`), so one still waiting for its card id is not mistaken for an orphan; a card from before the grant id
   * is left to expire.
   */
  private async cancelOrphans(now: Date): Promise<void> {
    if (!this.deps.cancelCard) return;
    let rows: { id: string; tool: string; args: string }[];
    try {
      rows = this.deps.db
        .prepare(
          "SELECT a.id AS id, x.tool AS tool, x.args AS args FROM approvals a JOIN actions x ON x.id = a.action_id WHERE a.decision IS NULL AND a.expires > ? AND x.tool IN ('queue.allow', 'queue.allow_night')",
        )
        .all(now.toISOString()) as typeof rows;
    } catch {
      return;
    }
    for (const r of rows) {
      let grants: string[];
      try {
        const args = JSON.parse(r.args) as { grant?: unknown; queues?: { grant?: unknown }[] };
        grants = (r.tool === 'queue.allow' ? [args.grant] : (args.queues ?? []).map((q) => q.grant)).filter(
          (g): g is string => typeof g === 'string',
        );
      } catch {
        continue;
      }
      if (!grants.length) continue;
      if (grants.some((id) => this.store.grants.standingById(id)?.state === 'proposed')) continue;
      try {
        await this.deps.cancelCard(r.id);
      } catch (e) {
        console.error(
          `A queue card without a grant could not be cancelled; the next pass retries: ${e instanceof Error ? e.message : e}`,
        );
      }
    }
  }

  /** F-185-T34: claims the queue's grant, then makes its queue.allow card; a card that cannot be made refuses it. */
  private async proposeAllow(
    queue: number,
    ctx: { now: Date; settings: { runs?: readonly QueueRun[]; queues?: number }; st: QueueStatus },
  ): Promise<void> {
    const { st } = ctx;
    const chosen = this.queueChoice(queue, ctx.settings, ctx.now);
    if (chosen.until !== null && chosen.until <= ctx.now.toISOString()) return void (st.wait = this.words.runEnded);
    // B-447-T05 (owner B-447-T04 "1 B"): a run with neither an end time nor a step limit ends 12 hours after the
    // card is made; the card shows it and the owner can raise it in the queue's run. A step limit gets no default end.
    const defaultEnd = chosen.until === null && chosen.steps === null;
    const choice = defaultEnd
      ? { ...chosen, until: new Date(ctx.now.getTime() + STANDING_DEFAULT_MS).toISOString() }
      : chosen;
    const s = this.store.grants.proposeStanding(queue, choice, ctx.now);
    if (!s) return this.waitCard(st, this.words.queueCard, null);
    const args: AllowCard = {
      queue,
      runner: choice.runner,
      model: choice.model,
      ...(choice.until ? { until: choice.until } : {}),
      ...(choice.steps !== null ? { steps: choice.steps } : {}),
      // B-444-T07: bound to the grant claimed above before the card is shown.
      grant: s.id,
    };
    const timeZone = this.deps.timeZone?.();
    try {
      const res = await this.deps.act({
        request: allowRequest(args, this.deps.language(), {
          now: ctx.now,
          repos: this.deps.repos(),
          ...(timeZone ? { timeZone } : {}),
          defaultEnd,
        }),
        tool: 'queue.allow',
        args: { ...args },
      });
      if (!res.approvalId) throw new Error(res.reason);
      this.store.grants.setStandingApproval(s.id, res.approvalId);
      this.waitCard(st, this.words.queueCard, res.approvalId);
    } catch (e) {
      // B-581: this grant ends and the next pass asks with a new one; a card made after all names the ended grant, so
      // cancelOrphans declines it.
      if (isBusy(e)) {
        this.store.grants.endStanding(queue, e.message, ctx.now);
        return void (st.wait = this.words.coverLate(e.message));
      }
      const reason = this.words.noCard(e instanceof Error ? e.message : String(e));
      this.store.grants.refuseStanding(s.id, reason, ctx.now);
      st.wait = reason;
    }
  }

  /** A receipt of one of the queue's jobs is uncertain: the owner reconciles it before a new card. */
  private uncertain(queue: number): boolean {
    return Boolean(
      this.deps.db
        .prepare(
          "SELECT 1 FROM queue_jobs j JOIN eva_jobs e ON e.id = 'coding-' || j.job_id WHERE j.queue = ? AND e.state = 'uncertain' LIMIT 1",
        )
        .get(queue),
    );
  }

  /** The card for the batch's open steps: each with the runner it starts with and the owner's note. */
  private card(
    queue: number,
    b: QueueBatch,
    nodes: readonly WorkGraphNode[],
    settings: { runs?: readonly QueueRun[]; queues?: number },
    now: Date,
    /** F-221-T02: every step on this runner instead (the switch the owner is offered while its own is limited). */
    switchTo?: Runner,
  ): StartBatchCard {
    const run = runRows(settings, now.getTime())[0]!.agents.find((a) => a.queue === queue)?.run ?? null;
    const fallback = switchTo ? { runner: switchTo, model: 'default' } : this.deps.queueRunner();
    const byId = new Map(nodes.map((n) => [n.id, n]));
    return {
      queue,
      batch: b.batch,
      frozen: b.frozen,
      template: QUEUE_PROMPT,
      brief: jobBrief(b),
      steps: b.steps
        .filter((s) => s.state === 'open')
        .map((s) => {
          const choice = switchTo ? fallback : stepRunner(byId.get(s.step)?.runner ?? null, run, fallback);
          const model = choice.runner === 'opencode-local' ? (this.deps.localModel() ?? 'default') : choice.model;
          const note = this.deps.note(s.step);
          return {
            step: s.step,
            repo: s.step.slice(0, s.step.indexOf(':')),
            runner: choice.runner,
            model,
            ...(note ? { note } : {}),
          };
        }),
    };
  }

  /** Claims the batch's grant first, then makes its card; a card that cannot be made refuses the grant with why. */
  private async propose(
    queue: number,
    b: QueueBatch,
    ctx: {
      now: Date;
      settings: { runs?: readonly QueueRun[]; queues?: number };
      graph: () => Promise<readonly WorkGraphNode[] | null>;
      st: QueueStatus;
      /** F-221-T02: the other runner offered while the queue's own is held by a limit, and why, said on the card. */
      switchTo?: { runner: Runner; why: string };
    },
    /** B-447-T06: the queue is on opencode-local: the card says it asks with its own card. */
    own = false,
  ): Promise<void> {
    const { st } = ctx;
    const nodes = await ctx.graph();
    if (!nodes) {
      st.causes = ['index'];
      return void (st.wait = this.words.index);
    }
    const card = this.card(queue, b, nodes, ctx.settings, ctx.now, ctx.switchTo?.runner);
    // The ledger refuses card arguments over 8 KB: say so before claiming, rather than refuse the same card each save.
    if (Buffer.byteLength(JSON.stringify(card)) > CARD_MAX_BYTES) return void (st.wait = this.words.tooLarge);
    const grant = this.store.grants.propose(queue, b.batch, b.frozen, card.steps, ctx.now, ctx.switchTo?.runner);
    if (!grant) return void (st.wait = this.words.card);
    st.grant = 'proposed';
    // B-581: the card of an earlier try whose answer came late is this batch's card.
    const made = this.lateCard(card, ctx.now);
    if (made) {
      this.store.grants.setApproval(queue, b.batch, grant.round, made);
      return void (st.wait = this.words.card);
    }
    try {
      const res = await this.deps.act({
        request: `${ctx.switchTo ? `${ctx.switchTo.why} ` : ''}${own ? `${ownCardNote(this.deps.language())} ` : ''}${cardRequest(card, this.deps.language())}`,
        tool: 'queue.start_batch',
        args: { ...card },
      });
      if (!res.approvalId) throw new Error(res.reason);
      this.store.grants.setApproval(queue, b.batch, grant.round, res.approvalId);
      st.wait = this.words.card;
    } catch (e) {
      // A switch offer (F-221-T02) is refused as before: a new round would ask for the limited runner again.
      if (isBusy(e) && !ctx.switchTo) {
        this.store.grants.retry(queue, b.batch, e.message, ctx.now);
        st.grant = 'interrupted';
        return void (st.wait = this.words.coverLate(e.message));
      }
      const reason = this.words.noCard(e instanceof Error ? e.message : String(e));
      this.store.grants.refuse(queue, b.batch, reason, ctx.now);
      st.grant = 'refused';
      st.wait = reason;
    }
  }

  /** B-581: a waiting queue.start_batch card with exactly this card's arguments; null when none. */
  private lateCard(card: StartBatchCard, now: Date): string | null {
    if (!this.keepsApprovals()) return null;
    const rows = this.deps.db
      .prepare(
        "SELECT a.id, x.args FROM approvals a JOIN actions x ON x.id = a.action_id WHERE x.tool = 'queue.start_batch' AND a.decision IS NULL AND a.expires > ?",
      )
      .all(now.toISOString()) as { id: string; args: string }[];
    return rows.find((r) => isDeepStrictEqual(JSON.parse(r.args), JSON.parse(JSON.stringify(card))))?.id ?? null;
  }

  /** An approved batch: the next step that can start now, with the card's runner, or why none can. */
  private async advance(
    queue: number,
    b: QueueBatch,
    g: QueueGrant,
    ctx: {
      now: Date;
      settings: { runs?: readonly QueueRun[]; queues?: number };
      graph: () => Promise<readonly WorkGraphNode[] | null>;
      st: QueueStatus;
      health: Health;
    },
  ): Promise<void> {
    const { st } = ctx;
    if (st.job) return;
    const open = b.steps.filter((s) => s.state === 'open');
    if (!open.length) {
      this.store.grants.end(queue, b.batch, this.words.done(b.batch));
      st.grant = 'ended';
      return void (st.wait = this.words.done(b.batch));
    }
    const every = this.store.grants.jobs(queue, b.batch);
    const jobs = every.filter((j) => j.round === g.round);
    const tried = new Set(jobs.map((j) => j.step));
    // F-221-T01 (F-164-T92): an open step whose last job failed is retried, waits for a limit's reset, or stops the
    // queue as Stuck with one inbox message.
    const retry = new Set<string>();
    let left = false;
    for (const s of open) {
      const mine = jobs.filter((j) => j.step === s.step);
      const last = mine.at(-1);
      // B-582: a job of any round reached its use limit since the step was last opened: the step is left out and the
      // batch goes on without it.
      const spent = every.find((j) => j.step === s.step && j.cause === 'use-limit' && j.ended! >= (s.updated ?? ''));
      if (spent) {
        const why = this.failure(spent)[this.deps.language()].reason;
        this.store.progress(
          queue,
          s.step,
          { state: 'skipped', note: `${why} (coding/${spent.jobId})` },
          ctx.now,
          (await ctx.graph()) ?? undefined,
        );
        left = true;
        continue;
      }
      // F-164-T93: a job the queue's Stop stopped: its step went back to Ready and starts again in a fresh session.
      if (last?.state === 'failed' && last.stopped && last.cause === 'cancelled') {
        retry.add(s.step);
        tried.delete(s.step);
        continue;
      }
      // A stop by the owner is never retried; neither is a job whose own session resumes after its limit (F-090-T04):
      // the queue waits for that reset, then leaves the step to the resumed session.
      // B-437-T01: a job that ended with its step still open reported nothing: one message, marked on the job row.
      if (last?.state === 'ended' && last.notified === null) {
        // B-441-T11 (B-437): the ended job's own branch has an open or merged PR: the step is marked done from that PR,
        // with one line saying so. Only the job's branch counts: a reopened step's older merged PR never does.
        const nodes = await ctx.graph();
        const node = nodes?.find((n) => n.id === s.step);
        let own: readonly number[] = [];
        try {
          if (node) own = (await this.deps.branchPrs?.(node.repo, `coding/${last.jobId}`)) ?? [];
        } catch {
          // B-441-T17: gh did not answer: the job stays unmarked and the next pass checks again.
          continue;
        }
        if (!this.store.grants.markNotified(last.jobId, ctx.now)) continue;
        const pr = node?.prs
          ?.filter((p) => (p.state === 'open' || p.state === 'merged') && own.includes(p.number))
          .sort((a, b) => Number(b.state === 'merged') - Number(a.state === 'merged'))[0];
        if (pr) {
          // The line is the step's note, which the batch text shows, and the message.
          const line = this.words.fromPr(queueName(queue), s.step, pr.number);
          this.store.progress(queue, s.step, { state: 'done', pr: pr.number, note: line }, ctx.now, nodes ?? undefined);
          this.deps.notify?.(line, 'debug');
        } else this.deps.notify?.(this.words.unreported(queueName(queue), s.step), 'info');
      }
      // A row from before the cause column says a stop only in its reason (`cancelled: …`).
      if (last?.state !== 'failed' || (last.cause ?? last.reason?.split(':')[0]) === 'cancelled') continue;
      if (last.cause === 'session-resume') {
        if (!last.resetAt || Date.parse(last.resetAt) <= ctx.now.getTime()) continue;
        ctx.health.until = last.resetAt;
        return void (st.wait = this.words.selfResume(last.resetAt));
      }
      const reading = this.agyReadingDue(last, ctx.now);
      if (reading) {
        ctx.health.until = reading.until;
        return void (st.wait = reading.unknown ? this.words.usageUnknown : this.words.usageReading);
      }
      const failure = this.failure(last);
      const runs = mine.filter((j) => !j.stopped).length;
      const action = afterRunFailure(failure, runs, last.reason ?? '', Date.parse(last.ended ?? last.started));
      // 'skip' here: the step was opened again after its job's use limit, so it starts again.
      if (
        action.do === 'retry' ||
        action.do === 'skip' ||
        (action.do === 'wait' && Date.parse(action.until) <= ctx.now.getTime())
      ) {
        retry.add(s.step);
        tried.delete(s.step);
        continue;
      }
      if (action.do === 'wait') {
        ctx.health.until = action.until;
        // F-221-T02 (owner 2026-12-16, "Any runner"): another runner with room is offered on a card, never switched to
        // on its own; the batch's grant is set aside for that card, and a decline goes back to waiting for the reset.
        const other = runnersWithRoom(
          last.runner,
          this.deps.allowances?.() ?? [],
          ctx.now.getTime(),
          this.deps.localModel() !== undefined,
        )[0];
        if (!other) return void (st.wait = this.words.resets(action.until));
        this.store.grants.stuck(queue, b.batch, this.words.resets(action.until), ctx.now);
        st.grant = 'refused';
        const why = this.words.switchOffer(queueName(queue), last.runner, other, action.until);
        return this.propose(queue, b, { ...ctx, switchTo: { runner: other, why } });
      }
      const why = failure[this.deps.language()];
      ctx.health.stuck = failure;
      st.wait = `${why.reason} ${why.fix}`;
      // One message, marked on the job row so a restart does not send it again; the grant is refused, so saving the
      // queue count asks for a new start card.
      if (this.store.grants.markNotified(last.jobId, ctx.now)) {
        const w = this.words;
        this.deps.notify?.(
          w.stuck(queueName(queue), s.step, st.wait) + (action.logTail ? `\n${w.log}\n${action.logTail}` : ''),
          'important',
        );
      }
      this.store.grants.stuck(queue, b.batch, st.wait, ctx.now);
      st.grant = 'refused';
      return;
    }
    if (left) return this.advance(queue, this.store.current(queue)!, g, ctx);
    const nodes = await ctx.graph();
    if (!nodes) {
      st.causes = ['index'];
      return void (st.wait = this.words.index);
    }
    // B-445-T01: each open batch step's mark as the graph is now (each pass that reads it), for its skip to be marked from.
    this.store.seeOpen(nodes);
    const repos = this.deps.repos();
    const waits: string[] = [];
    const candidates: string[] = [];
    for (const s of open) {
      const entry = g.steps.find((e) => e.step === s.step);
      if (!entry || tried.has(s.step)) continue;
      if (!runnerAgent(entry.runner)) waits.push(this.words.noAdapter(s.step, entry.runner));
      else if (!repos.includes(entry.repo)) waits.push(this.words.notRepo(s.step, entry.repo));
      else candidates.push(s.step);
    }
    let running = this.locks();
    const batches = new Map(this.store.batches());
    batches.set(queue, candidates);
    // gh runs only for free repositories: nextInQueue skips a held one before it reads its count.
    const openPrs = this.deps.openPrs
      ? new Map(
          [...new Set(candidates.map((c) => c.slice(0, c.indexOf(':'))))]
            .filter((r) => !running.has(r))
            .map((r) => [r, this.deps.openPrs!(r)]),
        )
      : undefined;
    let cards = this.jobCards(ctx.now);
    const pick = (from: readonly WorkGraphNode[]) =>
      nextInQueue(queue, from, {
        batches,
        running,
        // F-252-T01: a verify-and-close step awaiting verification starts (a verify queue's, or a B-445-T02 brief).
        verify: new Set(open.filter((s) => s.brief?.startsWith('verify and close')).map((s) => s.step)),
        ...(openPrs ? { openPrs } : {}),
        ...(this.deps.prLimit !== undefined ? { prLimit: this.deps.prLimit } : {}),
        now: ctx.now,
        cards,
      });
    let next = pick(nodes);
    // F-260-T01: a step could start, and too many checks wait on GitHub: only a verify step that ends in a records-only
    // PR goes on. A retry waits as well: its session pushes.
    const busyGithub = next.step ? await this.githubBusy() : null;
    const { waiting } = next;
    if (busyGithub) {
      const recordsOnly = open.filter((s) => s.brief?.startsWith(VERIFY_BRIEF) && !retry.has(s.step));
      batches.set(
        queue,
        candidates.filter((c) => recordsOnly.some((s) => s.step === c)),
      );
      next = pick(nodes);
    }
    // B-516-T01: the graph may miss the picked step's open PR or claim: GitHub is asked before it starts, and a step held
    // there gives way to the next. Unread is unknown ownership: nothing starts. B-516-T06: a step that a cut file list
    // leaves uncertain gives way too; its reason shows when nothing else can start.
    let uncertain: string | null = null;
    if (this.deps.taken) {
      const taken = new Map<string, TakenSteps>();
      const asked = new Set<string>();
      let live = nodes;
      while (next.step && !asked.has(next.step)) {
        const step = next.step;
        const repo = step.slice(0, step.indexOf(':'));
        try {
          if (!taken.has(repo)) taken.set(repo, await this.deps.taken(repo));
        } catch (e) {
          st.waiting = next.waiting;
          st.causes = ['other'];
          return void (st.wait =
            e instanceof TakenUnread && e.cut ? this.words.takenCut(repo, e.cut) : this.words.takenUnread(repo, e));
        }
        const unread = unreadPr(step, taken.get(repo)!);
        if (unread) {
          uncertain ??= this.words.takenFilesCut(step, unread);
          batches.set(
            queue,
            batches.get(queue)!.filter((c) => c !== step),
          );
        }
        asked.add(step);
        live = live.map((n) => (n.id === step ? withTaken(n, taken.get(repo)!) : n));
        // A job may have ended meanwhile: its lock is gone and its Open PR card holds the step (locks first, then cards).
        running = this.locks();
        cards = this.jobCards(ctx.now);
        next = pick(live);
      }
    }
    if (busyGithub && !next.step) {
      st.waiting = waiting;
      st.causes = ['github-busy'];
      this.sayBusy(busyGithub, ctx.now);
      return void (st.wait = this.words.githubBusy(busyGithub.count));
    }
    st.waiting = next.waiting;
    if (uncertain && !next.step) waits.push(uncertain);
    if (next.step) {
      const entry = g.steps.find((e) => e.step === next.step)!;
      // F-164-T93: a Pause or Stop stored while this pass read the graph: nothing starts (queue.startStep checks too).
      if (this.store.control(queue)) return;
      let reply: StartStepReply;
      try {
        reply = await this.deps.startStep({
          queue,
          batch: b.batch,
          step: next.step,
          approval: g.approval!,
          ...(retry.has(next.step) ? { retry: true } : {}),
        });
      } catch (e) {
        reply = { state: 'failed', reason: e instanceof Error ? e.message : String(e) };
      }
      if (reply.state === 'running') {
        st.job = { step: next.step, jobId: reply.jobId, runner: entry.runner };
        st.wait = null;
      } else if (reply.state === 'held') {
        // B-516-T05: another queue took the repository in the same moment.
        st.wait = this.words.busy(entry.repo);
        st.causes = ['repo-held'];
      } else st.wait = this.words.failed(reply.reason);
      return;
    }
    // B-449-T01: the open steps that wait on a prerequisite awaiting verification, in no batch.
    const unverified = new Map(next.waiting.filter((q) => q.queue === 'verification').map((q) => [q.step, q.on]));
    const allUnverified = open.every((s) => unverified.has(s.step));
    // B-441-T04: every open step waits on other work: NERV holds the queue, read again each pass until it clears; not
    // when every one awaits verification (B-449-T01 below ends the batch instead, for the next to freeze).
    const held =
      waits.length || allUnverified || open.some((s) => tried.has(s.step))
        ? null
        : nervHold(candidates, nodes, new Set([...batches.values()].flat()));
    if (held) {
      st.held = st.wait = heldText(held.on, this.deps.language());
      this.heldOn.set(queue, held);
      return;
    }
    const w = this.words;
    const causes = new Set<QueueCause>(waits.length ? ['other'] : []);
    for (const q of next.waiting) {
      const label =
        q.queue === 'parked' ? w.parked : q.queue === 'verification' ? w.verification : w.queue(queueName(q.queue));
      waits.push(w.waitsOn(q.step, q.on, label));
      causes.add(q.queue === 'verification' ? 'verification' : 'prerequisite');
    }
    // B-449-T01: every open step waits on a prerequisite awaiting verification: nothing in the batch can run until it is
    // verified, so its steps are skipped with that reason and the batch ends, for the next one to freeze.
    if (allUnverified) {
      for (const s of open)
        this.store.progress(
          queue,
          s.step,
          { state: 'skipped', note: w.verificationSkip(unverified.get(s.step)!) },
          ctx.now,
          nodes,
        );
      this.store.grants.end(queue, b.batch, w.done(b.batch));
      st.grant = 'ended';
    }
    if (next.prWait) {
      waits.push(w.prs(next.prWait));
      causes.add('pr-limit');
      this.landOverLimit(queue, next.prWait, ctx.now);
    }
    const busy = new Set(candidates.map((c) => c.slice(0, c.indexOf(':'))).filter((r) => running.has(r)));
    for (const r of busy) {
      waits.push(w.busy(r));
      causes.add('repo-held');
    }
    // B-516-T01: a candidate the queue did not start — an open PR from an earlier job, another agent's claim, or a step
    // no longer ready — names the reason on the River, so an idle queue shows why rather than just "idle".
    for (const s of next.skipped) {
      if (s.kind === 'pr') {
        waits.push(w.inPrWait(s.step, s.pr!));
        causes.add('in-pr');
      } else if (s.kind === 'claim') {
        waits.push(w.claimedWait(s.step, s.by));
        causes.add('claimed');
      } else if (s.kind === 'card' && s.card!.opening) {
        waits.push(w.jobOpeningWait(s.step, s.card!.job));
        causes.add('in-pr');
      } else if (s.kind === 'card') {
        waits.push(w.jobCardWait(s.step, s.card!.job));
        causes.add('card');
        st.approval ??= s.card!.approval;
      } else {
        waits.push(w.notReadyWait(s.step));
        causes.add('not-ready');
      }
    }
    if (open.some((s) => tried.has(s.step))) {
      waits.push(w.tried);
      causes.add('other');
    }
    st.wait = waits.join('; ') || null;
    st.causes = [...causes];
  }

  /**
   * Why a failed job failed: the cause its end recorded, else (a start NERV refused) its reason read. A usage limit's
   * reset is the job's own, else the allowance snapshots' kept on the job row the first time one is known.
   */
  private failure(job: QueueJob): RunFailure {
    let cause = this.cause(job);
    let resetAt = job.resetAt;
    // B-492-T01: what agy prints at its quota is not known, so a crash with its window used up is the quota.
    const agyCrash = job.runner === 'antigravity' && cause === 'crash';
    if (!resetAt && (cause === 'quota' || cause === 'rate-limit' || agyCrash)) {
      const provider = allowanceProvider(job.runner, job.model);
      resetAt = quotaResetAt(provider, this.deps.allowances?.() ?? [], Date.parse(job.ended ?? job.started));
      if (resetAt) this.store.grants.setReset(job.jobId, resetAt);
    }
    if (agyCrash && resetAt) cause = 'quota';
    return describeFailure(cause, job.runner, resetAt);
  }

  private cause(job: QueueJob): RunFailure['cause'] {
    const known = job.cause && job.cause !== 'cancelled' && job.cause !== 'session-resume' ? job.cause : null;
    return known ?? classifyRunFailure(job.runner, job.reason ?? '').cause;
  }

  /**
   * B-492-T01: whether only a later reading can say if its quota stopped an Antigravity job, and until when to wait:
   * the last reading is older than the job's end (two readings' time at most), or it names a window without its share,
   * which may be used up (until that window's reset, an hour at most). Null when there is nothing to wait for, as with no reading.
   */
  private agyReadingDue(job: QueueJob, now: Date): { until: string; unknown: boolean } | null {
    if (job.runner !== 'antigravity' || !job.ended || job.resetAt) return null;
    if (!['crash', 'quota', 'rate-limit'].includes(this.cause(job))) return null;
    const provider = allowanceProvider(job.runner, job.model);
    const reading = (this.deps.allowances?.() ?? []).find((s) => s.provider === provider);
    if (!reading) return null;
    const ended = Date.parse(job.ended);
    const due = (until: number, unknown: boolean) =>
      until > now.getTime() ? { until: new Date(until).toISOString(), unknown } : null;
    if (Date.parse(reading.observedAt) < ended) return due(ended + 2 * AGY_USAGE_EVERY_MS, false);
    if (quotaResetAt(provider, [reading], ended)) return null;
    const reset = Math.max(0, ...(reading.unknown ?? []).map((w) => Date.parse(w.resetsAt ?? '') || 0));
    return due(Math.min(reset, ended + UNKNOWN_SHARE_MS), true);
  }

  private keepsApprovals(): boolean {
    return !!this.deps.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'approvals'").get();
  }

  /** B-516-T03: the steps a finished job's waiting Open PR card holds; none on a database that keeps no approvals. */
  private jobCards(now: Date): Map<string, WaitingJobCard> {
    return this.keepsApprovals() ? waitingJobCards(this.deps.db, now) : new Map();
  }

  /** The repositories a coding job holds (running or uncertain EVA receipts, the owner's own jobs included). */
  private locks(): Map<string, RunningJob> {
    const rows = this.deps.db
      .prepare(
        "SELECT id, lock_key AS key FROM eva_jobs WHERE state IN ('running', 'uncertain') AND lock_key LIKE 'coding:%'",
      )
      .all() as { id: string; key: string }[];
    return new Map(rows.map((r) => [r.key.slice('coding:'.length), { queue: 0, step: r.id, docsOnly: false }]));
  }
}
