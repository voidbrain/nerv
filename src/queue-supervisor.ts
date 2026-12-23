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
import { agentCanStart, liveClaim, type WorkGraphNode } from './live-index.ts';
import { toVerify } from './step-state.ts';
import type { QueueGrant, QueueJob, StandingGrant } from './queue-grants.ts';
import { recordQueueState } from './work-lanes.ts';
import {
  afterRunFailure,
  classifyRunFailure,
  describeFailure,
  allowanceProvider,
  quotaResetAt,
  runnersWithRoom,
  type RunFailure,
} from './queue-health.ts';
import { landGreenText, type LandGreenResult } from './queue-land.ts';
import { RpcFault } from './rpc.ts';
import { heldText, nervHold, QUEUE_HOLD_STUCK_MS, stepBlock, type NervHold, type StepBlock } from './queue-hold.ts';
import { queueHealth, trackIdle, type QueueCause, type QueueHealth } from './queue-idle.ts';
import {
  queueName,
  runnerAgent,
  runRows,
  type QueueControlAction,
  type QueueRun,
  type Runner,
  type RunnerChoice,
} from './queue-runs.ts';
import {
  cardRequest,
  ownCardLimits,
  ownCardNote,
  QUEUE_PROMPT,
  type StartBatchCard,
  type StartStepParams,
  type StartStepReply,
} from './queue-start.ts';
import { clockWhen, nearWhen } from './dates.ts';
import { jobsLeft, queueTerms } from './queue-setting.ts';
import { batchModels, coversModel, tierNote } from './step-tier.ts';
import { transaction } from './sqlite-transaction.ts';
import { limitName, SUBSCRIPTION_NAME, subscriptionOf, WeekNotices, windowUse } from './window-hold.ts';
import { closeBatch, nextBatchText, reportByNerv, withNextBatch } from './queue-close.ts';
import {
  JOBS_USED_UP,
  QueueStore,
  VERIFY_BRIEF,
  type QueueBatch,
  type QueueNext,
  type StuckReason,
} from './queue-store.ts';
import { ownerOnly, sweepProposal, type StepEvidence } from './queue-sweep.ts';
import type { Switches } from './config-switches.ts';
import { NEXT_DAY, REPAIR_HELD, REPAIRS_OFF } from './repair-day.ts';
import { SweepPrAsks } from './queue-sweep-prs.ts';
import type { SweepPrResult } from './sweep-pr.ts';
import { waitFor, waitForNothing, type QueueStatus } from './queue-status.ts';
import { DISK_MIN_FREE_GB, DiskHold } from './queue-disk.ts';
import { Sweeps } from './queue-sweeps.ts';
import type { UndoableNeed } from './queue-undoable.ts';
import { BesideJobs } from './queue-beside.ts';
import { endedJob, endedWords, type EndedWait } from './ended-job.ts';
import { busyText, jobWaitText, prWaitText, type JobWait } from './job-rules.ts';
import { nextInQueue, shippedSteps, type OpenPrCount, type PrWait } from './queues.ts';
import { busyLong, busyWait } from './github-busy-text.ts';
import { BUSY_GAP_MS, BUSY_SAID_AFTER_MS, RESUME_SHARE, WAITING_CHECKS_LIMIT, type Waiting } from './github-busy.ts';
import { TakenUnread, unreadPr, unsureStart, withTaken, type BranchPr, type TakenSteps } from './step-taken.ts';
import { AGY_USAGE_EVERY_MS } from './agy-usage.ts';
import { cardMissing, endHold, heldSteps, noPr, type StepHold } from './step-holds.ts';
import type { AllowanceSnapshot } from './usage-allowance.ts';
import { VerifyJobs } from './verify-job.ts';
import { rounds } from './watch-rounds.ts';
export { verifyWiring } from './verify-job.ts';
export type { StartStepReply } from './queue-start.ts';
export type { QueueStatus } from './queue-status.ts';

/** B-516-T08: how often a hold with no PR is looked at. */
const NO_PR_EVERY_MS = 10 * 60_000;
/** B-516-T08: a repository whose PRs could not be read is asked again after this long. */
const UNREAD_REST_MS = 5 * 60_000;

export interface QueueSupervisorDeps {
  /** The service's database: the queue tables and the EVA receipts (the repository locks). */
  db: DatabaseSync;
  /** F-268-T03: this base's id (absent: none configured). */
  base?: string;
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
  /** F-268-T04: declines a queue card from before the owner's Save was the approval (absent: it waits for its expiry). */
  cancelCard?(id: string): Promise<unknown>;
  /** The approvals path (`runtime.act`, as `/api/actions` uses). */
  act(action: {
    request: string;
    tool: string;
    args: Record<string, unknown>;
  }): Promise<{ approvalId?: string; outcome: string; reason: string }>;
  /** B-516-T08: the nervous RPC `queue.checkHolds`. */
  checkHolds?(): Promise<unknown>;
  /** B-516-T08: the PR of a job's branch; null when there is none, rejects when GitHub cannot be read. */
  branchPr?(repo: string, branch: string): Promise<BranchPr | null>;
  /** The nervous RPC `queue.startStep`. */
  startStep(params: StartStepParams): Promise<StartStepReply>;
  /**
   * F-185-T34: the nervous RPC `queue.coverBatch`: a batch of a queue whose grant holds starts with no card (its start
   * card approved by the grant). Absent: one start card per batch (F-185-T04).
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
  /** F-239-T02: how many coding jobs may run in one repository at once (absent: 1). */
  jobsPerRepo?(): number;
  /** F-256-T13: the limits of a day of the keepers' repairs (config.json). */
  limits?(): Switches;
  /** F-260-T01: the check jobs that wait on GitHub in these repositories; rejects when unknown (absent: not asked). */
  waitingChecks?(repos: readonly string[]): Promise<Waiting>;
  /** F-260-T01: no new step above this many (default WAITING_CHECKS_LIMIT; 0: the rule is off). */
  waitingChecksLimit?: number;
  /**
   * F-221-T01: one inbox message when a queue gets Stuck (absent: none is sent). B-544: a promise that rejects means
   * the inbox did not take it: the next pass says it again.
   */
  notify?(message: string, level: NoticeLevel): unknown;
  /**
   * B-435-T04: NERV's quiet hours (the watch's `quietHours`, as stall notices use them): a stuck queue's card is held,
   * not dropped, and said at the first pass after they end if the queue is still stuck (absent: never quiet).
   */
  quiet?(now: Date): boolean;
  /**
   * F-221-T01: the providers' allowance snapshots (F-170-T06), for when a usage limit resets (absent: unknown), and
   * F-268-T07 for the 90% rule (absent: not checked).
   */
  allowances?(): readonly AllowanceSnapshot[];
  /** F-268-T05: when the day's API credit has room for a whole job again; null: now (absent: always now). */
  creditBackAt?(): string | null;
  /** B-440-T01: GB free on the data volume; below DISK_MIN_FREE_GB no new job starts (absent: not checked). */
  freeGB?(): number;
  /** F-256-T19: the load of this machine while it is too high (src/machine-keeper.ts): no new job starts; null: it is not. */
  overload?(now: Date): { load: number; cores: number } | null;
  /** B-441-T11: the PR numbers opened from `branch` in voidbrain/`repo`, open or not (absent: none known). */
  branchPrs?(repo: string, branch: string): Promise<readonly number[]>;
  /** B-440-T01: sweeps one coding repository's idle worktrees (absent: no sweep runs). */
  sweep?(repo: string): Promise<readonly string[] | void>;
  /** B-441-T12: starts the repository's lander for its green, reviewed PRs and names the failing ones (absent: none). */
  landGreen?(repo: string): Promise<LandGreenResult>;
  /** F-185-T39: the nervous RPC `queue.openSweepPr`: one records-only PR for a repository's finished steps (absent: none). */
  openSweepPr?(repo: string): Promise<SweepPrResult>;
  /**
   * F-240-T02: the lander's rows (src/lander.ts), to see which PRs a train landed (absent: no verify job starts; null:
   * not read, the next pass asks again).
   */
  landings?(): readonly { id: number; repo: string; pr: number; state: string }[] | null;
  /** F-240-T02: starts the verify job (docs/decisions/verify-job.md) for the steps of a landed train, one repository. */
  startVerify?(job: { repo: string; steps: string[] }, prs: ReadonlyMap<string, number>): Promise<void>;
  /** F-240-T05: the lander rows already merged at the first pass count as handled (the running service sets it). */
  verifyFromNow?: boolean;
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

/** B-440-T01: the nightly sweep runs from this hour, in the owner's time zone. */
const NIGHT_SWEEP_HOUR = 3;
/** F-185-T37: the first wait before a closed batch's freeze that found nothing or failed is asked again; it doubles. */
const FREEZE_RETRY_MS = 5 * 60_000;
const FREEZE_RETRY_MAX_MS = 60 * 60_000;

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
    declined: 'declined: to ask again, press Pause, then Resume',
    expired: 'expired: to ask again, press Pause, then Resume',
    notApproved: 'refused when approved: to ask again, press Pause, then Resume',
    noCard: (why: string) => `no card: ${why}`,
    coverLate: (why: string) => `no card yet: ${why} NERV tries again by itself.`,
    reconcile: 'waits for you to reconcile (nerv eva reconcile)',
    drains: 'drains after this step',
    above: 'above the queue count: resumes when it rises',
    done: (batch: number) => `batch ${batch} done: next batch's card`,
    index: 'the live index cannot be read',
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
    // B-602-T02: a batch from before, whose open steps were finished elsewhere.
    finishedOutside: (how: 'closed' | 'implemented') => `finished outside this queue: ${how} in the work graph`,
    oldBatchHeld: (batch: number, why: string) =>
      `batch ${batch} was finished outside this queue and closes once nothing holds it: ${why}`,
    stepClaimed: (step: string, by: string) => `${step} is claimed by ${by}`,
    stepInPr: (step: string, pr: number) => `${step} is in the open PR #${pr}`,
    cannotStart: (steps: string) =>
      `nothing in the batch can start: the work graph has no open work for ${steps}. Mark each done or skipped (nerv queue) to go on`,
    // B-604: a step with work left that cannot start: never one to mark done.
    blocked: (step: string, by: StepBlock | null) =>
      by === null
        ? `${step} is blocked in the work graph, which names no cause`
        : `${step} is blocked: ${
            {
              step: `it waits for ${by.id}`,
              owner: `it waits for the owner's step ${by.id}`,
              unknown: `it waits for ${by.id}, which the work graph does not know`,
              unavailable: `it waits for ${by.id}, which cannot be read now`,
              cycle: `its prerequisites wait for one another (${by.id})`,
              'record-blocked': `the record ${by.id} is marked Blocked`,
            }[by.kind]
          }`,
    jobOpeningWait: (step: string, job: string) => `${step} is done in ${job}, and its approved PR is not open yet`,
    endingWait: (step: string, job: string) => `${step} is done in ${job}, which is still finishing`,
    failedPrWait: (step: string) => `${step} is done, but its PR did not open`,
    unopenedWait: (step: string) => `${step}: its job ran again, and NERV opened no PR for that run`,
    otherBaseWait: (step: string) => `${step} is done, and its work is on the base that ran the job`,
    openedWait: (step: string, pr?: number) => `${step} is done and its PR${pr ? ` #${pr}` : ''} was opened`,
    takenCut: (repo: string, n: number) =>
      `${repo} has more than ${n} open PRs and the list was cut: nothing starts there until fewer are open`,
    takenFilesCut: (step: string, pr: number) =>
      `${step} may already be in PR #${pr}, which changes more files than GitHub lists: it waits until that PR merges or closes`,
    takenUnread: (repo: string, e: unknown) =>
      `the open PRs, claims and steps of ${repo} cannot be read: ${
        e instanceof TakenUnread && e.timedOut
          ? 'GitHub did not answer in time'
          : e instanceof TakenUnread && e.status
            ? `GitHub answered HTTP ${e.status}`
            : 'GitHub could not be asked'
      }`,
    ...endedWords.en,
    failed: (why: string) => `start failed: ${why}`,
    tooLarge: "the card would be over 8 KB: shorten the owner's notes on its steps",
    resets: (at: string) => `waits for the provider's reset at ${at}`,
    dayCredit: (at: string) =>
      `the day's API credit is used up: it goes on when there is credit for a whole job, at ${at} at the latest`,
    window: (limit: string, percent: number, at: string, read: string) =>
      `${percent}% of ${limit} is used (read at ${read}): it goes on at ${at}`,
    windowUnread: (name: string) =>
      `NERV cannot read how much of ${name}’s 5-hour limit is used, so the 90% stop is off for now. The queues keep running.`,
    usageReading: 'waits for the next reading of Antigravity’s limits',
    usageUnknown: 'waits for the next reading of Antigravity’s limits: the last one gives no share for a window',
    selfResume: (at: string) => `the job's own session resumes on its own at ${at}`,
    switchOffer: (letter: string, held: string, other: string, at: string) =>
      `${letter} is held by ${held}'s limit until ${at}. ${other} is signed in and has room: approve this card to finish the batch on ${other}, or decline to wait for the reset.`,
    stuck: (letter: string, step: string, why: string) => `${letter} is stuck on ${step}: ${why}`,
    lateHead: 'Closing sweep: PRs that merged after their batch closed.',
    lateClose:
      'Can close (PR merged, CI on main green on the first attempt; NERV closes them in one records-only PR per repository, which nobody has to approve; it does not merge it):',
    lateOwner: 'Steps only you can check (kept implemented):',
    held: (letter: string, on: string) =>
      `${letter} is paused by NERV: every open step waits on ${on}. It resumes by itself once that clears.`,
    log: 'Last lines of the log:',
    paused: 'paused: Resume takes its next ready step',
    pausing: 'pauses after this step',
    stopped: 'stopped: Resume starts its step again',
    pausedAbove: 'paused: starts again once the number of queues rises and you press Resume',
    stoppedAbove: 'stopped: starts again once the number of queues rises and you press Resume',
    needsSave: 'waits for your Save: press Save in the River',
    grantEnd: "the queue grant's end passed",
    grantChanged: "the queue's runner or model changed",
    runEnded: "the queue's end passed: nothing more starts",
    jobsUsed: 'its jobs are used up: a Save in the River gives it new ones',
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
      `${step} ${{ owner: 'needs your decision or approval first', check: 'needs a browser, visual, live, device or printer check a job cannot make', package: 'needs a new package or a Bricks part first', later: 'says in its own words that it is not to start yet, with no day and no step it waits on', model: 'needs a run with a real model a job cannot make', through: 'opens only through another record or step that is still open and not in its dependsOn' }[need]}: it can start once its task file changes, or when you name it on the queue's run.`,
    noneReady:
      'No step in the work graph is ready for an agent: marking one ready, or finishing what the steps wait on, gives the queue work.',
    load: (load: string, cores: number) => `waits for this machine: its load is ${load} on ${cores} cores`,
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
    declined: 'rifiutata: per chiedere di nuovo premi Metti in pausa, poi Riprendi',
    expired: 'scaduta: per chiedere di nuovo premi Metti in pausa, poi Riprendi',
    notApproved: "rifiutata all'approvazione: per chiedere di nuovo premi Metti in pausa, poi Riprendi",
    noCard: (why: string) => `nessuna carta: ${why}`,
    coverLate: (why: string) => `ancora nessuna carta: ${why} NERV riprova da solo.`,
    reconcile: 'aspetta che tu riconcili (nerv eva reconcile)',
    drains: 'si svuota dopo questo passo',
    above: 'oltre il numero di code: riprende quando sale',
    done: (batch: number) => `lotto ${batch} finito: carta del prossimo lotto`,
    index: "l'indice live non si legge",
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
    finishedOutside: (how: 'closed' | 'implemented') =>
      `finito fuori da questa coda: ${how === 'closed' ? 'chiuso' : 'implementato'} nel grafo del lavoro`,
    oldBatchHeld: (batch: number, why: string) =>
      `il lotto ${batch} è stato finito fuori da questa coda e si chiude quando niente lo trattiene: ${why}`,
    stepClaimed: (step: string, by: string) => `${step} è rivendicato da ${by}`,
    stepInPr: (step: string, pr: number) => `${step} è nella PR aperta #${pr}`,
    cannotStart: (steps: string) =>
      `niente nel lotto può partire: il grafo del lavoro non ha lavoro aperto per ${steps}. Segna ognuno fatto o saltato (nerv queue) per andare avanti`,
    blocked: (step: string, by: StepBlock | null) =>
      by === null
        ? `${step} è bloccato nel grafo del lavoro, che non dice da cosa`
        : `${step} è bloccato: ${
            {
              step: `aspetta ${by.id}`,
              owner: `aspetta il passo del proprietario ${by.id}`,
              unknown: `aspetta ${by.id}, che il grafo del lavoro non conosce`,
              unavailable: `aspetta ${by.id}, che ora non si può leggere`,
              cycle: `i suoi prerequisiti si aspettano a vicenda (${by.id})`,
              'record-blocked': `il record ${by.id} è segnato Bloccato`,
            }[by.kind]
          }`,
    jobOpeningWait: (step: string, job: string) =>
      `${step} è fatto in ${job}: la sua PR è approvata ma non ancora aperta`,
    endingWait: (step: string, job: string) => `${step} è fatto in ${job}, che sta ancora finendo`,
    failedPrWait: (step: string) => `${step} è fatto, ma la sua PR non si è aperta`,
    unopenedWait: (step: string) => `${step}: il suo job è ripartito, e NERV non ha aperto una PR per quell'esecuzione`,
    otherBaseWait: (step: string) => `${step} è fatto, e il lavoro è sulla base che ha eseguito il job`,
    openedWait: (step: string, pr?: number) => `${step} è fatto e la sua PR${pr ? ` #${pr}` : ''} è stata aperta`,
    takenCut: (repo: string, n: number) =>
      `${repo} ha più di ${n} PR aperte e l'elenco è tagliato: lì non parte nulla finché non sono meno`,
    takenFilesCut: (step: string, pr: number) =>
      `${step} potrebbe essere già nella PR #${pr}, che cambia più file di quanti GitHub ne elenca: aspetta che quella PR sia unita o chiusa`,
    takenUnread: (repo: string, e: unknown) =>
      `le PR aperte, le rivendicazioni e i passi di ${repo} non si leggono: ${
        e instanceof TakenUnread && e.timedOut
          ? 'GitHub non ha risposto in tempo'
          : e instanceof TakenUnread && e.status
            ? `GitHub ha risposto HTTP ${e.status}`
            : 'non è stato possibile interrogare GitHub'
      }`,
    ...endedWords.it,
    failed: (why: string) => `avvio fallito: ${why}`,
    tooLarge: 'la carta supererebbe 8 KB: accorcia le note del proprietario sui suoi passi',
    resets: (at: string) => `aspetta il ripristino del fornitore alle ${at}`,
    dayCredit: (at: string) =>
      `il credito API di oggi è finito: riparte quando c’è credito per un job intero, al più tardi alle ${at}`,
    window: (limit: string, percent: number, at: string, read: string) =>
      `è usato il ${percent}% del ${limit} (letto alle ${read}): riparte alle ${at}`,
    windowUnread: (name: string) =>
      `NERV non riesce a leggere quanto è usato il limite di 5 ore di ${name}, quindi per ora lo stop al 90% non vale. Le code continuano.`,
    usageReading: 'aspetta la prossima lettura dei limiti di Antigravity',
    usageUnknown: 'aspetta la prossima lettura dei limiti di Antigravity: l’ultima non dà la quota di una finestra',
    selfResume: (at: string) => `la sessione del job riparte da sola alle ${at}`,
    switchOffer: (letter: string, held: string, other: string, at: string) =>
      `${letter} è ferma per il limite di ${held} fino alle ${at}. ${other} ha l'accesso e ha margine: approva questa carta per finire il lotto con ${other}, oppure rifiuta e aspetta il ripristino.`,
    stuck: (letter: string, step: string, why: string) => `${letter} è bloccata su ${step}: ${why}`,
    lateHead: 'Sweep di chiusura: PR unite dopo la chiusura del loro lotto.',
    lateClose:
      'Si possono chiudere (PR unita, CI su main verde al primo tentativo; NERV le chiude con una PR di soli record per repository, senza chiederti l’approvazione; non la unisce):',
    lateOwner: 'Passi che solo tu puoi controllare (restano implementati):',
    held: (letter: string, on: string) =>
      `${letter} è in pausa da NERV: ogni passo aperto aspetta ${on}. Riprende da sola quando si sblocca.`,
    log: 'Ultime righe del log:',
    paused: 'in pausa: Riprendi avvia il prossimo passo pronto',
    pausing: 'va in pausa dopo questo passo',
    stopped: 'fermata: Riprendi riavvia il suo passo',
    pausedAbove: 'in pausa: riparte quando il numero di code sale e premi Riprendi',
    stoppedAbove: 'fermata: riparte quando il numero di code sale e premi Riprendi',
    needsSave: 'aspetta il tuo Salva: premi Salva nel River',
    grantEnd: 'il permesso della coda è scaduto',
    grantChanged: 'il runner o il modello della coda è cambiato',
    runEnded: 'la fine della coda è passata: non parte altro',
    jobsUsed: 'i suoi job sono finiti: un Salva nel River gliene dà di nuovi',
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
      `${step} ${{ owner: 'aspetta prima la tua decisione o approvazione', check: 'richiede un controllo nel browser, visivo, dal vivo, su un dispositivo o sulla stampante che un job non può fare', package: 'richiede prima un nuovo pacchetto o una parte di Bricks', later: 'dice con le sue parole di non partire ancora, senza un giorno né un passo da cui dipende', model: 'richiede una corsa con un modello reale che un job non può fare', through: 'si apre solo attraverso un altro record o passo ancora aperto e non in dependsOn' }[need]}: può partire quando il suo file di task cambia, o quando lo indichi nella corsa della coda.`,
    noneReady:
      'Nessun passo del grafo di lavoro è pronto per un agente: segnarne uno pronto, o finire ciò che i passi aspettano, dà lavoro alla coda.',
    load: (load: string, cores: number) => `aspetta questa macchina: il carico è ${load} su ${cores} core`,
    disk: (gb: string) => `aspetta spazio su disco: ${gb} GB liberi, sotto i ${DISK_MIN_FREE_GB} GB`,
    diskCard: (gb: string) =>
      `Il disco è quasi pieno: ${gb} GB liberi, sotto i ${DISK_MIN_FREE_GB} GB. Le code non avviano nuovi job finché lo spazio non torna; la pulizia dei worktree parte ora.`,
    diskStill: (gb: string) =>
      `La pulizia dei worktree è finita e il disco è ancora basso: ${gb} GB liberi, ancora sotto i ${DISK_MIN_FREE_GB} GB. Libera spazio a mano; le code restano in pausa fino ad allora.`,
  },
} as const;

/** Nothing starts while GitHub does not say what is taken: a list it cut ends once fewer are open, a refusal by itself. */
const takenWait = (w: (typeof WORDS)['en' | 'it'], repo: string, e: unknown): { why: string; cause: QueueCause } =>
  e instanceof TakenUnread && e.cut
    ? { why: w.takenCut(repo, e.cut), cause: 'pr-limit' }
    : { why: w.takenUnread(repo, e), cause: e instanceof TakenUnread ? 'github-unread' : 'other' };

/** F-256-T18: a queue stuck on a run: whether NERV or its agent broke, or the owner settles what the run met. */
const STUCK_CAUSE: Record<RunFailure['cause'], QueueCause> = {
  'runner-missing': 'run-failed',
  'bad-config': 'run-failed',
  'not-resumed': 'run-failed',
  crash: 'run-failed',
  'signed-out': 'run-stopped',
  quota: 'run-stopped',
  'rate-limit': 'run-stopped',
  timeout: 'run-stopped',
  'test-first': 'run-stopped',
  'fix-missing': 'run-stopped',
  'use-limit': 'run-stopped',
  'day-credit': 'credit',
  'git-settings': 'git-settings',
};
/** The waits of a closed batch that say nothing of why no other follows it. */
const CLOSED: ReadonlySet<QueueCause> = new Set(['no-work', 'run-over', 'declined', 'start-failed']);

export class QueueSupervisor {
  private readonly deps: QueueSupervisorDeps;
  private readonly store: QueueStore;
  private statuses: QueueStatus[] = [];
  /** B-441-T01: since when each queue that should work has started nothing. */
  private idleSince = new Map<number, string>();
  /** The first pass of this process is over. */
  private passed = false;
  /** F-268: per queue whose start met a busy NERV: how many times in a row, and when it is tried again. */
  private readonly askLater = new Map<number, { times: number; until: number; wait: string }>();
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
  /** F-268: queues the owner resumed by name since the last pass: a declined or expired card is asked again. */
  private readonly askAgain = new Set<number>();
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
  /** F-260-T01: this pass's read, whether the queues hold for GitHub, and whether the log already said it is unread. */
  private busyRead: Promise<Waiting | null> | undefined;
  private busy = false;
  private busyUnread = '';
  /** B-441-T12: when each repository's lander was last asked for (ms). */
  private readonly landAsked = new Map<string, number>();
  /** B-544: what the next pass takes back first: the marks of the notices the inbox did not take. */
  private readonly unsaid: (() => void)[] = [];
  private readonly sweeps: Sweeps;
  private readonly disk: DiskHold;
  /** B-482 review of #2169: when the owner last got the late sweep's digest (this service run). */
  private lateDigest?: number;
  /** B-490-T02: when this supervisor started; a refusal from before it may be one the code before B-490-T01 wrote. */
  private readonly started: string;
  private readonly weeks: WeekNotices;
  private readonly sweepPrs: SweepPrAsks;
  private readonly verifyJobs: VerifyJobs;
  /** B-516-T08: when GitHub last answered for a hold with no PR, by its job and start. */
  private readonly prRead = new Map<string, number>();
  /** B-516-T08: when GitHub last failed for the holds of a repository. */
  private readonly prUnread = new Map<string, number>();
  /** B-516-T08: when it last failed for a hold: the next try starts at another one. */
  private readonly prFailed = new Map<string, number>();

  private readonly beside: BesideJobs;
  constructor(deps: QueueSupervisorDeps) {
    this.deps = deps;
    this.beside = new BesideJobs({
      db: deps.db,
      repos: () => deps.repos(),
      jobsPerRepo: () => deps.jobsPerRepo?.() ?? 1,
      limits: () => deps.limits?.() ?? {},
    });
    this.started = (deps.now?.() ?? new Date()).toISOString();
    this.store = new QueueStore(deps.db, () => deps.base ?? null);
    this.verifyJobs = new VerifyJobs(this.store);
    new EvaJobs(deps.db);
    this.sweepPrs = new SweepPrAsks(deps.db);
    this.weeks = new WeekNotices(deps.db);
    this.sweeps = new Sweeps({
      db: deps.db,
      repos: () => deps.repos(),
      sweep: deps.sweep,
      now: () => deps.now?.() ?? new Date(),
    });
    this.disk = new DiskHold(deps, this.sweeps, {
      card: (gb) => this.words.diskCard(gb),
      still: (gb) => this.words.diskStill(gb),
      say: (message, level, undo) => this.say(message, level, undo),
    });
  }

  /** F-272-T05: a subscription's week at 80%: one ordinary notice, held in quiet hours, said again if the inbox refused it. */
  private sayWeeks(now: Date): void {
    const { notify, allowances } = this.deps;
    if (!notify || !allowances || this.deps.quiet?.(now)) return;
    const timeZone = this.deps.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    for (const { key, message } of this.weeks.due(allowances(), now.getTime(), this.deps.language(), timeZone)) {
      const refused = () => this.weeks.unsay(key);
      try {
        Promise.resolve(notify(message, 'important')).catch(refused);
      } catch {
        refused();
      }
    }
  }

  /** Each queue's state after the last pass. */
  status(): QueueStatus[] {
    return this.statuses.map((s) => ({ ...s, waiting: [...s.waiting] }));
  }

  /** Ticks every `everyMs` (60 s in the service). */
  start(everyMs = 60_000): void {
    this.stop();
    this.timer = rounds('Queue supervisor tick', () => this.tick(), everyMs);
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
  async control(queue: number | 'all', action: QueueControlAction): Promise<void> {
    this.setControl(queue, action);
    return this.tick();
  }

  /** B-545: the control stored, without the pass that obeys it. */
  setControl(queue: number | 'all', action: QueueControlAction): void {
    const now = this.deps.now?.() ?? new Date();
    if (queue === 'all') {
      if (action === 'pause') this.store.pauseAll(now);
      else if (action === 'resume')
        for (const q of this.store.resumeAll()) {
          this.resumed.add(q);
          this.freezeWait.delete(q);
        }
      else throw new Error('Stop and Remove act on one queue; all queues take Pause or Resume.');
    } else if (action === 'resume') {
      this.store.setControl(queue, null);
      this.resumed.add(queue);
      this.askAgain.add(queue);
      this.freezeWait.delete(queue);
    } else if (action === 'pause') this.store.setControl(queue, 'paused', now);
    else if (action === 'stop') this.store.stop(queue, now);
    else if (action === 'remove') this.store.remove(queue, now);
    else throw new Error('A queue takes pause, stop, resume or remove.');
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
    const askAgain = new Set(this.askAgain);
    this.askAgain.clear();
    let nodes: readonly WorkGraphNode[] | null | undefined;
    const graph = async () => (nodes === undefined ? (nodes = await this.deps.nodes().catch(() => null)) : nodes);
    this.takeBackUnsaid();
    this.sayWeeks(now);
    await this.sayStuck(now, settings, graph);
    await this.checkHolds(now, graph);
    this.heldOn.clear();
    this.busyRead = undefined;
    this.nightlySweep(now);
    await this.closeOldCards(now);
    const lowGB = this.disk.check(now);
    const over = this.deps.overload?.(now) ?? null;
    this.saySweeps(now);
    const queues = new Set([...this.store.batches().keys(), ...Array.from({ length: count }, (_, i) => i + 1)]);
    const out: QueueStatus[] = [];
    const healths = new Map<QueueStatus, Health>();
    for (const queue of [...queues].sort((a, b) => a - b)) {
      // Read again for each queue: the owner may have saved it since the pass began.
      const settings = this.deps.settings();
      const count = settings.queues ?? 0;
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
      // F-256-T13: a repair is stopped too when the owner pauses its queue, or switches the repairs off.
      if (
        running &&
        !running.stopped &&
        (st.control === 'stopped' || this.beside.unwanted(running.step, st.control === 'paused'))
      )
        await this.deps
          .stopJob?.(queue)
          .catch(() => console.error(`${queueName(queue)} stop failed; the next pass retries.`));
      const b = this.store.current(queue);
      if (!b) {
        waitFor(st, this.words.noBatch, 'no-work');
        continue;
      }
      st.batch = b.batch;
      // B-440-T01: a batch whose steps are all done frees its worktrees' installs, once.
      if (!running && !b.steps.some((s) => s.state === 'open') && this.sweptBatch.get(queue) !== b.batch) {
        this.sweptBatch.set(queue, b.batch);
        this.sweeps.all();
      }
      // F-185-T37: a finished batch no agent runs closes by itself, and the next one freezes.
      if (!running && !b.steps.some((s) => s.state === 'open')) await this.closeFinished(queue, b, count, graph);
      // F-185-T34: a queue grant past its end, or for another runner or model than the queue's now, ends first.
      if (this.deps.coverBatch && !st.control) this.holdStanding(queue, now);
      const g = this.store.grants.get(queue, b.batch);
      st.grant = g?.state ?? null;
      // B-612: above the count nothing new starts, whatever its control.
      st.drains = queue > count;
      if (st.control) {
        // F-164-T93: a paused queue lets its running step finish and takes no more; a stopped one starts nothing.
        const [paused, stopped] = st.drains
          ? [this.words.pausedAbove, this.words.stoppedAbove]
          : [this.words.paused, this.words.stopped];
        waitFor(st, st.control === 'stopped' ? stopped : running ? this.words.pausing : paused, 'paused');
        // B-622: it completes the steps already finished, so it holds only work still to do; the pass that follows
        // closes a batch with none left.
        if (!running && (await this.settleOld(queue, b, graph, now, true)) === 'settled') this.again = true;
        continue;
      }
      if (st.drains) {
        // Draining: the running job finishes; nothing new starts until the count rises again.
        waitFor(st, running ? this.words.drains : this.words.above, 'above');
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
        waitFor(st, this.words.outside(outside.runner), 'outside-agent');
        continue;
      }
      // B-440-T01: a low disk starts nothing new (a running job finishes).
      if (lowGB !== null) {
        waitFor(st, this.words.disk(lowGB.toFixed(1)) + this.sweeps.why(this.deps.language()), 'disk');
        continue;
      }
      // F-256-T19: nor does a machine whose load has been over its cores for ten minutes.
      if (over && !running) {
        waitFor(st, this.words.load(over.load.toFixed(1), over.cores), 'load');
        continue;
      }
      const old = running ? null : await this.settleOld(queue, b, graph, now);
      if (old === 'settled') {
        // The pass that follows at once closes the batch and freezes the next, which needs an approval of its own.
        this.again = true;
        waitFor(st, this.words.done(b.batch), 'no-work');
        continue;
      }
      if (old) {
        waitFor(st, this.words.oldBatchHeld(b.batch, old.why), old.cause);
        st.approval = old.approval ?? null;
        continue;
      }
      await this.queuePass(queue, b, g, {
        now,
        settings,
        resaved: resaved || askAgain.has(queue),
        resumed: resumed.has(queue),
        graph,
        st,
        health,
      });
      const note = tierNote(this.store.grants.get(queue, b.batch)?.steps ?? [], this.deps.language());
      if (note) st.tierNote = note;
      // B-602: a closed batch with no job left under the queue's limit: that is why nothing follows it.
      const closed = !st.job && !b.steps.some((s) => s.state === 'open') && !this.store.night(queue);
      if (closed && st.causes.every((c) => CLOSED.has(c)) && !health.stuck && this.jobsLeft(queue, now) === 0) {
        waitFor(st, this.words.jobsUsed, 'approval-limit');
        st.standing = this.store.grants.standing(queue)?.id ?? null;
        st.agent = this.queueTerms(queue, settings, now).runner;
      }
    }
    await this.lateSweep(now, graph);
    if (this.deps.openSweepPr) this.sweepPrs.ask(this.deps.openSweepPr, now, this.deps.log);
    this.verifyJobs.pass(this.deps);
    this.trackHolds(out, now);
    this.nameReleaseWaits(out);
    for (const [st, h] of healths) {
      st.state = recordQueueState(this.deps.db, st, now, this.deps.log, {
        paused: st.control !== null || (st.held !== null && !st.heldStuck),
        stuck: h.stuck,
        running: st.job !== null,
        waits: h.until ? { until: h.until } : st.waiting.length ? { on: st.waiting.map((w) => w.on) } : null,
        openSteps: 0,
      });
    }
    this.statuses = out;
    // F-268: at the first pass after a restart a queue stands since it last moved, not since the restart.
    const start = (queue: number) => {
      const frozen = this.store.current(queue)?.frozen ?? '';
      const moved = this.store.grants.lastMoved(queue) ?? '';
      return (moved > frozen ? moved : frozen) || null;
    };
    this.idleSince = trackIdle(this.idleSince, out, count, now, this.passed ? undefined : start);
    this.passed = true;
    // A hold past its limit is idle since the hold began, so health names it at once.
    for (const st of out) if (st.heldStuck) this.idleSince.set(st.queue, this.holds.get(st.queue)!.since);
  }

  /**
   * B-602-T02: a batch whose every open step was finished outside the queue (closed or implemented in the graph; a
   * verify-and-close step only once closed) has nothing to start and would never end. Its steps are marked done and its
   * own approval ends, so it closes as any finished batch. Never while a job, an open PR or a claim is on one of its
   * steps, or while that cannot be read: `why` says what holds it. Null: the batch has work, or its jobs are not settled.
   * B-622: a paused or stopped queue (`controlled`) also completes the finished steps of a batch with work left, which
   * keeps its approval; only what is on those steps holds them.
   */
  private async settleOld(
    queue: number,
    b: QueueBatch,
    graph: () => Promise<readonly WorkGraphNode[] | null>,
    now: Date,
    controlled = false,
  ): Promise<'settled' | { why: string; cause: QueueCause; approval?: string } | null> {
    const open = b.steps.filter((s) => s.state === 'open');
    const nodes = open.length ? await graph() : null;
    if (!nodes) return null;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const how = (s: QueueBatch['steps'][number]): 'closed' | 'implemented' | null => {
      const n = byId.get(s.step);
      if (n?.state === 'done') return 'closed';
      return n && toVerify(n) && !s.brief?.startsWith('verify and close') ? 'implemented' : null;
    };
    const finished = open.map((s) => ({ step: s.step, how: how(s) })).filter((f) => f.how);
    const all = finished.length === open.length;
    if (!finished.length || (!all && !controlled)) return null;
    /** The steps something may be on: the batch's, or only the finished ones when it goes on. */
    const watched = all ? b.steps : b.steps.filter((s) => finished.some((f) => f.step === s.step));
    // A job of this batch that has not been told as ended, or whose own session goes on after a limit, is settled first.
    const jobs = this.store.grants.jobs(queue, b.batch);
    for (const s of open) {
      const last = jobs.filter((j) => j.step === s.step).at(-1);
      if (last && (last.cause === 'session-resume' || (last.state === 'ended' && last.notified === null))) return null;
    }
    const w = this.words;
    const local = (): { why: string; cause: QueueCause; approval?: string } | null => {
      if (this.uncertain(queue)) return { why: w.reconcile, cause: 'update-uncertain' };
      const cards = this.stepHolds(now);
      for (const { step } of watched) {
        const card = cards.get(step);
        if (card?.state === 'opening') return { why: w.jobOpeningWait(step, card.job), cause: 'in-pr' };
        if (card?.approval) return { why: w.jobCardWait(step, card.job), cause: 'card', approval: card.approval };
        // A job whose step its name does not tell may be on this one.
        const repo = step.slice(0, step.indexOf(':'));
        if (this.beside.isOn(repo, step)) return { why: busyText(repo, this.deps.language()), cause: 'repo-held' };
      }
      return null;
    };
    const held = (n: WorkGraphNode): { why: string; cause: QueueCause } | null => {
      const pr = (n.prs ?? []).find((p) => p.state?.toLowerCase() === 'open');
      if (pr) return { why: w.stepInPr(n.id, pr.number), cause: 'in-pr' };
      return liveClaim(n.claim, now) ? { why: w.stepClaimed(n.id, n.claim!.owner), cause: 'claimed' } : null;
    };
    const before = local();
    if (before) return before;
    const steps = watched.map(
      (s) => byId.get(s.step) ?? ({ id: s.step, prs: [], claim: null } as never as WorkGraphNode),
    );
    for (const n of steps) {
      const on = held(n);
      if (on) return on;
    }
    // B-516-T01: the graph may miss an open PR or a claim: GitHub is asked, and what it does not say holds the batch.
    if (this.deps.taken)
      for (const repo of new Set(steps.map((n) => n.id.slice(0, n.id.indexOf(':'))))) {
        let taken: TakenSteps;
        try {
          taken = await this.deps.taken(repo);
        } catch (e) {
          return takenWait(w, repo, e);
        }
        for (const n of steps.filter((x) => x.id.startsWith(`${repo}:`))) {
          const on = held(withTaken(n, taken));
          if (on) return on;
          const cut = unreadPr(n.id, taken);
          if (cut) return { why: w.takenFilesCut(n.id, cut), cause: 'in-pr' };
        }
      }
    // Reading took time: a job, an agent, a Pause or a change to the batch made meanwhile wins, under the write lock.
    const done = transaction(this.deps.db, () => {
      const agent = this.store.agent(queue, b.batch);
      if (
        (!controlled && this.store.control(queue)) ||
        this.store.grants.running(queue) ||
        (agent && !agent.ended) ||
        !isDeepStrictEqual(this.store.current(queue), b)
      )
        return null;
      const after = local();
      if (after) return after;
      for (const f of finished)
        this.store.progress(queue, f.step, { state: 'done', note: w.finishedOutside(f.how!) }, now);
      if (!all) return { card: null };
      const g = this.store.grants.get(queue, b.batch);
      this.store.grants.end(queue, b.batch, w.done(b.batch));
      this.store.grants.refuse(queue, b.batch, w.done(b.batch), now);
      return { card: g?.state === 'proposed' ? g.approval : null };
    });
    if (!done || 'why' in done) return done;
    if (done.card)
      await this.deps
        .cancelCard?.(done.card)
        .catch(() => console.error(`The start card of ${queueName(queue)}'s closed batch was not declined.`));
    return 'settled';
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
        const done = closeBatch(b, items, evidence, this.store.grants.jobs(queue, b.batch), this.deps.db);
        if (!closing?.report) this.store.report(queue, done.report, now);
        if (!closing || closing.sweep === 'open') {
          this.store.sweep(queue, 'skipped', done.note.slice(0, 500), now);
          this.sweepPrs.add(queue, b.batch, items, now);
        }
      }
    } catch (e) {
      console.error(
        `${queueName(queue)} could not close batch ${b.batch} by itself: ${message(e)}; the next pass tries again.`,
      );
      return;
    }
    if (!this.deps.next || this.store.control(queue) || queue > count || this.store.night(queue)) return;
    // B-602: a queue whose limit is used up freezes nothing more; the owner's next Save ends that at the next pass.
    if (this.jobsLeft(queue, now) === 0) {
      this.freezeWait.delete(queue);
      const said = this.store.closing(queue, b.batch)?.report;
      const text = said && reportByNerv(said) ? withNextBatch(said, nextBatchText(JOBS_USED_UP, [])) : said;
      if (text && text !== said) this.store.reportNext(queue, b.batch, text);
      return;
    }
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
    const earlier = this.lateDigest;
    this.lateDigest = now.getTime();
    const w = this.words;
    const pr = (l: { pr: number | null }) => (l.pr ? ` · #${l.pr}` : '');
    const close = unsaid.filter((l) => l.verdict === 'close');
    const repos = [...new Set(close.map((l) => l.step.slice(0, l.step.indexOf(':'))))].sort();
    const owner = unsaid.filter((l) => l.verdict === 'owner');
    const steps = unsaid.map((l) => l.step);
    this.store.markLateSaid(steps, now);
    this.say(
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
      () => {
        this.lateDigest = earlier;
        this.store.unsayLate(steps, now);
      },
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
      st.heldStuck = now.getTime() - Date.parse(hold.since) >= QUEUE_HOLD_STUCK_MS;
      if (!hold.said && this.deps.notify && !this.deps.quiet?.(now)) {
        hold.said = true;
        this.say(this.words.held(queueName(st.queue), on.on.join(', ')), 'info', () => (hold.said = false));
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
      waitFor(st, waits.join('; '), 'release');
    }
  }

  /** B-559-T02: what the sweeps have for the owner, once while it lasts; held while NERV is quiet. Info: NERV tries again. */
  private saySweeps(now: Date): void {
    if (!this.deps.notify || this.deps.quiet?.(now)) return;
    const due = this.sweeps.due(this.deps.language());
    if (due) this.say(due.message, 'info', due.undo);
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
      this.sweeps.all();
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
    this.store.setBusyHold({ ...hold, said: level });
    this.say(busyLong(waiting, this.deps.language(), hold.since, when), level, () => {
      const kept = this.store.busyHold();
      if (kept?.since === hold.since && kept.said === level) this.store.setBusyHold({ ...kept, said: hold.said });
    });
  }

  /**
   * B-544: sends a notice. The caller marks it said first, so a notice still being written is not sent by the next
   * pass; when the write fails, the next pass runs `undo` before anything else and so sends it again.
   */
  private say(message: string, level: NoticeLevel, undo: () => void): void {
    const failed = (e: unknown) => {
      console.error(`Queue notice failed: ${e instanceof Error ? e.message : String(e)}; the next pass tries again.`);
      this.unsaid.push(undo);
    };
    try {
      void Promise.resolve(this.deps.notify?.(message, level)).catch(failed);
    } catch (e) {
      failed(e);
    }
  }

  /**
   * B-544: a job's one message. Its mark on the job row stays when the write fails, because that mark is also what
   * keeps the queue Stuck: the next pass sends the message again if it is still true.
   */
  private sayOfJob(message: string, level: NoticeLevel, still: () => boolean): void {
    this.say(message, level, () => {
      if (still()) this.sayOfJob(message, level, still);
    });
  }

  private takeBackUnsaid(): void {
    for (const undo of this.unsaid.splice(0)) {
      try {
        undo();
      } catch (e) {
        console.error(`A queue notice could not be taken back: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  /** A time in the owner's language and time zone, for the words after "at". */
  private at(iso: string, now: Date): string {
    return clockWhen(iso, this.deps.language(), { now, timeZone: this.deps.timeZone?.() });
  }

  /**
   * F-268-T07: at 90% of the subscription's window its queues start nothing until it renews, except one the owner told to
   * go on anyway (F-268-T08). A use that cannot be read stops nothing and is said once.
   */
  private windowHeld(runner: string, ctx: { now: Date; st: QueueStatus; health: Health }): boolean {
    const provider = subscriptionOf(runner);
    if (!provider || !this.deps.allowances) return false;
    const { now, st } = ctx;
    const { grants } = this.store;
    const use = windowUse(provider, this.deps.allowances(), now.getTime());
    if (use.state === 'unread') {
      if (grants.markUnread(provider, now))
        this.say(this.words.windowUnread(SUBSCRIPTION_NAME[provider]), 'info', () => grants.markRead(provider));
      return false;
    }
    grants.markRead(provider);
    if (use.state === 'free' || grants.goesOn(st.queue, provider, use, now)) return false;
    const { state: _, ...hold } = use;
    const { percent, until, read } = hold;
    const name = limitName(provider, use, this.deps.language());
    waitFor(st, this.words.window(name, Math.floor(percent), this.at(until, now), this.at(read, now)), 'window');
    st.window = { provider, ...hold };
    ctx.health.until = until;
    return true;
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
        if (!this.deps.quiet?.(now)) this.say(line, 'debug', () => {});
      })
      .catch((error: unknown) =>
        console.error(
          `Lander start for ${wait.repo} failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  }

  /** B-441-T01: each queue's health after the last pass: idle after 10 minutes on with a batch and no job. */
  health(now: Date = this.deps.now?.() ?? new Date()): QueueHealth[] {
    // B-545: a control changed since the last pass is said at once; what that pass knew of the wait is out of date.
    const statuses = this.statuses.map((s) => {
      const control = this.store.control(s.queue);
      return control === s.control ? s : { ...s, control, wait: null, held: null, causes: [], approval: null };
    });
    return queueHealth(statuses, this.idleSince, now, this.deps.language()).map((h) => {
      // F-268-T08: read now, so a press shows before the next pass.
      const goesOn = this.store.grants.presses(h.queue, now).flatMap((press) => {
        const use = windowUse(press.provider, this.deps.allowances?.() ?? [], now.getTime());
        if (use.state !== 'held' || !this.store.grants.goesOn(h.queue, press.provider, use, now)) return [];
        return [use.month ? { ...press, month: use.month } : press];
      });
      return goesOn.length ? { ...h, goesOn } : h;
    });
  }

  /** B-545: the queue waits for the owner's card. */
  private waitCard(st: QueueStatus, wait: string, approval: string | null): void {
    waitFor(st, wait, 'card');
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
    if (ctx.resaved || ctx.resumed) this.askLater.delete(queue);
    // B-602-T03: a queue on opencode-local runs on its own cards, but its end and its job limit hold as any queue's: once
    // they do, no job starts and no card is made, until the owner saves it again. F-268-T11: the end also holds a batch
    // the owner approved with the card that offers another agent.
    const terms = this.queueTerms(queue, ctx.settings, ctx.now);
    if ((terms.runner === 'opencode-local' || g?.switchTo) && !st.job) {
      if (terms.until !== null && terms.until <= ctx.now.toISOString())
        return waitFor(st, this.words.runEnded, 'run-over');
      // The switch's card says that the step limit does not count its steps.
      if (terms.runner === 'opencode-local' && this.jobsLeft(queue, ctx.now) === 0) {
        st.agent = terms.runner;
        return waitFor(st, this.words.jobsUsed, 'approval-limit');
      }
    }
    const propose = () => {
      if (!open) return waitFor(st, this.words.done(b.batch), 'no-work');
      const busy = this.askLater.get(queue);
      if (busy && ctx.now.getTime() < busy.until) return waitFor(st, busy.wait, 'nerv-busy');
      return this.deps.coverBatch ? this.underGrant(queue, b, ctx) : this.propose(queue, b, ctx);
    };
    if (!g) return propose();
    if (g.state === 'proposed') {
      const decided = this.cardDecided(queue, b.batch, g, ctx.now);
      if (decided === null) {
        if (!g.switchTo || !this.limitOver(queue, b.batch, ctx.now))
          return this.waitCard(st, this.words.card, g.approval);
        // F-268-T04: the limit is over and the offer of another agent unanswered: the queue goes on with its own.
        this.store.grants.refuse(queue, b.batch, this.words.expired, ctx.now);
        await this.deps.cancelCard?.(g.approval!).catch(() => console.error('An old switch offer was not declined.'));
        return propose();
      }
      waitFor(st, decided, g.approval ? 'declined' : 'start-failed');
      if (!ctx.resaved) return;
      this.store.grants.refuse(queue, b.batch, decided, ctx.now);
      return propose();
    }
    if (g.state === 'refused') {
      // F-221-T01, F-164-T93: a grant refused by a Stuck run stays Stuck until the owner saves or resumes the queue; a
      // card declined or expired is asked again when he saves or resumes this queue, not by Resume all.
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
          return waitFor(st, this.words.resets(this.at(limit.resetAt, ctx.now)), 'limit');
        }
      }
      // One that never had a card was refused as NERV could not make it.
      const cause = !open ? 'no-work' : ctx.health.stuck ? STUCK_CAUSE[ctx.health.stuck.cause] : null;
      const why = g.reason ?? this.words.noCard('the card was not made');
      return waitFor(st, why, cause ?? (g.approval ? 'declined' : 'start-failed'));
    }
    if (g.state === 'interrupted') {
      if (this.uncertain(queue)) {
        return waitFor(st, this.words.reconcile, 'update-uncertain');
      }
      return propose();
    }
    if (g.state === 'ended') return waitFor(st, this.words.done(b.batch), 'no-work');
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
      const card = this.stuckCard(queue, reasons);
      this.store.markStuckSaid(queue, now);
      this.say(card, 'important', () => this.store.unsayStuck(queue, now));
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

  /** F-221-T02: the limit that held the batch's last job has reset. */
  private limitOver(queue: number, batch: number, now: Date): boolean {
    const held = this.store.grants.jobs(queue, batch).at(-1);
    const at = held?.state === 'failed' ? this.failure(held).resetAt : null;
    return !!at && Date.parse(at) <= now.getTime();
  }

  /** F-185-T34: the runner, model and end a queue grant for this queue is bound to: the queue's + Queue run, else config. */
  private queueTerms(queue: number, settings: { runs?: readonly QueueRun[]; queues?: number }, now: Date) {
    return queueTerms(settings, queue, now, this.deps.queueRunner(), this.deps.localModel());
  }

  /**
   * F-185-T34: an approved queue grant ends once its end or the queue's passes, or the queue's runner or model changes.
   * Review of #1888: a queue above the count runs on no grant; the PR of the job it started still opens. Judged on the
   * settings read under the write lock: a Save in the nervous process never comes between them and the end.
   */
  private holdStanding(queue: number, now: Date): void {
    const grants = this.store.grants;
    if (grants.standing(queue)?.state !== 'approved') return;
    transaction(this.deps.db, () => {
      const s = grants.standing(queue);
      if (s?.state !== 'approved') return;
      const settings = this.deps.settings();
      const past = (until: string | null) => until !== null && until <= now.toISOString();
      const c = this.queueTerms(queue, settings, now);
      const over =
        queue > (settings.queues ?? 0)
          ? this.words.aboveCount
          : past(s.until) || past(c.until)
            ? this.words.grantEnd
            : // Its steps started and the last one ended (that job's push was covered when it ended).
              s.steps !== null && this.stepsDone(s) && !grants.running(queue)
              ? this.words.stepsDone
              : c.runner !== s.runner || c.model !== s.model
                ? this.words.grantChanged
                : null;
      if (over) grants.endStanding(queue, over, now);
    });
  }

  /**
   * F-185-T34, F-268: a batch that needs its start, on a queue with a coverBatch RPC: under the owner's Save it starts
   * with no card; without one that holds the queue waits for it.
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
    // B-447-T06 (owner B-447-T04 "2 B"): an opencode-local queue runs unsandboxed: it asks with its own cards.
    const terms = this.queueTerms(queue, ctx.settings, ctx.now);
    if (terms.runner === 'opencode-local') return this.propose(queue, b, ctx, true);
    const s = this.store.grants.standing(queue);
    // Review of #1888: a run of N steps whose grant started them all is over; only a Save goes on.
    const used = s?.state === 'ended' && this.stepsDone(s);
    const latest = s?.id ?? null;
    if (!this.store.grants.standingLive(s, ctx.now)) {
      if (terms.until !== null && terms.until <= ctx.now.toISOString())
        return waitFor(st, this.words.runEnded, 'run-over');
      // B-441-T07: the queue health names the used-up step limit, not 'other'.
      st.standing = latest;
      st.agent = terms.runner;
      return used
        ? waitFor(st, this.words.jobsUsed, 'approval-limit')
        : waitFor(st, this.words.needsSave, 'needs-save');
    }
    const nodes = await ctx.graph();
    if (!nodes) return waitFor(st, this.words.index, 'index');
    const card = this.card(queue, b, nodes, ctx.settings, ctx.now, undefined, s);
    if (Buffer.byteLength(JSON.stringify(card)) > CARD_MAX_BYTES) return waitFor(st, this.words.tooLarge, 'card-size');
    if (!this.store.grants.propose(queue, b.batch, b.frozen, card.steps, ctx.now))
      return waitFor(st, this.words.card, 'card');
    try {
      await this.deps.coverBatch!({ grant: s.id, request: cardRequest(card, this.deps.language()), card });
    } catch (e) {
      // B-490-T01: the next pass covers the batch again; the nervous side refuses a second cover of a batch it already
      // started.
      if (isBusy(e)) {
        this.store.grants.retry(queue, b.batch, e.message, ctx.now);
        st.grant = this.store.grants.get(queue, b.batch)?.state ?? null;
        return waitFor(st, this.triedAgain(queue, e, ctx.now), 'nerv-busy');
      }
      const reason = this.words.noCard(e instanceof Error ? e.message : String(e));
      this.store.grants.refuse(queue, b.batch, reason, ctx.now);
      st.grant = 'refused';
      return waitFor(st, reason, 'start-failed');
    }
    this.askLater.delete(queue);
    const g = this.store.grants.get(queue, b.batch);
    st.grant = g?.state ?? null;
    if (g?.state === 'approved') return this.advance(queue, b, g, ctx);
  }

  /** F-268: a start that met a busy NERV is tried again at the next pass, then after 2, 4 and at most 5 minutes. */
  private triedAgain(queue: number, e: RpcFault, now: Date): string {
    const times = (this.askLater.get(queue)?.times ?? 0) + 1;
    const wait = this.words.coverLate(e.message);
    // Half a minute less, as a pass comes each minute and never exactly on it.
    const pause = times === 1 ? 0 : Math.min(2 ** (times - 1), 5) * 60_000 - 30_000;
    this.askLater.set(queue, { times, until: now.getTime() + pause, wait });
    return wait;
  }

  /**
   * B-490-T02, F-268: a batch grant NERV itself refused, before this supervisor started, on a call that timed out or
   * that a full process queue never sent: the code before B-490-T01 refused it until a save. It is covered again; once
   * re-proposed it no longer carries that refusal, and this code never writes one, so it is tried again once.
   */
  private oldCoverTimeout(g: QueueGrant): boolean {
    return (
      Boolean(this.deps.coverBatch) &&
      g.decided !== null &&
      g.decided < this.started &&
      /^(no card|nessuna carta): (nervous \S+ timed out after \d+ ms; outcome may be unknown\.|Process queue is full\.)$/.test(
        g.reason ?? '',
      )
    );
  }

  /** B-602: the jobs the queue may still start under its limit; null with no limit. */
  private jobsLeft(queue: number, now: Date): number | null {
    return jobsLeft(this.queueTerms(queue, this.deps.settings(), now), this.store.grants, queue, now);
  }

  /** Review of #1888: every step the grant may start has started. */
  private stepsDone(s: StandingGrant): boolean {
    return s.steps !== null && this.store.grants.stepsUsed(s.id).length >= s.steps;
  }

  /** F-268-T04: a queue or night card from before the owner's Save was the approval approves nothing: it is declined. */
  private async closeOldCards(now: Date): Promise<void> {
    if (!this.deps.cancelCard || !this.keepsApprovals()) return;
    const rows = this.deps.db
      .prepare(
        "SELECT a.id AS id FROM approvals a JOIN actions x ON x.id = a.action_id WHERE a.decision IS NULL AND a.expires > ? AND x.tool IN ('queue.allow', 'queue.allow_night')",
      )
      .all(now.toISOString()) as { id: string }[];
    for (const r of rows)
      await this.deps
        .cancelCard(r.id)
        .catch((e: unknown) =>
          console.error(
            `An old queue card could not be declined; the next pass retries: ${e instanceof Error ? e.message : e}`,
          ),
        );
  }

  /** A receipt of one of the queue's jobs is uncertain: the owner reconciles it before a new card. */
  private uncertain(queue: number): boolean {
    return Boolean(
      this.deps.db
        .prepare(
          "SELECT 1 FROM queue_jobs j JOIN eva_jobs e ON (e.id = 'coding-' || j.job_id OR e.id LIKE 'coding-' || j.job_id || '-l%') WHERE j.queue = ? AND e.state = 'uncertain' LIMIT 1",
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
    /** F-185-T25: the Save it starts under, with no card to read: it bounds the model a tier picks. */
    under?: StandingGrant,
  ): StartBatchCard {
    // F-268-T04: the queue's runner for every step; the one a task file names (an agent writes it) chooses nothing.
    const choice = switchTo
      ? { runner: switchTo, model: switchTo === 'opencode-local' ? (this.deps.localModel() ?? 'default') : 'default' }
      : this.queueTerms(queue, settings, now);
    const covers = (model: string) => !under || coversModel(under, { runner: choice.runner, model });
    const runsOn = batchModels(choice, b.steps, nodes, covers);
    return {
      queue,
      batch: b.batch,
      frozen: b.frozen,
      template: QUEUE_PROMPT,
      brief: jobBrief(b),
      steps: b.steps
        .filter((s) => s.state === 'open')
        .map((s) => {
          const note = this.deps.note(s.step);
          return {
            step: s.step,
            repo: s.step.slice(0, s.step.indexOf(':')),
            ...runsOn(s.step),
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
    if (!nodes) return waitFor(st, this.words.index, 'index');
    const card = this.card(queue, b, nodes, ctx.settings, ctx.now, ctx.switchTo?.runner);
    // The ledger refuses card arguments over 8 KB: say so before claiming, rather than refuse the same card each save.
    if (Buffer.byteLength(JSON.stringify(card)) > CARD_MAX_BYTES) return waitFor(st, this.words.tooLarge, 'card-size');
    // F-268-T04: a Save made since this pass read the settings wins: no card for what the queue was before it.
    const claimed = transaction(this.deps.db, () => {
      const saved = this.deps.settings();
      const terms = (of: typeof ctx.settings) => this.queueTerms(queue, of, ctx.now);
      return queue <= (saved.queues ?? 0) && isDeepStrictEqual(terms(saved), terms(ctx.settings))
        ? { grant: this.store.grants.propose(queue, b.batch, b.frozen, card.steps, ctx.now, ctx.switchTo?.runner) }
        : null;
    });
    if (!claimed) return void (this.again = true);
    const { grant } = claimed;
    if (!grant) return waitFor(st, this.words.card, 'card');
    st.grant = 'proposed';
    const waits = async (id: string) => {
      if (this.store.grants.setApproval(queue, b.batch, grant.round, id)) return this.waitCard(st, this.words.card, id);
      this.again = true;
      await this.deps
        .cancelCard?.(id)
        .catch(() => console.error(`The start card of ${queueName(queue)} from before its Save was not declined.`));
    };
    const local = this.queueTerms(queue, ctx.settings, ctx.now).runner === 'opencode-local';
    // B-581: the card of an earlier try whose answer came late is this batch's card.
    const made = this.lateCard(card, ctx.now);
    if (made) return waits(made);
    try {
      const res = await this.deps.act({
        request: `${ctx.switchTo ? `${ctx.switchTo.why} ` : ''}${own ? `${ownCardNote(this.deps.language())} ` : ''}${cardRequest(card, this.deps.language())}${ctx.switchTo || local ? ` ${ownCardLimits(this.deps.language(), !ctx.switchTo)}` : ''}`,
        tool: 'queue.start_batch',
        args: { ...card },
      });
      if (!res.approvalId) throw new Error(res.reason);
      await waits(res.approvalId);
    } catch (e) {
      // A switch offer (F-221-T02) is refused as before: a new round would ask for the limited runner again.
      if (isBusy(e) && !ctx.switchTo) {
        this.store.grants.retry(queue, b.batch, e.message, ctx.now);
        st.grant = 'interrupted';
        return waitFor(st, this.triedAgain(queue, e, ctx.now), 'nerv-busy');
      }
      const reason = this.words.noCard(e instanceof Error ? e.message : String(e));
      this.store.grants.refuse(queue, b.batch, reason, ctx.now);
      st.grant = 'refused';
      waitFor(st, reason, 'start-failed');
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
      return waitFor(st, this.words.done(b.batch), 'no-work');
    }
    const every = this.store.grants.jobs(queue, b.batch);
    const jobs = every.filter((j) => j.round === g.round);
    const tried = new Set(jobs.map((j) => j.step));
    // F-221-T01 (F-164-T92): an open step whose last job failed is retried, waits for a limit's reset, or stops the
    // queue as Stuck with one inbox message.
    const retry = new Set<string>();
    let left = false;
    const asks = new Map<string, EndedWait>();
    for (const s of open) {
      const mine = jobs.filter((j) => j.step === s.step);
      // B-614: also a job of an earlier round that waits to go on after its usage limit.
      const entry = g.steps.find((e) => e.step === s.step);
      const last = mine.at(-1) ?? (entry && this.store.grants.limitedJob(queue, b.batch, entry));
      // B-582: a job of any round reached its use limit since the step was last opened: the step is left out and the
      // batch goes on without it.
      const spent = every.find((j) => j.step === s.step && j.cause === 'use-limit' && j.ended! >= (s.updated ?? ''));
      // B-640-T01: so is one whose package NERV could not add; opened again since, it starts again.
      const ended =
        last?.state === 'ended'
          ? endedJob(this.deps.db, last, ctx.now, this.deps.language(), this.keepsApprovals())
          : null;
      const missing = ended && 'leave' in ended;
      const reopened = missing && last!.ended! < (s.updated ?? '');
      if (spent || (missing && !reopened)) {
        const note = spent
          ? `${this.failure(spent)[this.deps.language()].reason} (coding/${spent.jobId})`
          : (ended as { leave: string }).leave;
        const nodes = (await ctx.graph()) ?? undefined;
        this.store.progress(queue, s.step, { state: 'skipped', note }, ctx.now, nodes);
        left = true;
        continue;
      }
      if (ended && !missing) {
        asks.set(s.step, ended);
        continue;
      }
      // F-164-T93: a job the queue's Stop stopped: its step went back to Ready and starts again in a fresh session.
      if (reopened || (last?.state === 'failed' && last.stopped && last.cause === 'cancelled')) {
        retry.add(s.step);
        tried.delete(s.step);
        continue;
      }
      // A stop by the owner is never retried. A job whose own session goes on after its limit is waited for until the
      // reset; then the step starts as any other, under all that holds a start, and goes on in that session (B-614).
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
          this.say(line, 'debug', () => {});
        } else
          this.sayOfJob(
            this.words.unreported(queueName(queue), s.step),
            'info',
            () => this.store.current(queue)?.steps.some((e) => e.step === s.step && e.state === 'open') ?? false,
          );
      }
      // A row from before the cause column says a stop only in its reason (`cancelled: …`).
      if (last?.state !== 'failed' || (last.cause ?? last.reason?.split(':')[0]) === 'cancelled') continue;
      if (last.cause === 'session-resume') {
        if (!last.resetAt || Date.parse(last.resetAt) <= ctx.now.getTime()) {
          retry.add(s.step);
          tried.delete(s.step);
          continue;
        }
        ctx.health.until = last.resetAt;
        return waitFor(st, this.words.selfResume(this.at(last.resetAt, ctx.now)), 'limit');
      }
      // F-268-T05: the day's API credit refused the job or cut it short: the step waits for the credit, on no card.
      const creditBack = last.cause === 'day-credit' ? (this.deps.creditBackAt?.() ?? null) : null;
      if (creditBack) {
        ctx.health.until = creditBack;
        return waitFor(st, this.words.dayCredit(this.at(creditBack, ctx.now)), 'credit');
      }
      const reading = this.agyReadingDue(last, ctx.now);
      if (reading) {
        ctx.health.until = reading.until;
        return waitFor(st, reading.unknown ? this.words.usageUnknown : this.words.usageReading, 'usage-unread');
      }
      const failure = this.failure(last);
      const runs = mine.filter((j) => !j.stopped && j.cause !== 'day-credit' && j.cause !== 'git-settings').length;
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
        if (!other) return waitFor(st, this.words.resets(this.at(action.until, ctx.now)), 'limit');
        const over = this.queueTerms(queue, ctx.settings, ctx.now).until; // F-268-T11: then no card is asked
        if (over !== null && over <= ctx.now.toISOString()) return waitFor(st, this.words.runEnded, 'run-over');
        this.store.grants.stuck(queue, b.batch, this.words.resets(this.at(action.until, ctx.now)), ctx.now);
        st.grant = 'refused';
        const why = this.words.switchOffer(queueName(queue), last.runner, other, this.at(action.until, ctx.now));
        return this.propose(queue, b, { ...ctx, switchTo: { runner: other, why } });
      }
      const { reason, fix } = failure[this.deps.language()];
      const why = `${reason} ${fix}`;
      ctx.health.stuck = failure;
      waitFor(st, why, STUCK_CAUSE[failure.cause]);
      // One message, marked on the job row so a restart does not send it again; the grant is refused, so saving the
      // queue count asks for a new start card.
      if (this.store.grants.markNotified(last.jobId, ctx.now)) {
        const w = this.words;
        this.sayOfJob(
          w.stuck(queueName(queue), s.step, why) + (action.logTail ? `\n${w.log}\n${action.logTail}` : ''),
          'important',
          () => this.store.grants.get(queue, b.batch)?.state === 'refused',
        );
      }
      this.store.grants.stuck(queue, b.batch, why, ctx.now);
      st.grant = 'refused';
      return;
    }
    if (left) return this.advance(queue, this.store.current(queue)!, g, ctx);
    const nodes = await ctx.graph();
    if (!nodes) return waitFor(st, this.words.index, 'index');
    // B-445-T01: each open batch step's mark as the graph is now (each pass that reads it), for its skip to be marked from.
    this.store.seeOpen(nodes);
    const repos = this.deps.repos();
    const waits: string[] = [];
    const causes = new Set<QueueCause>();
    const candidates: string[] = [];
    for (const s of open) {
      const entry = g.steps.find((e) => e.step === s.step);
      if (!entry || tried.has(s.step)) continue;
      if (runnerAgent(entry.runner) && repos.includes(entry.repo)) candidates.push(s.step);
      else {
        causes.add('not-set-up');
        const agent = runnerAgent(entry.runner);
        waits.push(agent ? this.words.notRepo(s.step, entry.repo) : this.words.noAdapter(s.step, entry.runner));
      }
    }
    let running = this.beside.running(nodes);
    const batches = new Map(this.store.batches());
    batches.set(queue, candidates);
    // gh runs only for repositories with a free place: nextInQueue skips a held step before it reads its count.
    const openPrs = this.deps.openPrs
      ? new Map(
          [...new Set(candidates.map((c) => c.slice(0, c.indexOf(':'))))]
            .filter((r) => (running.get(r)?.length ?? 0) < (this.deps.jobsPerRepo?.() ?? 1))
            .map((r) => [r, this.deps.openPrs!(r)]),
        )
      : undefined;
    let cards = this.stepHolds(ctx.now);
    const pick = (from: readonly WorkGraphNode[]) =>
      nextInQueue(queue, from, {
        batches,
        held: (n) => this.beside.held(n, running.get(n.repo) ?? [], ctx.now),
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
    // leaves uncertain, or (B-638) that main has as finished, gives way too; its reason shows when nothing else can start.
    let uncertain: { why: string; cause: QueueCause } | null = null;
    if (this.deps.taken) {
      const taken = new Map<string, TakenSteps>();
      const asked = new Set<string>();
      let live = nodes;
      while (next.step && !asked.has(next.step)) {
        const step = next.step;
        const repo = step.slice(0, step.indexOf(':'));
        let unsure: string | null;
        try {
          if (!taken.has(repo)) taken.set(repo, await this.deps.taken(repo));
          unsure = await unsureStart(live, step, taken.get(repo)!, this.words.takenFilesCut, this.deps.language());
        } catch (e) {
          st.waiting = next.waiting;
          const { why, cause } = takenWait(this.words, repo, e);
          return waitFor(st, why, cause);
        }
        if (unsure) {
          uncertain ??= { why: unsure, cause: unreadPr(step, taken.get(repo)!) ? 'in-pr' : 'not-ready' };
          batches.set(
            queue,
            batches.get(queue)!.filter((c) => c !== step),
          );
        }
        asked.add(step);
        live = live.map((n) => (n.id === step ? withTaken(n, taken.get(repo)!) : n));
        // A job may have ended meanwhile: its lock is gone and its work holds the step (locks first, then holds).
        running = this.beside.running(nodes);
        cards = this.stepHolds(ctx.now);
        next = pick(live);
      }
    }
    if (busyGithub && !next.step) {
      st.waiting = waiting;
      this.sayBusy(busyGithub, ctx.now);
      return waitFor(st, busyWait(busyGithub, this.deps.language(), ctx.now, this.deps.timeZone?.()), 'github-busy');
    }
    // F-256-T13: a repair over the limit of the day would hold the batch until tomorrow: the queue lets it go.
    const letGo: Partial<Record<JobWait['cause'], string>> = {
      'repair-day': NEXT_DAY,
      'repair-off': REPAIRS_OFF,
      'repair-held': REPAIR_HELD,
    };
    for (const s of next.skipped) {
      const note = s.wait && letGo[s.wait.cause];
      if (note) this.store.progress(queue, s.step, { state: 'skipped', note }, ctx.now, nodes);
    }
    st.waiting = next.waiting;
    if (uncertain && !next.step) {
      waits.push(uncertain.why);
      causes.add(uncertain.cause);
    }
    if (next.step) {
      const entry = g.steps.find((e) => e.step === next.step)!;
      // F-164-T93: a Pause or Stop stored while this pass read the graph: nothing starts (queue.startStep checks too).
      if (this.store.control(queue)) return;
      if (this.windowHeld(entry.runner, ctx)) return;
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
        waitForNothing(st);
      } else if (reply.state === 'held') {
        // B-516-T05: another queue took the place in the same moment, or (F-239-T02) the files say no: the queue takes
        // its next step, if one can start.
        const { wait } = reply;
        if (wait) {
          const others = running.get(entry.repo) ?? [];
          if (this.beside.tell(next.step, entry.repo, wait, others, ctx.now)) return this.advance(queue, b, g, ctx);
        }
        const why = wait ? jobWaitText(wait, this.deps.language()) : busyText(entry.repo, this.deps.language());
        waitFor(st, why, wait?.cause ?? 'repo-held');
      } else waitFor(st, this.words.failed(reply.reason), 'start-failed');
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
      st.held = heldText(held.on, this.deps.language());
      waitFor(st, st.held, ...held.causes);
      this.heldOn.set(queue, held);
      return;
    }
    const w = this.words;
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
      waits.push(prWaitText(next.prWait, this.deps.language()));
      causes.add('pr-limit');
      this.landOverLimit(queue, next.prWait, ctx.now);
    }
    // B-516-T01: a candidate the queue did not start — an open PR from an earlier job, another agent's claim, or a step
    // no longer ready — names the reason on the River, so an idle queue shows why rather than just "idle".
    const byId = new Map(nodes.map((n) => [n.id, n]));
    // B-604: a step with work left that is blocked says by what.
    const sayBlocked = (step: string): boolean => {
      const block = stepBlock(byId.get(step), (id) => byId.get(id)?.state === 'done');
      if (!block) return false;
      waits.push(w.blocked(step, block.by));
      causes.add(block.by?.kind === 'owner' ? 'owner' : block.by?.kind === 'step' ? 'prerequisite' : 'not-ready');
      return true;
    };
    for (const s of next.skipped) {
      if (s.kind === 'job') {
        const text = jobWaitText(s.wait!, this.deps.language());
        if (!waits.includes(text)) waits.push(text);
        causes.add(s.wait!.cause);
      } else if (s.kind === 'pr') {
        waits.push(w.inPrWait(s.step, s.pr!));
        causes.add('in-pr');
      } else if (s.kind === 'claim') {
        waits.push(w.claimedWait(s.step, s.by));
        causes.add('claimed');
      } else if (s.kind === 'card') {
        const { job, state, approval, away, pr } = s.card!;
        const said = {
          ending: { wait: w.endingWait(s.step, job), cause: 'job-ending' },
          card: { wait: w.jobCardWait(s.step, job), cause: 'card' },
          opening: { wait: w.jobOpeningWait(s.step, job), cause: 'in-pr' },
          failed: { wait: w.failedPrWait(s.step), cause: 'pr-failed' },
          unopened: { wait: w.unopenedWait(s.step), cause: 'pr-unopened' },
          open: { wait: w.openedWait(s.step, pr), cause: 'in-pr' },
        } as const;
        const { wait, cause } = away ? ({ wait: w.otherBaseWait(s.step), cause: 'other-base' } as const) : said[state];
        waits.push(wait);
        causes.add(cause);
        st.approval ??= approval;
      } else if (!sayBlocked(s.step)) {
        waits.push(w.notReadyWait(s.step));
        causes.add('not-ready');
      }
    }
    for (const a of asks.values()) {
      waits.push(a.wait);
      causes.add(a.cause);
      st.approval ??= a.approval;
    }
    if (open.some((s) => tried.has(s.step) && !asks.has(s.step))) {
      waits.push(w.tried);
      causes.add('run-stopped');
    }
    // B-602-T02: a queue that starts nothing always says why.
    if (!waits.length) {
      const left = open.filter((s) => !sayBlocked(s.step));
      // Beside a blocked step a finished one needs nothing: settleOld closes it with the batch.
      const finished = (n: WorkGraphNode | undefined) => !!n && (n.state === 'done' || toVerify(n));
      const rest = left.length < open.length ? left.filter((s) => !finished(byId.get(s.step))) : left;
      if (rest.length) {
        waits.push(w.cannotStart(rest.map((s) => s.step).join(', ')));
        causes.add('not-ready');
      }
    }
    const [first, ...others] = causes;
    if (first) waitFor(st, waits.join('; '), first, ...others);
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
    const known =
      job.cause && job.cause !== 'cancelled' && job.cause !== 'session-resume' && job.cause !== 'package'
        ? job.cause
        : null;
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

  /**
   * B-516-T08: the steps finished work holds. A job that ended moments ago is left to `queue.startStep`: the nervous
   * process writes the job's card, so it refuses the step and by its answer the card is there.
   */
  private stepHolds(now: Date): Map<string, StepHold> {
    const held = [...heldSteps(this.deps.db, now)];
    return new Map(held.filter(([, h]) => h.state !== 'ending' || cardMissing(h, now)));
  }

  /**
   * B-516-T08: what ends the holds no card ends. The nervous process looks at a missing card now; a hold
   * with no PR is looked at at once and then every ten minutes, its branch there and its PR here. A read that fails ends nothing.
   */
  private async checkHolds(now: Date, graph: () => Promise<readonly WorkGraphNode[] | null>): Promise<void> {
    const { db } = this.deps;
    const holds = [...heldSteps(db, now)];
    if (!holds.length) return;
    const read = (h: StepHold) => `${h.job} ${h.since}`;
    const repoOf = (step: string) => step.slice(0, step.indexOf(':'));
    const rests = (step: string) => now.getTime() - (this.prUnread.get(repoOf(step)) ?? 0) < UNREAD_REST_MS;
    const due = ([step, h]: [string, StepHold]) =>
      noPr(h) && !rests(step) && now.getTime() - (this.prRead.get(read(h)) ?? 0) >= NO_PR_EVERY_MS;
    if (holds.some((held) => (cardMissing(held[1], now) && !held[1].away) || due(held)))
      await this.deps.checkHolds?.().catch(() => console.error('The held steps could not be checked.'));
    const pushed = holds.filter(([, h]) => h.state === 'open' || noPr(h));
    if (!pushed.length) return;
    const failedAt = ([, h]: [string, StepHold]) => this.prFailed.get(read(h)) ?? 0;
    pushed.sort((a, b) => failedAt(a) - failedAt(b));
    const done = new Set(((await graph()) ?? []).filter((n) => n.state === 'done').map((n) => n.id));
    // Each read may wait 10 s and the queues wait with it: when GitHub does not answer, the pass asks no more.
    let silent = false;
    for (const [step, h] of pushed) {
      if (done.has(step)) endHold(db, h.job, 'done', now);
      else if (!silent && !rests(step) && (h.state === 'open' || due([step, h])))
        try {
          const end = await this.prOf(step, h);
          this.prRead.set(read(h), now.getTime());
          if (end) endHold(db, h.job, end, now);
        } catch (e) {
          // It answered, with more open PRs than NERV reads: no failure, and this hold is asked again in its own time.
          if (e instanceof TakenUnread && e.cut) this.prRead.set(read(h), now.getTime());
          else {
            this.prUnread.set(repoOf(step), now.getTime());
            this.prFailed.set(read(h), now.getTime());
            silent = true;
          }
        }
    }
  }

  /** What GitHub says of a held step's PR: from there on GitHub holds the step, or a closed PR frees it. */
  private async prOf(step: string, hold: StepHold): Promise<'pr' | 'pr-closed' | null> {
    const repo = step.slice(0, step.indexOf(':'));
    const own = await this.deps.branchPr?.(repo, `coding/${hold.job}`);
    // A PR closed or merged before the hold carried the work of a run before, not this one's.
    if (own && !(own.closed && Date.parse(own.closed) < Date.parse(hold.since)))
      return own.state === 'closed' ? 'pr-closed' : 'pr';
    // A push is refused while another PR has the step (B-516-T02).
    const taken = noPr(hold) ? await this.deps.taken?.(repo) : undefined;
    return taken && shippedSteps([step], taken.prs).has(step) ? 'pr' : null;
  }
}
