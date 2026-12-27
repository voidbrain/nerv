import { codingNoticeLevel, DEFAULT_NOTICE_SETTING, NoticeLevels, type NoticeLevel } from './notice-levels.ts';
import { isDeepStrictEqual } from 'node:util';
import type { ForecastSettings } from './forecast.ts';
import { DEFAULT_QUEUE_RUNNER, queueCap, queueName } from './queue-runs.ts';
import { execFileSync } from 'node:child_process';
import { OutsideAgents } from './outside-agents.ts';
import { QueueStore, type PastQueueBatch, type ServedQueueBatch } from './queue-store.ts';
import { CodingJobHistory, type CodingRun, type CodingRunsQuery } from './coding-job-history.ts';
import type { CodingJobSummary } from './coding-job-output.ts';
import { WeatherForecast } from './weather.ts';
import { OrderDraftStore, PositionsDraftStore, WorkshopViewStore } from './order-draft.ts';
import { StepNoteStore } from './step-notes.ts';
import { ReviewMarkStore } from './review-marks.ts';
import { GapDecisionStore } from './gap-decisions.ts';
import { FindingDecisionStore } from './finding-decisions.ts';
import { SshHostStore } from './ssh-hosts.ts';
import { BaselineStore } from './forecast-baseline.ts';
import { ForecastSettingsStore } from './forecast-settings-store.ts';
import { LiveIndexCache } from './live-index-cache.ts';
import { readWorkshopDoc, type WorkshopDoc } from './workshop-doc.ts';
import { readFeatureMock, type FeatureMockView } from './feature-mock.ts';
import {
  inOtherPr,
  jobWorktreeGitEnv,
  standingPushRefusal,
  type CodingJobAgentRunner,
  type CodingJobPrOpener,
  type PrNaming,
} from './coding-job.ts';
import type { BambuConnectLauncher, SlicerExecFn } from './slicer.ts';
import type { BrowserAdapterDriver } from './browser-control.ts';
import { Watch, type WatchWork } from './watch.ts';
import { STALL_NOTICES_SCHEMA } from './stall-notices.ts';
import {
  DEFAULT_HEALTH_THRESHOLDS,
  HealthSampleStore,
  evaluateHealthWarnings,
  validateHealthThresholds,
  type HealthMetricsSnapshot,
  type HealthThresholds,
} from './health-samples.ts';
import { LinkLoadTracker } from './link-load.ts';
import { EvaJobs, stoppingForUpdate } from './eva-jobs.ts';
import { REFUSED_BEFORE_GATE, RpcFault, SETTING_CHANGED } from './rpc.ts';
import { defaultEvaLimits, type EvaInstanceInfo, type EvaInstancesSnapshot } from './eva-pool.ts';
import {
  exportCoordinatorSnapshot,
  importCoordinatorSnapshotToStandby,
  promoteStandbyDatabase,
  type ExportCoordinatorSnapshotInput,
  type ImportStandbySnapshotInput,
  type PromoteStandbySwapInput,
} from './coordinator-snapshot.ts';
import { relocateCoordinator, type RelocateCoordinatorInput } from './coordinator-relocation.ts';
import {
  appendReplicationBatch,
  applyReplicationBatch,
  type AppendReplicationBatchInput,
  type ApplyReplicationBatchOptions,
  type ReplicationBatch,
} from './coordinator-replication.ts';
import { transaction } from './sqlite-transaction.ts';
import { parseActor, type Actor } from './actor.ts';
import { readCodingJobNotice, settledLine, type CodingJobNotice } from './coding-job-notice.ts';
import { PrThreads } from './pr-threads.ts';
import type { ReviewClass } from './review-class.ts';
import { StoreAlerts } from './store-alerts.ts';
import {
  DeliveryChannels,
  type DeliveryChannel,
  type DeliveryOutcome,
  type DeliveryState,
  type FallbackItem,
} from './delivery-state.ts';
import type { WorkerLease } from './worker-jobs.ts';
import { keepsSharedConfigIn } from './shared-git-config.ts';
import { claudeJobLimitUsd, credentialAges, DEFAULT_API_CREDIT_CAPS, readConfig } from './config.ts';
import { createAgentRunner, type CodingJobAgent } from './coding-agents.ts';
import {
  approveStartBatch,
  onGrantRunner,
  parseStartBatchCard,
  startQueueStep,
  type StartStepParams,
  type StartStepReply,
} from './queue-start.ts';
import {
  changedQueues,
  hasOwnRun,
  parseQueueSet,
  parseQueueSetting,
  queuesSetText,
  queueTerms,
  type QueueSetAction,
  type QueueSetting,
} from './queue-setting.ts';
import type { PrinterConnect } from './printer-lan.ts';
import { ApiCreditSpend, createClaudeSdkRunner, readApiCreditKey, SDK_MODELS } from './claude-sdk-runner.ts';
import { ApiCreditProxy } from './api-credit-proxy.ts';
import { ghPr, Lander } from './lander.ts';
import { parsePrState } from './pr-state.ts';
import { FlakeRerunner, readKnownFlakes } from './flaky-rerun.ts';
import { approvedPushes } from './auto-land.ts';
import {
  ghViewer,
  landFailure,
  landGreenPrs,
  outsideLander,
  readOpenPrList,
  readPrVerdict,
  type LandGreenResult,
} from './queue-land.ts';
import {
  CODING_JOB_TIMEOUT_MS,
  CodingJobs,
  type CodingJobEnd,
  type CodingPrProposal,
  type PackageCard,
  MIN_LEFT_USD,
  NotResumedError,
} from './coding-job-runner.ts';
import { freeGB } from './disk-guard.ts';
import { nearLimit } from './queue-health.ts';
import { DISK_MIN_FREE_GB } from './queue-supervisor.ts';
import { codingContextWindow } from './coding-route-window.ts';
import { repoJobs } from './job-neighbours.ts';
import { ADD_ONLY_FILES, DEFAULT_JOBS_PER_REPO } from './job-rules.ts';
import { laneCardArgs, laneNotice, Lanes, stepSnapshot, type Lane, type LaneStart } from './lanes.ts';
import type { GhRun } from './released-prerequisites.ts';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { GmailClient } from './gmail.ts';
import { GmailTokenSource, readGmailCredentials } from './gmail-auth.ts';
import { UPGRADE_CONTRACT } from './upgrade-contract.ts';
import { claimResume, closeUnrunApprovals, unrunAnswer, type UnrunHost } from './unrun-approval.ts';
import { WorkerJobs } from './worker-jobs.ts';
import { WholeJobHandoffStore } from './whole-job-handoff.ts';
import { InstrumentalityRuns } from './instrumentality-runs.ts';
import { UsageStore } from './model-usage.ts';
import type { HistoryPage } from './history.ts';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LEDGER_SCHEMA, Ledger, type Card, type Decision, type Proposal } from './ledger.ts';
import { cardVersion } from './ledger-approvals.ts';
import { ORCHESTRATION_SCHEMA, OrchestrationStore, upgradeOrchestrationSchema } from './orchestration-store.ts';
import { bindBrowserClick, bindDesktopReplay, builtinTools, type AgencySnapshot } from './executors.ts';
import type { PeerApproval } from './peer-approval.ts';
import { DESKTOP_SERVICE_ONLY, refusingDesktopControl, type DesktopControl } from './desktop-service.ts';
import { MEMORY_SCHEMA, Memory, type Episode } from './memory.ts';
import { INCIDENT_CIRCUITS_SCHEMA, IncidentCircuitStore } from './incident-circuits.ts';
import { createFpvStoreSlice, type FpvStoreSlice, type RegisterBatteryInput } from './packs.ts';
import {
  advanceCoordinatorFence,
  assertActiveCoordinator,
  CoordinatorAuthorityError,
  isActiveCoordinator,
  readCoordinatorFencingState,
} from './coordinator-authority.ts';
import {
  applyCoordinatorLease,
  handleStandbyLeaseRenew,
  rearmSoleCoordinatorLease,
  selfFenceCoordinator,
  type ApplyCoordinatorLeaseInput,
  type HandleStandbyLeaseRenewInput,
} from './coordinator-lease.ts';
import { PromptSampleStore } from './prompt-samples.ts';
import { LISTS_SCHEMA, ListStore } from './lists.ts';
import { DOCUMENTS_SCHEMA, DocumentStore } from './documents.ts';
import { OpenverseClient } from './openverse.ts';
import { PHOTOS_SCHEMA, PhotoStore } from './photos.ts';
import { createCookingStoreSlice, type CookingStoreSlice } from './packs.ts';
import { REGISTRY_SCHEMA, Registry } from './kaji.ts';
import { MILESTONE_SCHEMA } from './milestones.ts';
import { CHRONICLE_EVA_SCHEMA, localDay } from './chronicle.ts';
import { TERMINAL_LAYOUT_SCHEMA } from './terminal-layout.ts';
import { RESUME_INTENT_SCHEMA, ResumeIntentStore } from './resume-intent.ts';
import { openSessionLimits, SessionLimitResumes } from './session-limit-resume.ts';
import { defaultPolicy, type Ballot, type Policy } from './policy.ts';
import type { PushSubscriptionRecord } from './push.ts';
import { addDaysToDayKey, localDayTimeToUtc, type ReminderKind } from './reminder-time.ts';
import { StoreWatch } from './store-watch.ts';
import { StoreReminders } from './store-reminders.ts';
import { failureTracker, FAILURES_FILE, type FailureTracker } from './failure-tracker.ts';
import { codexLimitHit, runnerLastStarts } from './queue-grants.ts';
import { nearWhen } from './dates.ts';
import { parseGoOn, parseGoOnAction, SUBSCRIPTION_NAME, windowUse, type GoOn, type GoOnAction } from './window-hold.ts';
import { recordsWorkUsage, silentSources, workUsageStore, type ApiCreditGrant } from './usage-allowance.ts';
import { allowanceReadings, readAgyUsage } from './agy-usage.ts';
import { AUTH_FAILURES_FILE, authFailures, authFailureSummary, type AuthFailures } from './auth-failures.ts';
import { StorePush } from './store-push.ts';
import { StoreKajiOutbox } from './store-kaji-outbox.ts';
import { StoreInbox, type BriefOptions } from './store-inbox.ts';
import type { Surface, SurfaceAnswer } from '@voidbrain/bricks/contract';
import { INBOX_SURFACES_SCHEMA, InboxSurfaces, inputSurface, type InboxAnswerResult } from './inbox-surfaces.ts';
import {
  StoreSorties,
  type PauseAsk,
  type PausedPrinter,
  type ResumeAsked,
  type RetriedSortie,
} from './store-sorties.ts';
import { pressAction, type JobPress, type JobPressed } from './job-press.ts';
import { attackAlerts } from './attack-alerts.ts';
export { REMINDER_KINDS, normalizeReminderKind, type ReminderKind } from './reminder-time.ts';
export type { PushSubscriptionRecord } from './push.ts';
export type Reminder = {
  id: string;
  title: string;
  due: string;
  kind: ReminderKind;
  end: string | null;
  created: string;
  delivered: string | null;
  cancelled: string | null;
};
export interface ReminderInput {
  kind?: ReminderKind | string | undefined;
  end?: string | null | undefined;
  timeZone?: string | undefined;
  briefAt?: string | undefined;
}
export interface InboxCheckpoint {
  sequence: number;
  id?: string;
}
export interface InboxEntry {
  sequence: number;
  id: string;
  message: string;
  created: string;
  /** B-149: when the owner first saw it in the app; null until then. */
  read_at?: string | null;
  kind: 'reminder' | 'brief' | 'brief_inbox' | 'approval' | 'alert' | 'alert_inbox' | 'coding_job';
  /** `tool`, F-130-T33: in the history only, so that Home names the card; no channel sends it. */
  approval?: { id: string; expires: string; pending: boolean; tool?: string };
  /** F-173-T04: who acted, for a line a coding job wrote. */
  actor?: Actor;
  /** B-450: what a coding job came to, for its Telegram notice. */
  notice?: CodingJobNotice;
  /** F-249-T02: below the owner's notice level: no channel sends it. */
  held?: true;
  /** F-249-T03: also sent in quiet hours. */
  urgent?: true;
  /** F-249-T02: the daily digest, for Telegram only: the Mac app shows no banner for it. */
  digest?: true;
  /** F-004-T11: the input surface of a question for the owner, and the owner's validated answer (null until then). */
  surface?: Surface;
  answer?: SurfaceAnswer | null;
}
export interface InboxPage {
  items: InboxEntry[];
  head: InboxCheckpoint;
  next: InboxCheckpoint;
  reset: boolean;
}
/** What one gated action came to: granted and run (result or error), waiting for the owner (approvalId), or rejected. */
export interface ActResult {
  external?: boolean;
  sortieId: string;
  actionId: string;
  outcome: Ballot['outcome'];
  pattern: Ballot['pattern'];
  reason: string;
  sync: Ballot['sync'];
  /** B-175: why a refusal does not depend on the arguments (isolation), so the planner stops instead of retrying. */
  blocked?: Ballot['blocked'];
  approvalId?: string;
  /** Every card created by one proposal; `approvalId` remains the first card for compatibility. */
  approvalIds?: string[];
  result?: unknown;
  error?: string;
  /** F-089-T06: an executor that answers later; settles once the ledger has recorded its outcome (`settledOutcome`). */
  pending?: Promise<RunOutcome>;
}
/** The owner's decision, and what the approved executor came to (or will: `pending`). */
export interface DecideResult {
  decision: string;
  result?: unknown;
  error?: string;
  /** B-536-T02: approved, but NERV stopped before it ran and its approval was taken back; `error` says so. */
  notRun?: true;
  unknown?: true;
  pending?: Promise<RunOutcome>;
}
/** What a granted executor came to. `unknown` (B-552): it ran and its result was lost, so it may have taken effect. */
export type RunOutcome = { result: unknown } | { error: string; unknown?: true };
/** Waits for an executor that answers later and folds its result or error into the reply (F-089-T06). */
export async function settledOutcome<T extends { pending?: Promise<RunOutcome> }>(
  value: T,
): Promise<Omit<T, 'pending'> & { result?: unknown; error?: string }> {
  if (!value.pending) return value;
  const { pending, ...rest } = value;
  return { ...rest, ...(await pending) };
}
/** Sorties the owner starts directly hold one action and close once it settles. */
const DIGEST_LABEL = 'The daily digest of notices';
/** F-224: the owner's decision, 2026-12-14 ("cards 24h"): NERV's own Open PR card waits a day, not the usual hour. */
const AUTO_PR_CARD_TTL_MS = 24 * 3_600_000;
/** The coding job whose branch an Open PR card pushes. */
const pushedJob = (args: Record<string, unknown>): string => String(args.branch ?? '').replace(/^coding\//, '');
export const OWNER_SOURCE = 'owner';
/** F-169-T02: what comes before the owner's note in a coding job's prompt. */
export const STEP_NOTE = "\n\nThe owner's note on this step (";
/** Sorties Misato plans hold several actions; the coordinator closes them when the loop ends. */
export const MISATO_SOURCE = 'misato';
/** How long the switch to WAL is tried again: as long as the connection's own busy timeout. */
const WAL_WAIT_MS = 5_000;
/** B-444-T12: SQLite answers "database is locked" (5) at once at the switch to WAL, without its busy timeout, when another
 process writes the same new database; the switch is tried again until that process is done. */
function switchToWal(db: DatabaseSync): boolean {
  const end = performance.now() + WAL_WAIT_MS;
  for (;;) {
    try {
      const row = db.prepare('PRAGMA journal_mode=WAL').get() as { journal_mode: string };
      return row.journal_mode.toLowerCase() === 'wal';
    } catch (e) {
      if ((e as { errcode?: number }).errcode !== 5 || performance.now() >= end) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

export class Store {
  readonly db: DatabaseSync;
  /** F-213-T02: the API-credit proxy, started by the first claude-sdk job. */
  private apiCredit: ApiCreditProxy | undefined;
  readonly workerJobs: WorkerJobs;
  readonly wholeJobHandoffs: WholeJobHandoffStore;
  readonly usage: UsageStore;
  readonly instrumentality: InstrumentalityRuns;
  readonly ledger: Ledger;
  readonly watch: Watch;
  readonly memory: Memory;
  readonly deliveryChannels: DeliveryChannels;
  private readonly inboxSurfaces: InboxSurfaces;
  private readonly alertLedger: StoreAlerts;
  readonly circuits: IncidentCircuitStore;
  private readonly noticeLevels: NoticeLevels;
  private readonly fpv: FpvStoreSlice;
  readonly resumeIntents: ResumeIntentStore;
  readonly sessionLimits: SessionLimitResumes;
  readonly lists: ListStore;
  /** F-193-T02: durable orchestration runs; F-193-T03's runner runs them. Nothing calls `recover()` at the service's start yet (F-193.md, 2026-12-21). */
  readonly orchestration: OrchestrationStore;
  readonly documents: DocumentStore;
  readonly photos: PhotoStore;
  /** F-143-T02: web image candidates; T05 wires the search into chat. */
  readonly openverse = new OpenverseClient();
  private readonly cooking: CookingStoreSlice;
  readonly policySource: string;
  pushFetch: typeof fetch = fetch;
  /** F-086-T05: how the Gmail connector reaches Google (tests pass a fake Google; nothing else sets it). */
  gmailFetch: typeof fetch = fetch;
  private gmailTokens?: GmailTokenSource;
  private gmailInjected?: GmailClient;
  /** Tests inject a client here; the service never sets it and reads the owner's private credential instead. */
  set gmail(client: GmailClient | undefined) {
    this.gmailInjected = client;
  }
  /**
   * F-086-T05: the Gmail connector when the owner has connected an account (`nerv gmail connect`), else undefined and
   * every gmail tool answers "Gmail not connected". The private credential is read at each use, so a connect,
   * reconnect or disconnect applies without a restart; access tokens stay in memory.
   */
  get gmail(): GmailClient | undefined {
    if (this.gmailInjected) return this.gmailInjected;
    const home = this.home;
    if (!home) return undefined;
    const credentials = readGmailCredentials(home);
    if (!credentials) return undefined;
    const fetchFn: typeof fetch = (input, init) => this.gmailFetch(input, init);
    this.gmailTokens ??= new GmailTokenSource(() => readGmailCredentials(home), fetchFn, Date.now, this.authFailures());
    const tokens = this.gmailTokens;
    return new GmailClient({ accessToken: () => tokens.accessToken(), scopes: credentials.scopes, fetchFn });
  }
  codingPrOpener?: CodingJobPrOpener;
  /** F-185-T04: tests (and the nervous process under the test runner only) replace the agent here; never the service. */
  codingAgentRunner?: (
    agent: CodingJobAgent,
    model?: string,
    options?: { resume?: string; maxBudgetUsd?: number },
  ) => CodingJobAgentRunner;
  /** F-239-T02: tests put their own GitHub here, asked which files a step's earlier PRs changed. */
  codingGh?: GhRun;
  /** B-614: why no job goes on by itself just now, as for a queue; undefined when one may. Tests put their own here. */
  holdResume = (): string | undefined =>
    this.home && freeGB(this.home) < DISK_MIN_FREE_GB
      ? 'low disk'
      : nearLimit('claude', allowanceReadings(this.home), Date.now())
        ? '90% of a window used'
        : undefined;
  private codingJobsValue?: CodingJobs;
  /** F-216-T08: one row a coding job's run, with what it came to. */
  private codingHistory!: CodingJobHistory;
  /** F-090-T07: headless coding jobs over config.json codingRepos; results land in the inbox. Tests may assign one. */
  get codingJobs(): CodingJobs | undefined {
    if (this.codingJobsValue || !this.home) return this.codingJobsValue;
    const home = this.home;
    this.codingJobsValue = new CodingJobs({
      db: this.db,
      hidesIn: (sortieId, text) => this.ledger.hidesIn(sortieId, text),
      allowlist: () => readConfig(home).codingRepos ?? [],
      dataDir: home,
      jobsPerRepo: () => this.jobsPerRepo(),
      addOnlyFiles: () => readConfig(home).codingAddOnlyFiles ?? ADD_ONLY_FILES,
      ...(this.codingGh ? { neighbourGh: this.codingGh } : {}),
      // F-166-T27: the reader's own store path; the harness tool does the writing.
      ...(recordsWorkUsage() ? { usageStore: () => workUsageStore() } : {}),
      runnerFor: (agent, model, { queue, step, laneId, resume, spentUsd = 0 } = {}) => {
        const lane = laneId ? this.lanes.get(laneId) : undefined;
        if (laneId && !lane) throw new Error(`No lane ${laneId}.`);
        // B-614: a job that goes on after its usage limit has what its runs left of its limit.
        const maxBudgetUsd = claudeJobLimitUsd(readConfig(home).apiCredit) - spentUsd;
        if ((resume || spentUsd) && maxBudgetUsd < MIN_LEFT_USD)
          throw new NotResumedError('its spending limit is used up');
        const goesOn = resume ? { resume } : {};
        const own = this.codingAgentRunner?.(agent, model, { ...goesOn, maxBudgetUsd });
        if (own) return own;
        // F-185-T20, B-437-T01: a queue job's agent reports through `nerv mcp-queue`, this checkout's CLI on this node.
        const queueMcp =
          queue === undefined || step === undefined
            ? undefined
            : {
                command: process.execPath,
                args: [
                  fileURLToPath(new URL('./cli.ts', import.meta.url)),
                  'mcp-queue',
                  '--queue',
                  String(queue),
                  '--step',
                  step,
                  '--home',
                  home,
                ],
              };
        // F-213-T06: the total dollar cap the owner set on this queue's run, if any, in any Run row (as the card shows it).
        const cap = queue === undefined ? undefined : queueCap(this.forecastSettings().get(), Date.now(), queue);
        return agent === 'claude-sdk'
          ? createClaudeSdkRunner({
              credit: (this.apiCredit ??= new ApiCreditProxy({ key: () => readApiCreditKey(home) })),
              caps: readConfig(home).apiCredit ?? DEFAULT_API_CREDIT_CAPS,
              spend: new ApiCreditSpend(this.db),
              today: () => localDay(new Date().toISOString(), readConfig(home).timeZone),
              timeoutMs: CODING_JOB_TIMEOUT_MS,
              ...(model ? { model } : {}),
              ...(lane ? { lane: { id: lane.id, capUsd: lane.capUsd } } : {}),
              ...(queue !== undefined && cap
                ? { queue: { id: queue, capUsd: cap.capUsd, since: new Date(cap.since).toISOString() } }
                : {}),
              ...(queueMcp ? { queueMcp } : {}),
            })
          : createAgentRunner(agent, {
              timeoutMs: CODING_JOB_TIMEOUT_MS,
              maxBudgetUsd,
              ...goesOn,
              ...(model ? { model } : {}),
              ...(queueMcp ? { queueMcp } : {}),
            });
      },
      onEnded: (end) => this.laneJobEnded(end),
      notify: (message, actor, notice, level) => this.addCodingJobNotice(message, actor, notice, level),
      sessionLimits: this.sessionLimits,
      jobLimitUsd: () => claudeJobLimitUsd(readConfig(home).apiCredit),
      holdResume: () => this.holdResume(),
      // F-128-T04: every job is admitted against its route's window: config first, then the reported length.
      contextWindow: (agent, model, signal) => {
        const config = readConfig(home);
        return codingContextWindow(agent, model, {
          ...(config.codingContextWindows ? { configured: config.codingContextWindows } : {}),
          ...(config.models.local ? { ollamaUrl: config.models.local.baseUrl } : {}),
          signal,
        });
      },
      packageAllowlist: () => readConfig(home).codingPackages ?? [],
      // F-185-T04: the nervous process writes a queue job's end, never the supervisor.
      onJobEnd: (runId, state, reason, end, agent) =>
        this.queues().grants.endJob(runId, state, reason, new Date(), end, agent),
      onTakenOver: (jobId) => this.queues().grants.leaveLimited(jobId),
      proposePr: (proposal) => this.proposeCodingPr(proposal),
      requestPackageApproval: (card) => this.proposePackageCard(card),
    });
    return this.codingJobsValue;
  }
  private prThreadsValue?: PrThreads;
  /** F-173-T03: PR threads, their state events and waits (the nervous process runs the one poller). */
  get prThreads(): PrThreads {
    return (this.prThreadsValue ??= new PrThreads(this.db));
  }
  watchPr(url: string, reviewClass?: ReviewClass): void {
    this.prThreads.watch(url, reviewClass);
  }
  /**
   * B-438-T02: a PR NERV opened but could not name in its step's record: kept for the PR poller, which tries again
   * within a minute and tells the owner only if it gives up (F-249: one notice per incident).
   */
  prNotNamed(naming: PrNaming, error: string): void {
    this.prThreads.notNamed(this.prThreads.watch(naming.prUrl), naming, error);
  }
  /** B-511-T01: the PR NERV opened on a queue job's branch names that job's step. */
  jobPrOpened(branch: string, prUrl: string): void {
    const pr = Number(/\/pull\/(\d+)\/?$/.exec(prUrl.trim())?.[1]);
    const jobId = /^coding\/(.+)$/.exec(branch.trim())?.[1];
    if (!jobId || !Number.isSafeInteger(pr) || pr <= 0) return;
    this.queues().jobPr(jobId, pr);
    this.codingHistory.prOpened(jobId, pr, prUrl.trim());
  }
  /** A coding job's inbox line; F-173-T04: with who acted, kept beside it (the inbox shows it in the page's language). */
  addCodingJobNotice(
    message: string,
    actor?: Actor,
    notice?: CodingJobNotice,
    level: NoticeLevel | undefined = notice && codingNoticeLevel(notice),
  ): void {
    transaction(this.db, () => {
      const id = randomUUID();
      this.db
        .prepare(
          "INSERT INTO deliveries(id,reminder_id,kind,message,created,read_at) VALUES(?,NULL,'coding_job',?,?,NULL)",
        )
        .run(id, message, new Date().toISOString());
      if (actor)
        this.db.prepare('INSERT INTO delivery_actors(delivery_id, actor) VALUES(?, ?)').run(id, JSON.stringify(actor));
      if (notice)
        this.db
          .prepare('INSERT INTO delivery_coding_jobs(delivery_id, notice) VALUES(?, ?)')
          .run(id, JSON.stringify(notice));
      this.noticeLevels.mark(id, level);
    });
  }
  private lanesValue?: Lanes;
  /** F-223-T03: the owner's lanes, on this database. */
  get lanes(): Lanes {
    return (this.lanesValue ??= new Lanes(this.db));
  }
  /** F-223-T03: a lane job ended: a success needs completed, the agent's success and a commit on its branch. */
  laneJobEnded(end: CodingJobEnd): void {
    if (!end.laneId || !end.stepId) return;
    const res = end.result;
    if (res?.status === 'not_started') {
      this.lanes.refused(end.laneId, end.repoId, end.stepId, res.testResult.summary);
      this.deliverLaneNotices();
      return;
    }
    let ok = !!res && res.status === 'completed' && res.testResult.passed;
    let why = end.error ?? res?.testResult.summary ?? 'no result';
    if (ok && res && end.startRef) {
      try {
        const n = execFileSync('git', ['rev-list', '--count', `${end.startRef}..HEAD`], {
          cwd: res.worktreePath,
          env: jobWorktreeGitEnv(res.worktreePath),
          encoding: 'utf8',
          stdio: 'pipe',
        }).trim();
        if (Number(n) === 0) [ok, why] = [false, 'no commit on its branch'];
      } catch {
        [ok, why] = [false, 'its commits could not be counted'];
      }
    }
    this.lanes.ended(end.laneId, end.repoId, end.stepId, ok, why);
    this.deliverLaneNotices();
  }
  /**
   * F-223-T10: one inbox message (and so Telegram) per lane that stopped or finished by itself, in the owner's language;
   * during the watch quiet hours it waits for the lane starter's first pass after they end.
   */
  private deliverLaneNotices(now = new Date()): void {
    if (this.watchController.watchIsQuiet(now)) return;
    const language = this.home ? readConfig(this.home).language : 'en';
    for (const lane of this.lanes.unnoticed())
      transaction(this.db, () => {
        if (!this.lanes.claimNotice(lane.id)) return;
        const id = randomUUID();
        this.db
          .prepare(
            "INSERT INTO deliveries(id,reminder_id,kind,message,created,read_at) VALUES(?,NULL,'coding_job',?,?,NULL)",
          )
          .run(id, laneNotice(lane, language), now.toISOString());
        this.noticeLevels.mark(id, lane.state === 'done' ? 'info' : 'important');
      });
  }
  /**
   * F-223-T05: `nerv lane propose`: a pending lane, frozen with its steps' blob hashes on each repository's default
   * branch. Nothing runs until the owner approves its card in Telegram (F-223-T09).
   */
  async createLane(
    input: { refs: string[]; runner?: string; model: string; capUsd?: number; jobs?: number; until?: string },
    now = new Date(),
  ) {
    if (!this.home) throw new Error('Lanes need NERV home.');
    const config = readConfig(this.home);
    const repos = config.codingRepos ?? [];
    const parsed = input.refs.map((ref) => {
      const m = /^([^:\s]+):([A-Z]-\d{3}-T\d{2})$/.exec(ref);
      if (!m) throw new Error(`"${ref}" is not repo:STEP-ID.`);
      return { repo: m[1]!, step: m[2]! };
    });
    const today = localDay(now.toISOString(), config.timeZone);
    const dayEnd = (day: string) => localDayTimeToUtc(day, '23:59', config.timeZone);
    // B-569: in the last minute of the day its 23:59 is past.
    const until = input.until
      ? new Date(input.until)
      : dayEnd(today) > now
        ? dayEnd(today)
        : dayEnd(addDaysToDayKey(today, 1));
    if (Number.isNaN(until.getTime())) throw new Error('until must be a time.');
    const blobs = new Map<string, Record<string, string | null>>();
    for (const repo of new Set(parsed.map((r) => r.repo))) {
      const entry = repos.find((r) => r.id === repo);
      if (!entry) continue; // propose() names the repository that is not allowlisted
      const steps = parsed.filter((r) => r.repo === repo).map((r) => r.step);
      const snap = await stepSnapshot(entry.localPath, entry.defaultBranch, steps, this.home);
      for (const step of steps) blobs.set(`${repo}:${step}`, snap.blobs[step]!);
    }
    const sdk = (input.runner ?? 'claude-sdk') === 'claude-sdk';
    const model =
      sdk && input.model === 'sonnet' ? SDK_MODELS[0] : sdk && input.model === 'haiku' ? SDK_MODELS[1] : input.model;
    const lane = this.lanes.propose(
      {
        refs: parsed.map((r) => ({ ...r, blobs: blobs.get(`${r.repo}:${r.step}`) ?? {} })),
        ...(input.runner !== undefined ? { runner: input.runner } : {}),
        model,
        ...(input.capUsd !== undefined ? { capUsd: input.capUsd } : {}),
        ...(input.jobs !== undefined ? { jobs: input.jobs } : {}),
        until,
      },
      { allowlist: repos.map((r) => r.id), dayUsd: (config.apiCredit ?? DEFAULT_API_CREDIT_CAPS).dayUsd },
      now,
    );
    return { lane, card: laneCardArgs(lane) };
  }
  /** F-223-T06: the starts the lane starter proposes now; a step the jobs of its repository hold back waits. */
  laneStarts() {
    const starts = this.laneNext((repo, step) =>
      this.codingJobs
        ? !!this.codingJobs.neighbours.wait(repo, { job: '', step }, true)
        : repoJobs(this.db, repo).length > 0,
    );
    this.deliverLaneNotices();
    return starts;
  }
  private laneNext(busy: (repo: string, step: string) => boolean): LaneStart[] {
    const receipt = this.db.prepare('SELECT state FROM eva_jobs WHERE id=?');
    return this.lanes.next(
      new Date(),
      busy,
      (jobId) => (receipt.get(`coding-${jobId}`) as { state: string } | undefined)?.state === 'running',
      this.jobsPerRepo(),
      (lane, starting) => this.laneRoom(lane, starting),
    );
  }
  /** F-239-T02: whether a lane's cap and the day's have room for a whole job beside those that run (API credit only). */
  private laneRoom(lane: Lane, starting: number): boolean {
    if (lane.maxJobs !== null) return true;
    const config = this.home ? readConfig(this.home) : undefined;
    const caps = config?.apiCredit ?? DEFAULT_API_CREDIT_CAPS;
    const spend = new ApiCreditSpend(this.db);
    const held = this.db
      .prepare('SELECT COUNT(*) AS n FROM api_credit_spend WHERE lane_id=? AND settled=0 AND holder IS NOT NULL')
      .get(lane.id) as { n: number };
    // A job that has just started has not reserved its money yet.
    const started = lane.refs.filter((r) => r.state === 'started').length;
    const coming = (Math.max(0, started - held.n) + starting) * caps.jobUsd;
    const today = localDay(new Date().toISOString(), config?.timeZone ?? 'UTC');
    return Math.min(lane.capUsd - spend.laneUsed(lane.id), caps.dayUsd - spend.spentOn(today)) - coming >= caps.jobUsd;
  }
  /** F-239-T02: how many coding jobs may run in one repository at once, read from config.json each time. */
  jobsPerRepo(): number {
    return (this.home ? readConfig(this.home).codingJobsPerRepo : undefined) ?? DEFAULT_JOBS_PER_REPO;
  }
  /** F-239-T02: reads what a start of `step` (repo:STEP-ID) is compared with, before `queueStartStep`. */
  async prepareJobStart(step: string): Promise<void> {
    const at = step.indexOf(':');
    await this.codingJobs?.neighbours.prepare(step.slice(0, at), step.slice(at + 1));
  }
  /** F-239-T02: the same for the lanes' next steps, before `laneStarts`. */
  async prepareLaneStarts(): Promise<void> {
    await Promise.all(this.laneNext(() => false).map((s) => this.prepareJobStart(`${s.repoId}:${s.stepId}`)));
  }
  laneList() {
    const spend = new ApiCreditSpend(this.db);
    return this.lanes.list().map((lane) => ({ lane, spentUsd: spend.laneUsed(lane.id) }));
  }
  /**
   * F-224: a finished job's Open PR card, through the same gate as the job view's button; `coding.push_pr` is a card
   * tool, so it always waits for the owner. One live card per job branch, read from the ledger so a follow-up or a
   * restart adds none while one waits or was approved; after a rejected or expired card the next finished run proposes
   * again. Returns the card's approval id, or undefined when the branch already has one.
   */
  proposeCodingPr(proposal: CodingPrProposal): string | undefined {
    const { args } = proposal;
    const proposed = this.db
      .prepare(
        "SELECT 1 FROM actions x JOIN approvals a ON a.action_id=x.id WHERE x.tool='coding.push_pr' AND (a.decision IS NULL OR a.decision='approve') AND json_extract(x.args,'$.branch')=? AND json_extract(x.args,'$.worktreePath')=? AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.action_id=x.id AND g.revoked IS NOT NULL AND g.used IS NULL) LIMIT 1",
      )
      .get(args.branch, args.worktreePath);
    // Re-review of #1888: an approved card whose grant was revoked unused never pushed, so it holds no branch.
    if (proposed) {
      if (proposal.line) this.addCodingJobNotice(...settledLine(proposal.line, 'done'));
      return undefined;
    }
    // Before the sortie opens: on a standby base nothing is left behind.
    this.assertActiveCoordinator();
    // B-447-T01: a push that changes guard or harness files, or whose files cannot be checked, is never approved by a
    // standing approval: the owner's card decides, and names why. Read before the transaction (git, maybe the network),
    // and only when a grant might cover the push at all (B-447-T07: any other proposal makes no git call, no fetch).
    const mayBeCovered = this.pushCover(proposal);
    const refusal = mayBeCovered ? standingPushRefusal(args) : null;
    let askReason: string | undefined;
    // F-185-T34: a queue job's own push under its queue's grant: the same card, approved by that grant at once.
    // Review of #1888: the check and the approval are one write transaction, so a Stop committed by the service either
    // lands before the check (no cover) or waits until the approval is written.
    const covered = transaction(this.db, () => {
      const cover = this.pushCover(proposal);
      if (!cover) return undefined;
      // A grant that began covering after the read above was never checked: the owner's card decides.
      if (!mayBeCovered) return undefined;
      if (refusal) {
        askReason = refusal;
        return undefined;
      }
      // B-450 review: the job's line is kept until its push answers, so a restart or a rejection still writes it.
      if (proposal.line)
        this.db
          .prepare('INSERT OR REPLACE INTO grant_push_lines(job_id, message, actor, notice) VALUES(?, ?, ?, ?)')
          .run(
            proposal.jobId,
            proposal.line.message,
            proposal.line.actor ? JSON.stringify(proposal.line.actor) : null,
            JSON.stringify(proposal.line.notice),
          );
      return { cover, approvalId: this.grantApproved(cover.id, 'coding.push_pr', { ...args }, proposal.jobId) };
    });
    if (!covered) {
      const sortieId = this.ledger.openSortie(
        OWNER_SOURCE,
        `NERV proposes: Open PR for coding job ${proposal.jobId}`,
        'trusted',
      );
      const result = this.runAction(sortieId, {
        tool: 'coding.push_pr',
        stage: 'production',
        args: { ...args },
        approvalTtlMs: AUTO_PR_CARD_TTL_MS,
        ...(askReason ? { askReason } : {}),
      });
      if (result.outcome !== 'approval' || !result.approvalId)
        throw new Error(`the gate answered ${result.outcome}: ${result.reason}`);
      if (proposal.line) this.addCodingJobNotice(...settledLine(proposal.line, 'waiting'), 'debug');
      return result.approvalId;
    }
    this.runGrantPush(covered.approvalId, covered.cover.id, proposal.jobId);
    return covered.approvalId;
  }
  /** F-268-T04: the queue grant that covers a job's push; a stopped queue's asks, a paused one's opens its PR. */
  private pushCover({ jobId, args }: CodingPrProposal) {
    const s = this.queues().grants.pushCover(jobId, args, (repo) => this.codingJobs?.repoPath(repo));
    return s && this.queues().control(s.queue) !== 'stopped' ? s : null;
  }
  /**
   * F-191-T12: the owner's card (coding.followup_job, owner: true) asking the coding job whose PR did not land to fix it.
   * One card waits per job. False when the gate gives none, and it throws for a job that cannot be asked now; nothing
   * runs before the owner approves it.
   */
  proposeFollowupCard(jobId: string, prompt: string): boolean {
    this.assertActiveCoordinator();
    if (!this.codingJobs) return false;
    this.codingJobs.changeable(jobId);
    const waiting = this.db
      .prepare(
        `SELECT 1 FROM approvals p JOIN actions a ON a.id = p.action_id
         WHERE p.decision IS NULL AND p.expires > ? AND a.tool = 'coding.followup_job' AND json_extract(a.args, '$.jobId') = ?`,
      )
      .get(new Date().toISOString(), jobId);
    if (waiting) return true;
    const sortieId = this.ledger.openSortie(OWNER_SOURCE, `NERV asks: follow up coding job ${jobId}`, 'trusted');
    const result = this.runAction(sortieId, {
      tool: 'coding.followup_job',
      stage: 'production',
      args: { jobId, prompt },
    });
    return result.outcome === 'approval' && !!result.approvalId;
  }
  /**
   * F-228-T05: the owner's card for an unknown package a job asked for (a card tool: always the owner's tap, never a
   * grant or a lane). The approval shows in the approvals view and, once approved, installs and restarts the job.
   */
  proposePackageCard(card: PackageCard): string {
    this.assertActiveCoordinator();
    const sortieId = this.ledger.openSortie(
      OWNER_SOURCE,
      `NERV asks: install ${card.name}@${card.version} for coding job ${card.runId}`,
      'trusted',
    );
    const result = this.runAction(sortieId, {
      tool: 'coding.install_package',
      stage: 'production',
      args: { ...card },
      approvalTtlMs: AUTO_PR_CARD_TTL_MS,
    });
    if (result.outcome !== 'approval' || !result.approvalId)
      throw new Error(`the gate answered ${result.outcome}: ${result.reason}`);
    return result.approvalId;
  }
  /**
   * F-185-T34: an action approved by a queue grant: its card is made through the gate (ballot, ledger action, approval)
   * and decided at once with source `grant:<id>`, in the caller's transaction. Review of #1888: never delivered (no inbox
   * entry, never pending for Telegram); the Ledger keeps it. Returns the approval id; its executor has not run yet.
   */
  private grantApproved(grant: string, tool: string, args: Record<string, unknown>, what: string): string {
    const sortieId = this.ledger.openSortie(
      OWNER_SOURCE,
      `NERV ${tool} for ${what} under queue grant ${grant}`,
      'trusted',
    );
    const p = this.ledger.propose(sortieId, { tool, stage: 'production', args, approvalTtlMs: AUTO_PR_CARD_TTL_MS });
    if (p.ballot.outcome !== 'approval' || !p.approvalId)
      throw new Error(`the gate answered ${p.ballot.outcome}: ${p.ballot.reason}`);
    this.ledger.decide(p.approvalId, 'approve', `grant:${grant}`);
    return p.approvalId;
  }
  /**
   * B-436-T03, F-268-T04: false when the queue was stopped, or its grant is of another base: an ended grant still covers
   * the PR of a job it started. A card the owner approved holds.
   */
  queueGrantHolds(approvalId: string | undefined): boolean {
    const row = this.db.prepare('SELECT source FROM approvals WHERE id=?').get(approvalId ?? '') as
      { source: string | null } | undefined;
    if (!row?.source?.startsWith('grant:')) return true;
    const s = this.queues().grants.standingById(row.source.slice('grant:'.length));
    return this.queues().grants.coversPr(s) && this.queues().control(s.queue) !== 'stopped';
  }
  /** B-436-T03: the database is closed or the service that started this process is gone: nothing new starts. */
  stopping(): boolean {
    return !this.db.isOpen || process.connected === false;
  }
  /**
   * B-436-T03: an action that was still in line at a stop, or whose end can no longer be written: the next start runs
   * it, or says what is known of it.
   */
  leftToNextStart(actionId: string): boolean {
    return !this.db.isOpen || (this.stopping() && this.ledger.waits(actionId));
  }
  /** B-436-T03: a push a queue grant approved was running when NERV stopped: its job's line is written, once. */
  tellCutOffGrantPush(actionId: string): void {
    const row = this.db
      .prepare(
        "SELECT x.args FROM actions x JOIN approvals a ON a.action_id = x.id WHERE x.id = ? AND x.tool = 'coding.push_pr' AND a.source LIKE 'grant:%'",
      )
      .get(actionId) as { args: string } | undefined;
    if (!row) return;
    this.settleGrantPush(pushedJob(JSON.parse(row.args) as Record<string, unknown>), 'failed', {
      error:
        'NERV stopped while its PR under a queue grant was being opened, so it may be open or not. Look at the open PRs on GitHub before you open it from the job view.',
    });
  }
  /** F-185-T34: runs a grant-approved push's executor once (push the approved commit, open the PR); a failure is told. */
  private runGrantPush(approvalId: string, grant: string, jobId: string): void {
    const told = (error: string) =>
      this.settleGrantPush(jobId, 'failed', {
        error: `Its PR under a queue grant did not open: ${error.slice(0, 300)}${inOtherPr(error) ? '' : ' Open it from the job view.'}`,
      });
    const opened = (result: unknown) => {
      const prUrl = (result as { prUrl?: unknown } | undefined)?.prUrl;
      this.settleGrantPush(jobId, 'done', typeof prUrl === 'string' ? { prUrl } : undefined);
    };
    const { actionId } = this.db
      .prepare('SELECT action_id AS actionId FROM approvals WHERE id = ?')
      .get(approvalId) as { actionId: string };
    try {
      const out = this.decide(approvalId, 'approve', `grant:${grant}`);
      if (out.pending)
        void out.pending.then(
          (o) => {
            if (this.leftToNextStart(actionId)) return;
            if ('error' in o && o.error) told(o.error);
            else opened('result' in o ? o.result : undefined);
          },
          (e: unknown) => {
            if (!this.leftToNextStart(actionId)) told(e instanceof Error ? e.message : String(e));
          },
        );
      else if (out.error) told(out.error);
      else opened(out.result);
    } catch (e) {
      told(e instanceof Error ? e.message : String(e));
    }
  }
  /**
   * B-450 review: a covered push answered: the job's kept line is written once, with the PR it opened or why not. A
   * push with no kept line (proposed before B-450) is told only when it failed, as before.
   */
  private settleGrantPush(
    jobId: string,
    outcome: 'done' | 'failed',
    detail?: { prUrl?: string; error?: string },
  ): void {
    transaction(this.db, () => {
      const row = this.db.prepare('SELECT message, actor, notice FROM grant_push_lines WHERE job_id = ?').get(jobId) as
        { message: string; actor: string | null; notice: string } | undefined;
      const notice = readCodingJobNotice(row?.notice);
      if (row) this.db.prepare('DELETE FROM grant_push_lines WHERE job_id = ?').run(jobId);
      if (row && notice) {
        const actor = parseActor(row.actor);
        this.addCodingJobNotice(
          ...settledLine({ message: row.message, notice, ...(actor ? { actor } : {}) }, outcome, detail),
        );
      } else if (detail?.error)
        this.addCodingJobNotice(
          `Coding job ${jobId}: ${detail.error[0]!.toLowerCase()}${detail.error.slice(1)}`,
          undefined,
          undefined,
          'info',
        );
    });
  }
  /**
   * F-185-T34, review of #1888: at start, a push a queue grant approved whose executor never ran (the service stopped
   * in between) runs now, once, if its queue grant still holds; otherwise the owner is told once to open it from the
   * job view. Re-review: its single-use ledger grant lives 60 s, so a later start finds it expired: the old action is
   * revoked (the Spear) either way, freeing the branch for a new card, and a push that still holds runs on a fresh
   * grant-approved action with the same arguments.
   */
  resumeGrantPushes(): void {
    const rows = this.db
      .prepare(
        "SELECT a.id, a.source, x.id AS actionId, x.args, x.sortie_id AS sortieId FROM approvals a JOIN actions x ON x.id = a.action_id JOIN grants g ON g.action_id = x.id WHERE x.tool = 'coding.push_pr' AND a.decision = 'approve' AND a.source LIKE 'grant:%' AND g.used IS NULL AND g.revoked IS NULL",
      )
      .all() as { id: string; source: string; actionId: string; args: string; sortieId: string }[];
    for (const r of rows) {
      // B-436-T03: this process still has it in line.
      if (this.ledger.waits(r.actionId)) continue;
      const grant = r.source.slice('grant:'.length);
      const args = this.ledger.argsOf(r.actionId, r.args);
      const jobId = pushedJob(args);
      // Re-review of #1888: the queue grant's check and the new approval are one write transaction, so a Stop committed
      // by the service either lands before the check (no push) or waits until the approval is written.
      const fresh = transaction(this.db, () => {
        const s = this.queues().grants.standingById(grant);
        if (!this.queues().grants.coversPr(s) || this.queues().control(s.queue) === 'stopped') {
          this.settleGrantPush(jobId, 'failed', {
            error:
              'Its PR under a queue grant was approved but not opened before the service stopped, and the queue was stopped or saved on another base. Open it from the job view.',
          });
          // Its single-use grant is revoked, so it is told once and never runs later.
          this.ledger.spear(r.sortieId, 'its queue grant ended before the push ran');
          return null;
        }
        // B-598: what was approved held a secret NERV did not save: what is left of it is not what was approved.
        if (this.ledger.secretLost(r.actionId)) {
          this.settleGrantPush(jobId, 'failed', {
            error:
              'Its PR under a queue grant was approved but not opened before the service stopped, and its text held a secret, which NERV does not save. Open it from the job view.',
          });
          this.ledger.spear(r.sortieId, 'its hidden secret was lost in a restart');
          return null;
        }
        this.ledger.spear(r.sortieId, 'replaced after a restart by a fresh grant-approved push');
        return this.grantApproved(grant, 'coding.push_pr', args, jobId);
      });
      if (fresh) this.runGrantPush(fresh, grant, jobId);
    }
  }
  private unrunHost(): UnrunHost {
    return {
      db: this.db,
      home: this.home,
      ledger: this.ledger,
      lanes: () => this.lanes,
      active: () => this.hasCoordinatorAuthority(),
      workerCard: (approvalId) => !!this.workerJobs.approval(approvalId),
      tell: (message) => void this.addBrief(message, new Date(), undefined, { level: 'important' }),
    };
  }
  private hasCoordinatorAuthority(): boolean {
    return isActiveCoordinator({ db: this.db, ...this.coordinatorIdentity() }).ok;
  }
  /** B-536-T02: due at start and after every loss of the main role: the tick does it once this base is the main one. */
  private unrunDue = true;
  private unrunRetryAt = 0;
  /** B-536-T02: whether `expire` may close a request whose approved action has not run: only once the owner was told. */
  unrunSettled(): boolean {
    return !this.unrunDue && this.hasCoordinatorAuthority();
  }
  /** B-536-T02: approved actions a stop left without their run: each ends as failed and the owner is told, once. */
  closeUnrunApprovals(): void {
    if (!this.hasCoordinatorAuthority()) return;
    closeUnrunApprovals(this.unrunHost());
    this.unrunDue = false;
  }
  /** B-536-T02: Ledger.claimResume, and no late Approve runs an action the resumed request reads as not run. */
  claimResume(sortieId: string) {
    return claimResume(this.unrunHost(), sortieId);
  }
  /** F-090-T10: the newest coding jobs and their live output (the service reads these through the nervous process). */
  codingJobList() {
    return this.codingJobs?.list() ?? [];
  }
  /** F-216-T08: a page of the coding jobs NERV ever ran, newest first. */
  codingRuns(query: CodingRunsQuery) {
    this.codingJobs?.nameOlder();
    const page = this.codingHistory.page(query);
    const jobs = this.codingJobs;
    if (!jobs) return page;
    // What it takes to start a job again goes to that job's page only, word for word as a press would send it.
    const again = (run: CodingRun) => {
      const { retry } = jobs.withRetry(run);
      return retry ? { ...run, retry: this.withStepNote(retry) } : run;
    };
    return {
      ...page,
      ...(page.of ? { startIn: jobs.projects() } : {}),
      runs: page.runs.map((r) => (query.run ? again(jobs.marked(r)) : jobs.marked(r))),
    };
  }
  codingJobOutput(jobId: string, after: number) {
    return this.codingJobs?.output(jobId, after);
  }
  codingJobActions(jobId: string, after: number) {
    return this.codingJobs?.actions(jobId, after);
  }
  set codingJobs(value: CodingJobs | undefined) {
    this.codingJobsValue = value;
  }
  private landerValue?: Lander;
  /** F-191-T07: NERV's lander over config.json codingRepos; every exit reaches the inbox. Tests may assign one. */
  get lander(): Lander | undefined {
    if (this.landerValue || !this.home) return this.landerValue;
    const home = this.home;
    this.landerValue = new Lander({
      db: this.db,
      checkout: (repo) => (readConfig(home).codingRepos ?? []).find((r) => r.id === repo)?.localPath,
      notify: (message, level) => this.addBrief(message, new Date(), undefined, { level }),
      dataDir: home,
      quiet: () => this.watchController.watchIsQuiet(),
      readVerdict: readPrVerdict,
      autoRefusal: (repo, pr, head) => this.autoLandRefusal(repo, pr, head),
      language: () => (readConfig(home).language === 'it' ? 'it' : 'en'),
      proposeFollowup: (jobId, prompt) => this.proposeFollowupCard(jobId, prompt),
    });
    return this.landerValue;
  }
  set lander(value: Lander | undefined) {
    this.landerValue = value;
  }
  bambuLauncher?: BambuConnectLauncher;
  /** F-087-T08: the LAN printer connection for printer.start; tests inject a fake printer. */
  printerConnect?: PrinterConnect;
  /** B-132: overrides how long an executor that answers later may take before it ends as action.failed (tests). */
  executorTimeoutMs?: number;
  /** F-089-T06: the browser driver for browser.click (tests inject one; the default refuses under the test runner). */
  browserDriver?: (port: number) => BrowserAdapterDriver;
  /** F-121-T02: the slicer process runner; tests set a fake slicer. */
  slicerExec?: SlicerExecFn;
  /** F-146-T02: weather.forecast's source (Open-Meteo); tests inject a fake fetch. */
  weather = new WeatherForecast();
  private desktopControl?: DesktopControl;
  /**
   * F-092-T05: the service's nervous process sets the live control; tests inject a fake. Any other process (a CLI
   * `nerv approve`, say) keeps the refusing default: macOS would credit its terminal, not the service's node.
   */
  set desktop(control: DesktopControl | undefined) {
    this.desktopControl = control;
  }
  /** The desktop control for desktop.record and desktop.replay. */
  get desktop(): DesktopControl {
    return (this.desktopControl ??= refusingDesktopControl(DESKTOP_SERVICE_ONLY));
  }
  /** The data home, when known: the schedule tool writes config.json there. */
  readonly home?: string;
  constructor(
    path: string,
    scrolls: { policy: Policy; source: string } = { policy: defaultPolicy, source: 'default' },
    /** B-126-T03: `onStep` hears each start-up step before it runs, with the connection once it is open (the nervous
     child's start-up watch, and tests). */
    options: { home?: string; onStep?: (step: string, db: DatabaseSync | undefined) => void } = {},
  ) {
    const step = (name: string) => options.onStep?.(`database: ${name}`, this.db as DatabaseSync | undefined);
    if (options.home) this.home = options.home;
    if (options.home) keepsSharedConfigIn(options.home);
    step('open the file');
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    // B-126: wait for a briefly held lock from the first statement; busy_timeout below came too late for the reads.
    this.db = new DatabaseSync(path, { timeout: 5000 });
    // B-574: whatever stops the opening closes the file (disposed at the end of this constructor, also after an error).
    let opened = false;
    using _file = {
      [Symbol.dispose]: () => {
        try {
          if (!opened && this.db.isOpen) this.db.close();
        } catch {
          // the error that stopped the opening is the one to say
        }
      },
    };
    let version: { user_version: number };
    step('first reads');
    try {
      version = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    } catch (e) {
      // B-126: a Store that cannot open must not keep the file handle (Windows then cannot remove or reopen the file).
      this.db.close();
      throw e;
    }
    if (version.user_version > UPGRADE_CONTRACT.readerSchema) {
      this.db.close();
      throw new Error('Database schema is newer than this NERV Agency version.');
    }
    if (
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='root_migration_resource'").get() &&
      this.db.prepare('SELECT 1 FROM root_migration_resource').get()
    ) {
      this.db.close();
      throw new Error('Root migration is unresolved; inspect its receipt before starting NERV.');
    }
    if (version.user_version >= 6 && options.home && readConfig(options.home).kaji?.rootBinding !== true) {
      this.db.close();
      throw new Error('Migrated trust requires root-bound peer authentication.');
    }
    // B-126-T03: each start-up statement below commits on its own, and at synchronous=FULL each commit waits for the
    // disk; a loaded Windows runner took over 30 s for them. They are idempotent (IF NOT EXISTS) or their own
    // transaction (a migration), so a lost one reruns at the next start. NORMAL is safe only in WAL mode (outside it a
    // power loss can corrupt the file), so it is set only once the switch to WAL has taken; the switch itself is still
    // reported as part of "first reads". The connection's own setting returns once the Store is open.
    const durability = (this.db.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous;
    const wal = switchToWal(this.db);
    const lowered = durability > 1 && wal;
    if (lowered) this.db.exec('PRAGMA synchronous=NORMAL');
    step('journal mode and core schema');
    // B-288: these create their tables, so they come after the switch to WAL and the lowered durability: before it,
    // each commit went through a rollback journal at FULL, and "first reads" stalled 30 s on a loaded Windows runner.
    this.usage = new UsageStore(this.db);
    this.instrumentality = new InstrumentalityRuns(this.db);
    // B-598-T02: what is written over or deleted leaves no old bytes in the file, where it costs no extra write.
    this.db.exec(`PRAGMA busy_timeout=5000;
      PRAGMA secure_delete=FAST;
      CREATE TABLE IF NOT EXISTS reminders(id TEXT PRIMARY KEY, title TEXT NOT NULL, due TEXT NOT NULL, created TEXT NOT NULL, delivered TEXT, cancelled TEXT);
      CREATE TABLE IF NOT EXISTS reminder_times(reminder_id TEXT PRIMARY KEY REFERENCES reminders(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'at', "end" TEXT);
      CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY, reminder_id TEXT UNIQUE REFERENCES reminders(id), kind TEXT NOT NULL DEFAULT 'reminder', message TEXT NOT NULL, created TEXT NOT NULL, read_at TEXT);
      CREATE INDEX IF NOT EXISTS reminders_due ON reminders(due);
      CREATE INDEX IF NOT EXISTS reminders_pending_due ON reminders(due) WHERE delivered IS NULL AND cancelled IS NULL;
      ${LEDGER_SCHEMA}`);
    this.db.exec(
      'INSERT OR IGNORE INTO reminder_times(reminder_id, kind, "end") SELECT id, \'at\', NULL FROM reminders',
    );
    step('schema migrations');
    // Schema 3: events record the event schema version they were written under (F-024); earlier rows read as version 1.
    // B-444-T12: the look and the ALTER are one write transaction, so a second process cannot add the column between them.
    transaction(this.db, () => {
      if (!(this.db.prepare('PRAGMA table_info(events)').all() as { name: string }[]).some((c) => c.name === 'v'))
        this.db.exec('ALTER TABLE events ADD COLUMN v INTEGER NOT NULL DEFAULT 1');
    });
    // Schema 4: Lilith's facts, their append-only history and the FTS5 index (F-022).
    this.db.exec(MEMORY_SCHEMA);
    this.db.exec(DOCUMENTS_SCHEMA);
    this.db.exec(INCIDENT_CIRCUITS_SCHEMA);
    // The Gehirn registry of bases for the Kaji line (F-036): signed, append-only records; an additive table, no version change.
    this.db.exec(REGISTRY_SCHEMA);
    // F-054-T04, additive: milestones recorded from now on (first online, outages and recoveries, promotions).
    this.db.exec(MILESTONE_SCHEMA);
    this.db.exec(CHRONICLE_EVA_SCHEMA);
    // F-036 slice 3b, additive: actions queued for other bases, and actions other bases asked of this one (by their id, so a
    // resend after a crash returns the first result instead of running twice).
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS kaji_outbox(id TEXT PRIMARY KEY, sortie_id TEXT NOT NULL, base TEXT NOT NULL, tool TEXT NOT NULL, args TEXT NOT NULL, request TEXT NOT NULL, created TEXT NOT NULL, done TEXT, result TEXT);
      CREATE TABLE IF NOT EXISTS kaji_outbox_pilots(id TEXT PRIMARY KEY, pilot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS kaji_outbox_approvals(id TEXT PRIMARY KEY, approval TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS peer_approvals_used(token TEXT PRIMARY KEY, sender TEXT NOT NULL, approval_id TEXT NOT NULL, used TEXT NOT NULL);`,
    );
    // Schema 5: the inbox holds Hyuga's briefs as well as reminders (F-028). The table is rebuilt once, keeping every
    // row's rowid: inbox cursors (Telegram, the menu-bar app) are rowids, so none of them jumps or repeats.
    if (
      !(this.db.prepare('PRAGMA table_info(deliveries)').all() as { name: string }[]).some((c) => c.name === 'kind')
    ) {
      this.db.exec('BEGIN IMMEDIATE');
      try {
        this.db
          .exec(`CREATE TABLE deliveries_v5(id TEXT PRIMARY KEY, reminder_id TEXT UNIQUE REFERENCES reminders(id), kind TEXT NOT NULL DEFAULT 'reminder', message TEXT NOT NULL, created TEXT NOT NULL, read_at TEXT);
          INSERT INTO deliveries_v5(rowid,id,reminder_id,kind,message,created,read_at) SELECT rowid,id,reminder_id,'reminder',message,created,read_at FROM deliveries;
          DROP TABLE deliveries;ALTER TABLE deliveries_v5 RENAME TO deliveries;`);
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    }
    this.db.exec(
      'CREATE INDEX IF NOT EXISTS deliveries_kind_created ON deliveries(kind,created); PRAGMA user_version=' +
        Math.max(5, version.user_version),
    );
    // Additive daily identities preserve the inbox's existing rowids and UUIDs.
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS daily_briefs(day TEXT PRIMARY KEY,delivery_id TEXT NOT NULL UNIQUE REFERENCES deliveries(id))',
    );
    // F-173-T04: who acted for an inbox line, additive beside it so rowids and channel cursors stay as they are.
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS delivery_actors(delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id), actor TEXT NOT NULL)',
    );
    // B-450 review: a finished job's line, kept while its push under a queue grant runs (a restart still writes it).
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS grant_push_lines(job_id TEXT PRIMARY KEY, message TEXT NOT NULL, actor TEXT, notice TEXT NOT NULL)',
    );
    // B-450: what a coding job came to, additive beside its inbox line.
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS delivery_coding_jobs(delivery_id TEXT PRIMARY KEY REFERENCES deliveries(id), notice TEXT NOT NULL)',
    );
    // Approval delivery identities are additive: existing reminder/brief rowids remain channel cursors.
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS approval_deliveries(approval_id TEXT PRIMARY KEY REFERENCES approvals(id),delivery_id TEXT NOT NULL UNIQUE REFERENCES deliveries(id))',
    );
    // F-004-T11, additive: an inbox item's input surface and the owner's validated answer.
    this.db.exec(INBOX_SURFACES_SCHEMA);
    this.inboxSurfaces = new InboxSurfaces(this.db);
    // F-004-T05: Web push subscription storage and VAPID keypair
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS push_subscriptions(endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created TEXT NOT NULL, user_agent TEXT);
       CREATE TABLE IF NOT EXISTS push_vapid(id TEXT PRIMARY KEY, public_key TEXT NOT NULL, private_key TEXT NOT NULL, created TEXT NOT NULL);
       CREATE TABLE IF NOT EXISTS push_last_result(id TEXT PRIMARY KEY, at TEXT NOT NULL, ok INTEGER NOT NULL, status INTEGER NOT NULL, reason TEXT);`,
    );
    // B-170, additive: the paired device that made a subscription (its next one replaces it, a revoke removes it), and
    // when the owner marked a delivered reminder done.
    transaction(this.db, () => {
      if (
        !(this.db.prepare('PRAGMA table_info(push_subscriptions)').all() as { name: string }[]).some(
          (c) => c.name === 'device_id',
        )
      )
        this.db.exec('ALTER TABLE push_subscriptions ADD COLUMN device_id TEXT');
    });
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS reminder_done(reminder_id TEXT PRIMARY KEY REFERENCES reminders(id), at TEXT NOT NULL)',
    );
    // F-124-T01, additive: per-channel delivery state (Telegram, push) of each inbox item.
    this.deliveryChannels = new DeliveryChannels(this.db);
    // F-122-T04: the alert ledger (episodes and reads), created at open so a standby holds the replicated tables.
    this.noticeLevels = new NoticeLevels(
      this.db,
      () => (this.home ? readConfig(this.home).notices?.telegramLevel : undefined) ?? DEFAULT_NOTICE_SETTING,
    );
    this.alertLedger = new StoreAlerts(
      this.db,
      (deliveryId, now) => this.pushController.queuePushFirst(deliveryId, now),
      this.noticeLevels,
    );
    this.db.exec(RESUME_INTENT_SCHEMA);
    this.db.exec(TERMINAL_LAYOUT_SCHEMA);
    openSessionLimits(this.db);
    this.db.exec(LISTS_SCHEMA);
    // F-193-T02, additive: orchestration runs, their pieces and handoffs; no version change.
    upgradeOrchestrationSchema(this.db);
    this.db.exec(ORCHESTRATION_SCHEMA);
    step('feature stores');
    this.ledger = new Ledger(this.db, { policy: scrolls.policy, tools: builtinTools });
    this.ledger.mayStart = (tool) => {
      // The owner can always pause a print. Only his own words start this tool (StoreSorties.pausePrinter).
      if (tool === 'printer.pause' || !stoppingForUpdate(this.db)) return;
      throw new RpcFault(
        REFUSED_BEFORE_GATE,
        this.home && readConfig(this.home).language === 'it'
          ? 'NERV sta per fermarsi per un aggiornamento: non ha fatto né inviato nulla. Riprova tra qualche minuto.'
          : 'NERV is about to stop for an update: nothing was done or sent. Try again in a few minutes.',
      );
    };
    // F-223-T03: the lane question, with the lane's and the day's spend as the runner counts them.
    this.ledger.laneCover = (input) => {
      const caps = (this.home ? readConfig(this.home).apiCredit : undefined) ?? DEFAULT_API_CREDIT_CAPS;
      const spend = new ApiCreditSpend(this.db);
      const today = localDay(new Date().toISOString(), this.home ? readConfig(this.home).timeZone : 'UTC');
      return this.lanes.cover({
        ...input,
        laneUsedUsd: spend.laneUsed(input.laneId),
        perRepo: this.jobsPerRepo(),
        dayLeftUsd: caps.dayUsd - spend.spentOn(today),
        jobUsd: caps.jobUsd,
      });
    };
    this.memory = new Memory(this.db);
    this.circuits = new IncidentCircuitStore(this.db, this.ledger);
    this.resumeIntents = new ResumeIntentStore(this.db);
    this.sessionLimits = new SessionLimitResumes(this.db, this.resumeIntents);
    this.lists = new ListStore(this.db);
    this.orchestration = new OrchestrationStore(this.db);
    this.db.exec(DOCUMENTS_SCHEMA);
    this.documents = new DocumentStore(this.db);
    this.db.exec(PHOTOS_SCHEMA);
    this.photos = new PhotoStore(
      this.db,
      options.home ? join(options.home, 'photos') : path !== ':memory:' ? join(dirname(path), 'photos') : undefined,
    );
    this.fpv = createFpvStoreSlice(this.db, this.remindersController, this.photos, (id) =>
      this.noticeLevels.mark(id, 'info'),
    );
    this.cooking = createCookingStoreSlice(this.db);
    this.watch = new Watch(this.db, this.ledger);
    this.db.exec(STALL_NOTICES_SCHEMA);
    this.policySource = scrolls.source;
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS worker_legacy_outbox(id TEXT PRIMARY KEY,state TEXT NOT NULL,reason TEXT NOT NULL,created TEXT NOT NULL); CREATE TABLE IF NOT EXISTS worker_outbox_cancels(id TEXT PRIMARY KEY,reason TEXT NOT NULL,created TEXT NOT NULL); CREATE TABLE IF NOT EXISTS worker_outbox_attempts(id TEXT PRIMARY KEY,attempted TEXT NOT NULL); CREATE TABLE IF NOT EXISTS worker_outbox_reconciliations(id TEXT NOT NULL,action TEXT NOT NULL,reason TEXT NOT NULL,source TEXT NOT NULL,created TEXT NOT NULL)',
    );
    step('worker jobs');
    try {
      this.workerJobs = transaction(this.db, () => {
        const legacy = !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kaji_runs'").get();
        const jobs = new WorkerJobs(this.db, (raw) => this.kajiOutboxController.legacyWorkerResult(raw));
        if (legacy)
          this.db
            .prepare(
              "INSERT OR IGNORE INTO worker_legacy_outbox SELECT id,'pending','Predates durable worker receipts; verify the destination before replay.',? FROM kaji_outbox WHERE done IS NULL",
            )
            .run(new Date().toISOString());
        return jobs;
      });
      this.wholeJobHandoffs = new WholeJobHandoffStore(this.db);
      // B-444-T11: the nervous child uses these as soon as it starts, so their tables are created here, before the
      // connection waits for the disk on every commit again: created on first use, each cost a disk flush there.
      // One write transaction: a second process opening the same database cannot add a column between look and ALTER.
      transaction(this.db, () => {
        new EvaJobs(this.db);
        this.queues();
        // F-216-T06: after the receipts and queues it reads the older runs from.
        this.codingHistory = new CodingJobHistory(this.db);
        void this.prThreads;
        void this.lander;
        void this.fpv.batteryStorageReminders;
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
    step('pending approvals');
    // Upgrade existing pending cards once; settled/expired cards never become new notifications.
    transaction(this.db, () => {
      const pending = this.db
        .prepare(
          'SELECT id FROM approvals WHERE decision IS NULL AND expires>? AND id NOT IN (SELECT approval_id FROM approval_deliveries)',
        )
        .all(new Date().toISOString()) as { id: string }[];
      for (const approval of pending) this.sortiesController.deliverApproval(approval.id);
    });
    if (lowered) this.db.exec(`PRAGMA synchronous=${durability}`);
    opened = true;
  }
  private readonly watchStarted = new Date();
  private _watchController?: StoreWatch;
  private get watchController(): StoreWatch {
    return (this._watchController ??= new StoreWatch({
      db: this.db,
      home: this.home,
      watch: this.watch,
      watchStarted: this.watchStarted,
      addBrief: (message, now, level) => this.addBrief(message, now, undefined, { level }),
      deliverApproval: (approvalId, now) => this.sortiesController.deliverApproval(approvalId, now),
    }));
  }
  watchContext(sortieId: string): WatchWork | null {
    return this.watchController.watchContext(sortieId);
  }
  watchClaim(): WatchWork | null {
    return this.watchController.watchClaim();
  }
  watchRecover(): number {
    return this.watchController.watchRecover();
  }
  watchPlan(sortieId: string): boolean {
    return this.watchController.watchPlan(sortieId);
  }
  watchFinish(sortieId: string, status: 'done' | 'failed', reply: string, now = new Date()): boolean {
    return this.watchController.watchFinish(sortieId, status, reply, now);
  }
  watchPoll(now = new Date()): number {
    return this.watchController.watchPoll(now);
  }
  toolNotice(sortieId: string, message: string, now = new Date()): boolean {
    return this.watchController.toolNotice(sortieId, message, now);
  }
  /** Same-connection writes plus external SQLite commits, without scanning events or running integrity checks. */
  dashboardRevision(): string {
    const own = this.db.prepare('SELECT total_changes() AS n').get() as { n: number };
    const external = this.db.prepare('PRAGMA data_version').get() as { data_version: number };
    return `${external.data_version}:${own.n}`;
  }
  private _remindersController?: StoreReminders;
  private get remindersController(): StoreReminders {
    return (this._remindersController ??= new StoreReminders({
      db: this.db,
      home: this.home,
      dispatchPushReminders: (reminders) => this.dispatchPushReminders(reminders),
      queuePushFirst: (deliveryId, now) => this.pushController.queuePushFirst(deliveryId, now),
    }));
  }
  reminderDefaults(): { timeZone: string; briefAt: string; language: 'en' | 'it' } {
    return this.remindersController.reminderDefaults();
  }
  add(title: string, due: string, now = new Date(), options: ReminderInput = {}): Reminder & { existing?: true } {
    this.assertActiveCoordinator(now.getTime());
    return this.remindersController.add(title, due, now, options);
  }
  list(): Reminder[] {
    return this.remindersController.list();
  }
  reminderPage(before = 0, limit = 20): HistoryPage<Reminder & { sequence: number }> {
    return this.remindersController.reminderPage(before, limit);
  }
  inboxHistory(before = 0, limit = 20): HistoryPage<InboxEntry> {
    return this.inboxController.inboxHistory(before, limit);
  }
  /** B-149: the owner read this inbox item in the app; the first read is kept. False for an unknown item. */
  inboxRead(id: string): boolean {
    return this.inboxController.markRead(id);
  }
  /**
   * F-004-T11: a question for the owner in the inbox, with one of bricks' five input surfaces; delivered like a brief
   * (its message is the text channels show). A surface that is not an input surface, or fails bricks' schema, is refused.
   */
  addInboxQuestion(message: string, surface: unknown, now = new Date()): { id: string; created: string } {
    const checked = inputSurface(surface);
    return transaction(this.db, () => {
      const delivery = this.addBrief(message, now);
      this.inboxSurfaces.attach(delivery.id, checked);
      return { id: delivery.id, created: delivery.created };
    });
  }
  /** F-004-T11: the owner's answer to an inbox question, checked against its surface; the first answer is kept. */
  inboxAnswer(id: string, answer: unknown, now = new Date()): InboxAnswerResult {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
      return { ok: false, error: 'not-found', reason: 'Not found.' };
    return transaction(this.db, () => this.inboxSurfaces.answer(id, answer, now));
  }
  /** Bounded dashboard facts; counts are SQL aggregates, never a downloaded full inbox. */
  dashboardHistory(since: string) {
    return this.inboxController.dashboardHistory(since);
  }
  pendingReminders(limit = 5): Reminder[] {
    return this.remindersController.pendingReminders(limit);
  }
  /** Undoes a cancellation while the reminder is still in the future and undelivered: the inverse of cancel. */
  restore(id: string): boolean {
    return this.remindersController.restore(id);
  }
  /** Changes the title and/or the time of a reminder that has not fired or been cancelled; undefined when there is none. */
  update(
    id: string,
    patch: { title?: string; due?: string; kind?: ReminderKind | string; end?: string | null },
    now = new Date(),
  ): Reminder | undefined {
    return this.remindersController.update(id, patch, now);
  }
  rescheduleAllDayReminders(briefAt?: string, timeZone?: string): void {
    this.remindersController.rescheduleAllDayReminders(briefAt, timeZone);
  }
  cancel(id: string): boolean {
    return this.remindersController.cancel(id);
  }
  /** B-170: the owner marked a delivered reminder done; false when it is not delivered, cancelled or unknown. */
  reminderDone(id: string): boolean {
    return this.remindersController.done(id);
  }
  get batteries() {
    return this.fpv.batteries;
  }
  get fleet() {
    return this.fpv.fleet;
  }
  get fpvBuilds() {
    return this.fpv.fpvBuilds;
  }
  get batteryStorageReminders() {
    return this.fpv.batteryStorageReminders;
  }
  get pantry() {
    return this.cooking.pantry;
  }
  showList(name: string) {
    return this.lists.show(name);
  }
  toggleListItem(itemId: string) {
    return this.lists.toggleItemById(itemId);
  }
  listsShow(name: string) {
    return this.lists.show(name);
  }
  listsToggle(itemId: string, done?: boolean, now = new Date()) {
    return this.lists.setDoneById(itemId, done, now);
  }
  tick(now = new Date()): number {
    try {
      this.assertActiveCoordinator(now.getTime());
    } catch (e) {
      this.unrunDue = true;
      throw e;
    }
    if (this.unrunDue && now.getTime() >= this.unrunRetryAt) {
      try {
        this.closeUnrunApprovals();
      } catch (e) {
        this.unrunRetryAt = now.getTime() + 30_000;
        console.error(`Approved actions that did not run not closed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    // First: an unreadable config stops the rest of the tick, and the digest is what tells the owner.
    this.noticeDigest(now);
    const count = this.remindersController.tick(now);
    const lang = this.remindersController.reminderDefaults().language;
    this.fpv.tick(now, lang);
    return count;
  }
  /** B-161: failures in a row of push and the daily digest, told through the inbox. */
  private get failures(): FailureTracker | undefined {
    return this.home
      ? failureTracker(
          join(this.home, FAILURES_FILE),
          (message, level) => void this.addBrief(message, new Date(), undefined, { level }),
        )
      : undefined;
  }
  private digestError: string | undefined;
  /** F-249-T02: at the brief's time; with the brief off when quiet hours end, else 08:00. Telegram only, never pushed. */
  private noticeDigest(now: Date): void {
    try {
      const config = this.home ? readConfig(this.home) : undefined;
      const ran = this.noticeLevels.digest(
        {
          at: config?.brief?.at ?? config?.watch?.quietHours?.until ?? '08:00',
          timeZone: config?.timeZone ?? 'Europe/Rome',
          language: config?.language ?? 'en',
          send: (message) => this.addBrief(message, now, undefined, { telegramOnly: true }).id,
        },
        now,
      );
      this.digestError = undefined;
      if (ran) this.failures?.succeeded('digest', DIGEST_LABEL);
    } catch (e) {
      // The tick goes on (expiry, the scheduler's heartbeat); the next one tries again, and the log says it once.
      const why = e instanceof Error ? e.message : String(e);
      if (why !== this.digestError) console.error(`Daily digest failed: ${why}; tried again at every tick.`);
      this.digestError = why;
      try {
        // Kept in the data home, so NERV's nightly restart does not start the day again; Health reads it too.
        this.failures?.failed('digest', now.toISOString(), DIGEST_LABEL, why, {
          inARow: 'for a whole day',
          next: 'NERV keeps trying. The notices are in the inbox.',
          at: now,
          apartMs: 86_400_000,
        });
      } catch (e) {
        console.error(`Daily digest failure not told: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  private _pushController?: StorePush;
  private get pushController(): StorePush {
    return (this._pushController ??= new StorePush({
      db: this.db,
      deliveries: this.deliveryChannels,
      mayPush: (id, now) => !this.watchController.watchIsQuiet(now) || this.noticeLevels.urgent(id),
      getPushFetch: () => this.pushFetch,
      getPushSubject: () => (this.home ? readConfig(this.home).push?.subject : undefined),
      // B-161-T03: push delivery failing twice in a row reaches the owner's inbox once (Telegram delivers it).
      failures: this.failures,
      auth: this.authFailures(),
    }));
  }
  /** F-138-T02: auth failures of the credentials the store uses (push, Gmail), told to the owner through the inbox. */
  private authFailures(): AuthFailures | undefined {
    return this.home
      ? authFailures(
          join(this.home, AUTH_FAILURES_FILE),
          (message) => void this.addBrief(message, new Date(), undefined, { level: 'important' }),
        )
      : undefined;
  }
  getOrGenerateVapidKeys(): { publicKey: string; privateKey: string } {
    return this.pushController.getOrGenerateVapidKeys();
  }
  pushPublicKey(): string {
    return this.pushController.pushPublicKey();
  }
  savePushSubscription(sub: {
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent?: string;
    deviceId?: string;
  }): void {
    this.pushController.savePushSubscription(sub);
  }
  /** B-170: a revoked device gets no more pushes. */
  forgetPushDevice(deviceId: string): number {
    return this.pushController.forgetPushDevice(deviceId);
  }
  deletePushSubscription(endpoint: string): boolean {
    return this.pushController.deletePushSubscription(endpoint);
  }
  listPushSubscriptions(): PushSubscriptionRecord[] {
    return this.pushController.listPushSubscriptions();
  }
  getPushSubscription(endpoint: string): PushSubscriptionRecord | null {
    return this.pushController.getPushSubscription(endpoint);
  }
  /** F-124-T01: records what a channel did with an inbox item (sent, failed, opened); false when there is no such item. */
  recordDelivery(deliveryId: string, channel: DeliveryChannel, outcome: DeliveryOutcome, reason?: string): boolean {
    return this.deliveryChannels.record(deliveryId, channel, outcome, new Date(), reason);
  }
  /** F-004-T09: the phone's receipt for an opened notification; false for an unknown receipt. */
  pushOpened(receipt: string): boolean {
    return this.deliveryChannels.openedByReceipt(receipt);
  }
  /** F-004-T09: claims, once, the reminders queued for the phone that Telegram must now send. */
  pushFallback(deadlineMs: number): FallbackItem[] {
    this.assertActiveCoordinator();
    return this.deliveryChannels
      .claimFallback(deadlineMs)
      .map((i) => ({ ...i, ...(this.noticeLevels.urgent(i.id) ? { urgent: true as const } : {}) }));
  }
  unreadDeliveries(ids: string[]): string[] {
    return this.deliveryChannels.unread(ids);
  }
  /** F-124-T01: every channel's state for one inbox item. */
  deliveryState(deliveryId: string): DeliveryState {
    return this.deliveryChannels.state(deliveryId);
  }
  /** B-134: subscribed devices and the last delivery result, for the Health line. */
  pushHealth() {
    return this.pushController.status();
  }
  async dispatchPushReminders(reminders: Reminder[]): Promise<void> {
    this.assertActiveCoordinator();
    return this.pushController.dispatchPushReminders(reminders);
  }
  private _kajiOutboxController?: StoreKajiOutbox;
  private get kajiOutboxController(): StoreKajiOutbox {
    return (this._kajiOutboxController ??= new StoreKajiOutbox({
      db: this.db,
      ledger: this.ledger,
      workerJobs: this.workerJobs,
      watch: this.watch,
      decideCore: (id, decision, source, options) => this.sortiesController.decideCore(id, decision, source, options),
      verifyWatchOutboxAuthority: (sortieId) => this.watchController.verifyWatchOutboxAuthority(sortieId),
    }));
  }
  queueRemote(
    sortieId: string,
    base: string,
    tool: string,
    args: Record<string, unknown>,
    pilot?: string,
    approval?: PeerApproval,
  ): { id: string } {
    return this.kajiOutboxController.queueRemote(sortieId, base, tool, args, pilot, approval);
  }
  /** Queued actions not settled yet, oldest first: the coordinator sends them (the same id each time). */
  outbox() {
    return this.kajiOutboxController.outbox();
  }
  cancelWorker(
    owner: string,
    id: string,
    reason: string,
    source: 'coordinator' | 'cli',
  ): { status: string; result?: unknown } {
    return this.kajiOutboxController.cancelWorker(owner, id, reason, source);
  }
  cancelWorkerOutbox(id: string, reason: string): void {
    this.kajiOutboxController.cancelWorkerOutbox(id, reason);
  }
  cancelledWorkerOutbox() {
    return this.kajiOutboxController.cancelledWorkerOutbox();
  }
  spear(id: string, reason: string) {
    return this.kajiOutboxController.spear(id, reason);
  }
  attemptWorkerOutbox(id: string): void {
    this.kajiOutboxController.attemptWorkerOutbox(id);
  }
  heldWorkerOutbox(before = Number.MAX_SAFE_INTEGER) {
    return this.kajiOutboxController.heldWorkerOutbox(before);
  }
  reconcileWorkerOutbox(id: string, action: 'retry' | 'abandon', reason: string, confirmedNotRun = false): void {
    this.kajiOutboxController.reconcileWorkerOutbox(id, action, reason, confirmedNotRun);
  }
  /** Marks a sent action done with its result and, the first time only, records what the other base did on the sortie (B-011). */
  outboxDone(id: string, result: unknown, said?: { base: string; text: string }): boolean {
    return this.kajiOutboxController.outboxDone(id, result, said);
  }
  outboxProgress(id: string, result: unknown, said: { base: string; text: string }): boolean {
    return this.kajiOutboxController.outboxProgress(id, result, said);
  }

  private _inboxController?: StoreInbox;
  private get inboxController(): StoreInbox {
    return (this._inboxController ??= new StoreInbox({
      db: this.db,
      ledger: this.ledger,
      watch: this.watch,
      noticeLevels: this.noticeLevels,
      normalizeRow: (row) => this.remindersController.normalizeRow(row),
      watchIsQuiet: (now) => this.watchController.watchIsQuiet(now),
      queuePushFirst: (deliveryId, now) => this.pushController.queuePushFirst(deliveryId, now),
    }));
  }
  inbox() {
    return this.inboxController.inbox();
  }
  /**
   * Hyuga's brief into the inbox (F-028): every channel delivers it from here, once. F-133: a brief queued for the
   * phone is pushed after the caller's transaction commits (the next turn of the event loop); NERV stopping first
   * leaves it to the Telegram fallback at the deadline, as for reminders. `beforeStop` (a notice written just before an
   * update stops NERV) skips push first, so Telegram sends it at once.
   */
  addBrief(
    message: string,
    now = new Date(),
    day?: string,
    options: BriefOptions = {},
  ): { id: string; created: string; existing?: true } {
    const delivery = this.inboxController.addBrief(message, now, day, options);
    if (!delivery.existing && this.deliveryChannels.pushFirst(delivery.id))
      setImmediate(
        () =>
          void this.dispatchPushBriefs([delivery.id]).catch((error: unknown) => {
            // F-133 review: a dispatch that could not run is a failed push, so Telegram sends the brief at once
            // (claimFallback) rather than after the 10-minute deadline.
            const reason = error instanceof Error ? error.message.slice(0, 120) : 'push dispatch failed';
            console.error(`push: brief not pushed (${reason}); Telegram sends it now`);
            try {
              this.deliveryChannels.record(delivery.id, 'push', 'failed', new Date(), reason);
            } catch {
              // closed store: the item waits for the fallback deadline after the restart
            }
          }),
      );
    return delivery;
  }
  /**
   * F-122-T04: one read of an alert producer, diffed against the ledger. New alert items queued for the phone are pushed
   * once the write is committed, as briefs are; a dispatch that cannot run leaves them to the Telegram fallback at once.
   */
  ingestAlerts(instance: string, read: { text: string } | { error: string }, language: 'it' | 'en', now = new Date()) {
    this.assertActiveCoordinator();
    const result = this.alertLedger.ingest(instance, read, language, now);
    const queued = result.delivered.filter((d) => this.deliveryChannels.pushFirst(d.id)).map((d) => d.id);
    if (queued.length)
      setImmediate(
        () =>
          void this.dispatchPushBriefs(queued).catch((error: unknown) => {
            const reason = error instanceof Error ? error.message.slice(0, 120) : 'push dispatch failed';
            for (const id of queued)
              try {
                this.deliveryChannels.record(id, 'push', 'failed', new Date(), reason);
              } catch {
                // closed store: the item waits for the fallback deadline after the restart
              }
          }),
      );
    return result;
  }
  /** F-122-T04: each alert producer's last successful read and current failure. */
  alertReads() {
    return this.alertLedger.reads();
  }
  /** F-133, F-122-T04: pushes brief- and alert-kind inbox items queued for the phone first. */
  async dispatchPushBriefs(deliveryIds: string[]): Promise<void> {
    this.assertActiveCoordinator();
    return this.pushController.dispatchPushBriefs(deliveryIds);
  }
  /** When the latest brief was written, if any: the next brief covers what happened since. */
  lastBrief(): string | null {
    return this.inboxController.lastBrief();
  }
  inboxPage(after = 0, limit = 5, afterId?: string): InboxPage {
    return this.inboxController.inboxPage(after, limit, afterId);
  }
  /** F-249-T03: cards held in quiet hours count their time from when these end; nothing changes outside them. */
  holdApprovals(ids: string[], now = new Date()): void {
    this.assertActiveCoordinator();
    const end = this.watchController.watchQuietEnds(now);
    if (end) this.ledger.holdApprovals(ids, end, now);
  }
  approvals(limit = 5, offset = 0) {
    return this.inboxController.approvals(limit, offset);
  }
  waitingQuestions(now = new Date()) {
    return this.inboxController.waitingQuestions(now);
  }
  /** F-172-T03: attack alerts raised in this process, told to the owner through the inbox. */
  private readonly attackAlert = attackAlerts(
    (message) => void this.addBrief(message, new Date(), undefined, { level: 'urgent' }),
  );
  private _sortiesController?: StoreSorties;
  private get sortiesController(): StoreSorties {
    return (this._sortiesController ??= new StoreSorties({
      store: this,
      db: this.db,
      home: this.home,
      ledger: this.ledger,
      watch: this.watch,
      workerJobs: this.workerJobs,
      instrumentality: this.instrumentality,
      syncWatch: (now) => this.watchController.syncWatch(now),
      watchIsQuiet: (now) => this.watchController.watchIsQuiet(now),
      planted: (detail) => this.attackAlert('planted-instruction', detail),
    }));
  }
  agencyStatus(target?: string, live?: AgencySnapshot) {
    return this.sortiesController.agencyStatus(target, live);
  }
  pendingApprovalIds(ids: string[]) {
    return this.sortiesController.pendingApprovalIds(ids);
  }
  expiredApprovals(since: string) {
    return this.sortiesController.expiredApprovals(since);
  }
  /** The grant ID stays inside the coordinator: callers learn only the outcome. */
  /** Applies the owner's decision; an approval of a tool with an executor runs it once, here, with the grant it issued. */
  assertWorkerAuthority(owner: string, key: string, ownerKey: string): void {
    this.sortiesController.assertWorkerAuthority(owner, key, ownerKey);
  }
  releaseWorker(id: string, reason: string, confirmedStopped: boolean): void {
    this.sortiesController.releaseWorker(id, reason, confirmedStopped);
  }
  decide(
    id: string,
    decision: Decision,
    source = 'api',
    options?: { useSuggestedFix?: boolean; version?: string },
  ): DecideResult {
    // F-011-T08: only the waiting card the owner was shown. Nothing else runs between this and the decision.
    if (options?.version !== undefined) {
      const row = this.db
        .prepare('SELECT id,card,expires FROM approvals WHERE id=? AND decision IS NULL AND expires>?')
        .get(id, new Date().toISOString()) as { id: string; card: string; expires: string } | undefined;
      if (!row || cardVersion({ ...row, card: JSON.parse(row.card) as Card }) !== options.version)
        throw new Error('This card changed, expired or was decided.');
    }
    if (!this.workerJobs.approval(id))
      try {
        this.assertActiveCoordinator();
      } catch (e) {
        if (!(e instanceof CoordinatorAuthorityError)) throw e;
        throw this.sortiesController.refusedHere(id);
      }
    // F-228-T05: a refused package card ends its request and tells the owner; only a card still waiting counts, or one
    // whose approval never ran and is withdrawn here (B-536).
    const packageCard =
      decision === 'reject'
        ? (this.db
            .prepare(
              "SELECT x.args FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=? AND (a.decision IS NULL OR a.decision='approve') AND x.tool='coding.install_package'",
            )
            .get(id) as { args: string } | undefined)
        : undefined;
    const unrun = unrunAnswer(this.db, id);
    // B-536-T02: a taken back package card can still be refused: that ends its request.
    if (unrun && !packageCard) return { decision: 'approve', error: unrun, notRun: true };
    const out = unrun
      ? { decision: this.ledger.withdraw(id, 'reject', source, new Date(), true) ? 'reject' : 'approve' }
      : this.sortiesController.decide(id, decision, source, options);
    if (packageCard && out.decision !== 'approve') {
      const card = JSON.parse(packageCard.args) as PackageCard;
      this.codingJobs?.refusePackage({ runId: card.runId, name: card.name, version: card.version });
    }
    return out;
  }
  authorizeApproved(sortieId: string, actionId: string): { tool: string; args: Record<string, unknown> } {
    return this.sortiesController.authorizeApproved(sortieId, actionId);
  }
  refuseWorkerApproval(id: string, reason: string): { refused: string } {
    return this.sortiesController.refuseWorkerApproval(id, reason);
  }
  /**
   * F-089-T06: what the nervous process does with a proposal before the gate. browser.click is bound to the active
   * tab (its id, origin and page join the arguments the card shows and the grant binds); a refusal here means no card.
   * B-413-T02: that refusal names the active page (its origin or URL) and reaches the planner, so it taints `sortieId`.
   */
  async prepareProposal(proposal: Proposal, sortieId?: string): Promise<Proposal> {
    // F-223-T03: a lane names its start's commit and lane itself; nothing else may set them.
    if (
      proposal.tool === 'coding.start_job' &&
      !proposal.lane &&
      ('laneId' in proposal.args || 'startRef' in proposal.args)
    )
      throw new Error('laneId and startRef are set only by a lane.');
    if (proposal.tool === 'coding.start_job' && proposal.lane && this.home) {
      const repo = (readConfig(this.home).codingRepos ?? []).find((r) => r.id === proposal.args.repoId);
      const stepId = String(proposal.args.stepId ?? '');
      // A lane job's prompt is the step's own, as the owner approved it: the owner's note on the step is not added.
      if (repo && /^[A-Z]-\d{3}-T\d{2}$/.test(stepId)) {
        const snap = await stepSnapshot(repo.localPath, repo.defaultBranch, [stepId], this.home);
        return {
          ...proposal,
          args: { ...proposal.args, laneId: proposal.lane, startRef: snap.commit },
          laneSnapshot: { commit: snap.commit, blobs: snap.blobs[stepId]! },
        };
      }
      return proposal;
    }
    // F-223-T03: one approval card per lane, with exactly the lane's own arguments.
    if (proposal.tool === 'lane.approve') {
      const lane = this.lanes.get(String(proposal.args.laneId ?? ''));
      if (!lane || JSON.stringify(laneCardArgs(lane)) !== JSON.stringify(proposal.args))
        throw new Error('A lane card shows exactly a pending lane.');
      this.lanes.claimCard(lane.id);
      return proposal;
    }
    // B-200: a coding job only for an allowlisted repository, refused before its card rather than after the approval.
    if (proposal.tool === 'coding.start_job' && this.home) {
      const repoId = String(proposal.args.repoId ?? '');
      if (!(readConfig(this.home).codingRepos ?? []).some((r) => r.id === repoId))
        throw new Error(
          `Repository "${repoId}" is not in codingRepos in config.json, so no coding job can start there: add it to codingRepos first.`,
        );
    }
    // F-169-T02: the owner's note on the step goes into the job's prompt, so the card shows it before the approval.
    if (proposal.tool === 'coding.start_job') return { ...proposal, args: this.withStepNote(proposal.args) };
    if (proposal.tool === 'desktop.replay') return { ...proposal, args: { ...bindDesktopReplay(this, proposal.args) } };
    if (proposal.tool !== 'browser.click') return proposal;
    try {
      return { ...proposal, args: { ...(await bindBrowserClick(this, proposal.args)) } };
    } catch (e) {
      if (sortieId) this.ledger.intake(sortieId, 'tool:browser.click', 'tainted');
      throw e;
    }
  }
  /** What a coding job starts with: its prompt, with the owner's note on its step as it is now. */
  private withStepNote<T extends { repoId?: unknown; stepId?: unknown; prompt?: unknown }>(args: T): T {
    if (typeof args.stepId !== 'string' || typeof args.prompt !== 'string') return args;
    const ref = `${String(args.repoId ?? '')}:${args.stepId}`;
    const note = this.stepNotes()
      .list()
      .find((n) => n.ref === ref);
    if (!note) return args;
    // F-216-T11: a job tried again brings the note it was started with.
    const [prompt] = args.prompt.split(STEP_NOTE);
    return { ...args, prompt: `${prompt}${STEP_NOTE}${note.updated.slice(0, 10)}): ${note.text}` };
  }
  /** F-216-T11: the owner's own press on a coding job, without a card (StoreSorties.pressJob). */
  async pressJob({ press, from, ...ask }: JobPress): Promise<JobPressed> {
    this.assertActiveCoordinator();
    const action = pressAction(ask, (run) => this.codingJobs?.startedWith(run));
    const proposal = await this.prepareProposal({ ...action, stage: 'production' });
    return this.sortiesController.pressJob(proposal, press, from);
  }
  /** B-497-T08, B-613: the slice a print start names (StoreSorties.slicedStart). */
  slicedStart(tool: string, args: Record<string, unknown>): ReturnType<StoreSorties['slicedStart']> {
    return this.sortiesController.slicedStart(tool, args);
  }
  /** F-087-T16: pauses the print on the owner's own words, without a card (StoreSorties.pausePrinter). */
  async pausePrinter(ask: PauseAsk): Promise<PausedPrinter> {
    if (ask.from === undefined)
      try {
        this.assertActiveCoordinator();
      } catch {
        const refused = { sortieId: '', actionId: '', outcome: 'reject', refused: 'standby' } as const;
        return { ...refused, reason: 'This base is not the active coordinator.' };
      }
    return this.sortiesController.pausePrinter(ask);
  }
  /** F-087-T16: the owner's card to resume the print, from his own words (StoreSorties.resumePrinter). */
  async resumePrinter(ask: Parameters<StoreSorties['resumePrinter']>[0]): Promise<ResumeAsked> {
    this.assertActiveCoordinator();
    return this.sortiesController.resumePrinter(ask);
  }
  /** One owner action through the gate (F-017): ballot, then on a grant the executor runs at once; otherwise it waits for the owner or stops. */
  runAction(
    sortieId: string,
    proposal: Proposal,
    worker?: WorkerLease,
    agency?: AgencySnapshot,
    agenda?: unknown,
    /** F-121-T09: the main base's approval sent with a worker item (src/peer-approval.ts). */
    peerApproval?: PeerApproval,
  ): ActResult {
    if (!worker) this.assertActiveCoordinator();
    return this.sortiesController.runAction(sortieId, proposal, worker, agency, agenda, peerApproval);
  }
  /**
   * Scheduler tick: stands down approvals past their TTL, then closes the sorties nothing will finish any more (B-026):
   * an owner action or a proposal whose every card is decided (an expired card included). Misato's sorties resume
   * instead. The first tick also closes those left open by an earlier version.
   */
  expire(now = new Date()): number {
    return this.sortiesController.expire(now);
  }
  events(sortieId: string, after = 0, limit = 50) {
    return this.sortiesController.events(sortieId, after, limit);
  }
  openEventCursors() {
    return this.sortiesController.openEventCursors();
  }
  sorties(limit = 20, before?: string, q?: string) {
    return this.sortiesController.sorties(limit, before, q);
  }
  sortie(id: string) {
    return this.sortiesController.sortie(id);
  }
  /** F-257-T01: sends a failed sortie's action again, through the same checks as any action; null for an unknown ID. */
  async retrySortie(id: string): Promise<RetriedSortie | null> {
    this.assertActiveCoordinator();
    const failed = this.sortiesController.failedAction(id);
    if (!failed) return null;
    const { tool, args } = failed;
    return this.sortiesController.retry(id, await this.prepareProposal({ tool, args, stage: 'production' }));
  }
  closedSince(since: string) {
    return this.sortiesController.closedSince(since);
  }
  timingSummary(since: string) {
    return this.sortiesController.timingSummary(since);
  }
  /** F-021: what an external tool returned, recorded on its action like a built-in tool's result. */
  finishedExternal(
    sortieId: string,
    actionId: string,
    tool: string,
    outcome: { text: string } | { error: string; unknown?: true },
    durationMs?: number,
  ) {
    return this.sortiesController.finishedExternal(sortieId, actionId, tool, outcome, durationMs);
  }
  unmatched(domain: string, since: string) {
    return this.sortiesController.unmatched(domain, since);
  }
  shadowVote(
    sortieId: string,
    actionId: string,
    vote: { seat: string; vote: 'approve' | 'reject' | 'abstain'; reason: string; confidence?: number },
  ) {
    return this.sortiesController.shadowVote(sortieId, actionId, vote);
  }
  explain(ref: string) {
    return this.sortiesController.explain(ref);
  }
  /** The scheduled outcome and episode checkpoint commit together, or neither does. */
  saveEpisode(value: Omit<Episode, 'id' | 'created'> & { runId?: string }): Episode {
    const { runId, ...episode } = value;
    const now = new Date();
    return this.memory.saveEpisode(
      episode,
      now,
      runId
        ? () => {
            if (
              !this.instrumentality.finish(
                runId,
                episode.exchanges ? 'completed' : 'skipped',
                episode.exchanges ? null : 'no-exchanges',
                now.toISOString(),
              )
            )
              throw new Error('Stale consolidation claim.');
          }
        : undefined,
    );
  }
  health() {
    return { integrityCheck: 'not-run', instrumentality: this.instrumentality.latest() };
  }
  batteryCards() {
    return this.fpv.batteryCards();
  }
  registerBattery(input: RegisterBatteryInput) {
    return this.fpv.registerBattery(input);
  }
  doctor() {
    return {
      ...(this.home
        ? {
            credentials: credentialAges(this.home),
            credentialFailures: authFailureSummary(join(this.home, AUTH_FAILURES_FILE)),
          }
        : {}),
      ...this.coordinatorDoctor(),
      instrumentality: this.instrumentality.latest(),
      database: this.db.prepare('PRAGMA quick_check').get(),
      schema: this.db.prepare('PRAGMA user_version').get(),
      push: this.pushHealth(),
      pending: this.db
        .prepare('SELECT count(*) AS count FROM reminders WHERE delivered IS NULL AND cancelled IS NULL')
        .get(),
      policy: { source: this.policySource, ...this.ledger.policy },
      promptSizes: new PromptSampleStore(this.db).summarizeLastDay(),
      // B-439-T06: a provider that ran jobs while its newest usage reading is over a day old, and the command to fix.
      usageSources: this.silentUsageSources(),
      ...(this.fpv.fleetError ? { fleet: { error: this.fpv.fleetError } } : {}),
    };
  }
  private silentUsageSources() {
    return silentSources(allowanceReadings(this.home), this.runnerLastStarts(), Date.now());
  }
  /** F-188-T01: this base's coordinator epoch and fence and the newest epoch in the registry, where a state exists. */
  private coordinatorDoctor() {
    const state = readCoordinatorFencingState(this.db);
    if (!state) return {};
    return {
      coordinator: {
        epoch: state.coordinatorEpoch,
        fence: state.coordinatorFence,
        mode: state.replicationMode,
        newestSeenEpoch: this.coordinatorIdentity().maxSeenCoordinatorEpoch ?? 0,
      },
    };
  }
  /**
   * F-092-T05: doctor as the service reports it, with the desktop control state of the service's own process (the
   * one macOS attributes Accessibility to). The CLI's local doctor leaves it out and shows the service's answer.
   */
  serviceDoctor() {
    return { ...this.doctor(), desktopControl: this.desktop.status() };
  }
  exportCoordinatorSnapshot(input: Omit<ExportCoordinatorSnapshotInput, 'db'>) {
    return exportCoordinatorSnapshot({ ...input, db: this.db });
  }
  importStandbySnapshot(input: Omit<ImportStandbySnapshotInput, 'standbyDb'>) {
    return importCoordinatorSnapshotToStandby({ ...input, standbyDb: this.db });
  }
  static promoteStandby(input: PromoteStandbySwapInput) {
    return promoteStandbyDatabase(input);
  }
  /** Owner-initiated relocation (F-016-T07): readiness check, promotion swap, quarantine and lease. */
  static relocateCoordinator(input: RelocateCoordinatorInput) {
    return relocateCoordinator(input);
  }
  appendReplicationBatch(input: AppendReplicationBatchInput) {
    return appendReplicationBatch(this.db, input);
  }
  applyStandbyReplicationBatch(batch: ReplicationBatch, options: ApplyReplicationBatchOptions) {
    return applyReplicationBatch(this.db, batch, options);
  }
  coordinatorFencingState() {
    return readCoordinatorFencingState(this.db);
  }
  assertActiveCoordinator(nowMs = Date.now()) {
    return assertActiveCoordinator({ db: this.db, nowMs, ...this.coordinatorIdentity() });
  }
  private identityCache?: {
    key: string;
    value: { baseId?: string; mainBaseId?: string; maxSeenCoordinatorEpoch: number };
  };
  /**
   * F-016-T16: this base, the main base and the newest coordinator epoch from the verified registry, for the
   * authority check. Only where a coordinator state exists: a legacy single host keeps today's behaviour.
   * Recomputed when the registry changes (records are verified on read).
   */
  private coordinatorIdentity(): { baseId?: string; mainBaseId?: string; maxSeenCoordinatorEpoch?: number } {
    if (!this.home || !readCoordinatorFencingState(this.db)) return {};
    const { n, s } = this.db.prepare('SELECT count(*) AS n, max(serial) AS s FROM registry').get() as {
      n: number;
      s: number | null;
    };
    const key = `${n}:${s ?? 0}`;
    if (this.identityCache?.key !== key) {
      const config = readConfig(this.home);
      const registry = new Registry(this.db, config.kaji?.root);
      const mainBaseId = registry.main();
      this.identityCache = {
        key,
        value: {
          baseId: config.base.id,
          ...(mainBaseId ? { mainBaseId } : {}),
          maxSeenCoordinatorEpoch: registry.mainEpoch(),
        },
      };
    }
    return this.identityCache.value;
  }
  advanceCoordinatorFence(expectedEpoch?: number, nowMs = Date.now()) {
    return advanceCoordinatorFence(this.db, expectedEpoch, nowMs);
  }
  handleStandbyLeaseRenew(input: HandleStandbyLeaseRenewInput) {
    return handleStandbyLeaseRenew(this.db, input);
  }
  applyCoordinatorLease(input: ApplyCoordinatorLeaseInput) {
    return applyCoordinatorLease(this.db, input);
  }
  selfFenceCoordinator() {
    return selfFenceCoordinator(this.db);
  }
  rearmSoleCoordinatorLease(input: {
    coordinatorEpoch: number;
    hasEnrolledStandby: boolean;
    confirmSoleCoordinator: boolean;
    nowMs?: number;
    nowMonoNs?: bigint;
  }) {
    return rearmSoleCoordinatorLease(this.db, input);
  }
  evaInstances(): EvaInstancesSnapshot {
    const jobs = new EvaJobs(this.db)
      .list(50)
      .filter(
        (r): r is typeof r & { state: 'running' | 'uncertain' } => r.state === 'running' || r.state === 'uncertain',
      )
      .map((r): EvaInstanceInfo => ({
        jobId: r.id,
        evaClass: 'eva-03',
        pilot: null,
        state: r.state,
        sortieId: r.sortieId,
        started: r.started,
      }));
    return {
      machines: [
        {
          machineId: 'local',
          machineName: 'this machine',
          self: true,
          online: true,
          reported: true,
          limits: defaultEvaLimits(),
          instances: jobs,
        },
      ],
    };
  }
  readonly linkLoad = new LinkLoadTracker();
  private healthThresholds: HealthThresholds = { ...DEFAULT_HEALTH_THRESHOLDS };
  healthMetrics(): HealthMetricsSnapshot {
    const recentSamples = new HealthSampleStore(this.db).list(60);
    const latestSample = recentSamples[0] ?? null;
    const links = this.linkLoad.snapshot();
    const warnings = evaluateHealthWarnings(latestSample, links, this.healthThresholds);
    return {
      latestSample,
      recentSamples,
      links,
      thresholds: this.healthThresholds,
      warnings,
    };
  }
  setHealthThresholds(thresholds: unknown): HealthThresholds {
    this.healthThresholds = validateHealthThresholds(thresholds);
    return this.healthThresholds;
  }
  private workshopViewStore?: WorkshopViewStore;
  /** F-164: the Workshop's view settings, in this database. */
  workshopViews(): WorkshopViewStore {
    this.workshopViewStore ??= new WorkshopViewStore(this.db);
    return this.workshopViewStore;
  }
  private sshHostStore?: SshHostStore;
  /** F-174-T24: the saved SSH hosts, in this database. */
  sshHosts(): SshHostStore {
    this.sshHostStore ??= new SshHostStore(this.db);
    return this.sshHostStore;
  }
  private outsideAgentStore?: OutsideAgents;
  /** B-368-T04: the agents outside NERV that registered themselves, in this database. */
  outsideAgents(): OutsideAgents {
    this.outsideAgentStore ??= new OutsideAgents(this.db);
    return this.outsideAgentStore;
  }
  private queueStore?: QueueStore;
  /** F-185-T01: each queue's closed batch, in this database. */
  queues(): QueueStore {
    this.queueStore ??= new QueueStore(this.db, () => this.baseId());
    return this.queueStore;
  }
  /** F-268-T03: this base's id; null where none is configured (a test's bare store). */
  private baseId(): string | null {
    return this.home ? readConfig(this.home).base.id : null;
  }
  /** B-499: the clock a Save checks the run's end against: the real time; tests pin the supervisor's. */
  queueNow: () => Date = () => new Date();
  /** F-185-T04: the number of queues that run: the saved Queues in parallel; none saved, none run. */
  private queueCount(): number {
    return this.forecastSettings().get().queues ?? 0;
  }
  /** F-185-T04: the queue.start_batch executor: approves the batch's grant proposed with this card, re-checked. */
  queueStartBatch(args: Record<string, unknown>, approvalId: string | undefined) {
    return approveStartBatch(
      { grants: this.queues().grants, queues: this.queues(), count: this.queueCount() },
      args,
      approvalId,
    );
  }
  /** F-268-T03: the queue.set executor: the owner's Save of a queue, as the queue's grant. */
  queueSet(args: Record<string, unknown>, approvalId: string | undefined) {
    const set = parseQueueSet(args);
    if (!approvalId || set.queue > this.queueCount())
      throw new Error(`${queueName(set.queue)} is not on: not approved.`);
    this.queues().grants.setStanding(set, approvalId, this.queueNow());
    return { queue: set.queue, approved: true };
  }
  /**
   * F-268-T03: the nervous RPC queue.saveSetting: the owner's Save of the queues, from a page or phone session (`by`, set
   * by the server). In one transaction it stores the setting and approves each queue that changed, or whose Save he
   * pressed, through the gate with source `owner-setting:<by>`. A page that read the queues before they changed saves
   * nothing, nor does a press on a queue approved, or given another agent, since its line was drawn (B-604). One message
   * names what is newly approved; it asks nothing.
   */
  saveQueueSetting(
    input: QueueSetting,
    by: 'page' | 'phone',
  ): { settings: Partial<ForecastSettings>; approved: number[] } {
    const { queues, runs, seen, save } = parseQueueSetting(input);
    const now = this.queueNow();
    return transaction(this.db, () => {
      this.assertActiveCoordinator();
      const store = this.forecastSettings();
      const before = store.get();
      if (!isDeepStrictEqual([before.queues, before.runs], [seen.queues, seen.runs]))
        throw new RpcFault(SETTING_CHANGED, 'The queues changed since this page read them: nothing was saved.');
      if (save.some((s) => (this.queues().grants.standing(s.queue)?.id ?? null) !== s.grant))
        throw new RpcFault(SETTING_CHANGED, 'A queue was saved since this page showed it: nothing was saved.');
      const settings = store.save({ ...before, queues, runs });
      const config = this.home ? readConfig(this.home) : undefined;
      const credit = config?.apiCredit ?? DEFAULT_API_CREDIT_CAPS;
      const grants = this.queues().grants;
      const set: QueueSetAction[] = [];
      const touched = new Set([...changedQueues(before, settings, now), ...save.map((s) => s.queue)]);
      const terms = (of: Partial<ForecastSettings>, queue: number) =>
        queueTerms(of, queue, now, config?.queueRunner ?? DEFAULT_QUEUE_RUNNER, config?.models?.local?.model);
      // B-604-T02: config queueRunner may have changed since the line was drawn. The throw undoes the settings above.
      if (save.some((s) => terms(settings, s.queue).runner !== s.agent))
        throw new RpcFault(SETTING_CHANGED, "A queue's agent changed since this page showed it: nothing was saved.");
      const ended = 'the owner saved the queue again';
      // F-268-T04: a batch on a card of its own ends with it, and its card still waiting is declined.
      const endOwnBatch = (queue: number) => {
        for (const card of grants.endOwnBatch(queue, ended, now)) this.decide(card, 'reject', `owner-setting:${by}`);
      };
      for (let queue = 1; queue <= 8; queue++) {
        if (queue <= queues && !touched.has(queue)) continue;
        const t = terms(settings, queue);
        const was = terms(before, queue);
        // An earlier Save's permission never outlives this one: off, past its end, or (B-447-T06) on an unsandboxed
        // agent, which asks with its own cards.
        const off = queue > queues || (t.until !== null && t.until <= now.toISOString());
        if (off || was.runner !== t.runner) grants.clearGoOn(queue);
        if (off || t.runner === 'opencode-local') {
          grants.endStanding(queue, ended, now);
          // B-602-T03: a Save starts the run of a queue on opencode-local: its limit counts from here, and a batch card
          // approved before it counts for no job of the new run. The same setting with jobs left goes on with its run.
          const goesOn =
            !off &&
            isDeepStrictEqual([was.runner, was.until, was.steps], [t.runner, t.until, t.steps]) &&
            grants.runJobsLeft(queue, t.steps) !== 0;
          if (!off) grants.startRun(queue, goesOn);
          if (!goesOn) endOwnBatch(queue);
          continue;
        }
        const cap = was.capUsd;
        const live = grants.standing(queue);
        if (
          grants.standingLive(live, now) &&
          // Its last job may still run: the Save allows the next ones.
          (live.steps === null || grants.stepsUsed(live.id).length < live.steps) &&
          t.capUsd === cap &&
          isDeepStrictEqual([live.runner, live.model, live.until, live.steps], [t.runner, t.model, t.until, t.steps])
        )
          continue;
        // B-604-T03: a queue that was added by the number alone, or lost its own agent, has the default one, which this
        // Save did not name: it waits for its own Save, whose line does.
        if (!save.some((s) => s.queue === queue) && !hasOwnRun(settings, queue, now)) {
          grants.endStanding(queue, ended, now);
          endOwnBatch(queue);
          continue;
        }
        const action: QueueSetAction = {
          queue,
          runner: t.runner,
          model: t.model,
          ...(t.until ? { until: t.until } : {}),
          ...(t.steps ? { steps: t.steps } : {}),
          base: this.baseId(),
          ...(t.runner === 'claude-sdk'
            ? { jobUsd: credit.jobUsd, dayUsd: credit.dayUsd }
            : { jobUsd: t.runner === 'claude' ? claudeJobLimitUsd(config?.apiCredit) : null, dayUsd: null }),
          ...(t.capUsd !== null || cap !== null ? { capUsd: t.capUsd } : {}),
        };
        endOwnBatch(queue);
        this.approveOwner('queue.set', `${queueName(queue)} saved on the ${by}`, action, by);
        set.push(action);
      }
      if (set.length)
        this.addBrief(queuesSetText(set, config?.language ?? 'en'), new Date(), undefined, { level: 'info' });
      return { settings, approved: set.map((s) => s.queue) };
    });
  }
  /** F-268-T07: the queue.go_on executor. */
  queueGoOn(args: Record<string, unknown>, approvalId: string | undefined) {
    const { queue, provider, until } = parseGoOnAction(args);
    if (!approvalId) throw new Error('queue.go_on runs only from the owner’s press.');
    this.queues().grants.setGoOn(queue, provider, until, approvalId);
    return { queue, provider, until };
  }
  /**
   * F-268-T07: the nervous RPC queue.goOn: the owner's Go on anyway for one queue until its subscription's window
   * renews, or its end, from a page or phone session (`by`, set by the server), through the gate and the Ledger as a queue's Save.
   */
  saveQueueGoOn(input: GoOn, by: 'page' | 'phone'): GoOnAction {
    const { queue, provider, on } = parseGoOn(input);
    const q = queueName(queue);
    if (on && queue > this.queueCount()) throw new RpcFault(SETTING_CHANGED, `${q} is not on.`);
    const now = this.queueNow();
    const use = on ? windowUse(provider, allowanceReadings(this.home), now.getTime()) : null;
    const name = SUBSCRIPTION_NAME[provider];
    if (use && use.state !== 'held')
      throw new RpcFault(SETTING_CHANGED, `${name} is not at 90% of its 5-hour limit now: nothing holds ${q}.`);
    const action: GoOnAction = { queue, provider, until: use?.until ?? null };
    const config = this.home ? readConfig(this.home) : undefined;
    const language = config?.language ?? 'en';
    const at = use && nearWhen(Date.parse(use.until), now.getTime(), language, { timeZone: config?.timeZone });
    transaction(this.db, () => {
      this.assertActiveCoordinator();
      this.approveOwner(
        'queue.go_on',
        `${q}, ${name}’s 5-hour limit: ${on ? 'go on anyway' : '90% holds again'}, on the ${by}`,
        action,
        by,
      );
      this.addBrief(
        language === 'it'
          ? at
            ? `${q} va avanti oltre il 90% del limite di 5 ore di ${name}, fino a ${at}, come hai chiesto.`
            : `${q} si ferma di nuovo al 90% del limite di 5 ore di ${name}.`
          : at
            ? `${q} goes on past 90% of ${name}’s 5-hour limit until ${at}, as you asked.`
            : `${q} stops again at 90% of ${name}’s 5-hour limit.`,
        new Date(),
        undefined,
        { level: 'info' },
      );
    });
    return action;
  }
  /** F-268-T03: one act of the owner's own, through the gate and the Ledger; a refusal throws, so nothing is saved. */
  private approveOwner(tool: 'queue.set' | 'queue.go_on', request: string, args: object, by: 'page' | 'phone'): void {
    const sortieId = this.ledger.openSortie(OWNER_SOURCE, request, 'trusted');
    const p = this.ledger.propose(sortieId, { tool, stage: 'production', args: { ...args } });
    if (p.ballot.outcome !== 'approval' || !p.approvalId)
      throw new Error(`the gate answered ${p.ballot.outcome}: ${p.ballot.reason}`);
    const out = this.decide(p.approvalId, 'approve', `owner-setting:${by}`);
    if (out.pending || out.error) throw new Error(out.error ?? `${tool} did not answer at once.`);
  }
  /**
   * F-185-T34: the nervous RPC queue.coverBatch: a batch of a queue whose grant holds starts with no card. Its
   * queue.start_batch card is made through the gate and approved by the grant (approvals.source `grant:<id>`) in one
   * transaction, so it is never pending and never delivered; its executor re-checks the batch as for the owner's card.
   * Anything that does not hold throws and writes nothing.
   */
  queueCoverBatch(params: { grant: string; request: string; card: unknown }): { approvalId: string } {
    const card = parseStartBatchCard(params.card);
    const grants = this.queues().grants;
    return transaction(this.db, () => {
      if (this.queues().control(card.queue)) throw new Error(`${queueName(card.queue)} is paused or stopped.`);
      const s = grants.standingById(params.grant);
      if (!grants.standingLive(s) || s.queue !== card.queue)
        throw new Error(`${queueName(card.queue)} has no queue grant that holds: its batch asks for a card.`);
      if (card.queue > this.queueCount()) throw new Error(`${queueName(card.queue)} is above the queue count.`);
      if (!onGrantRunner(s, card.steps))
        throw new Error(`a step of ${queueName(card.queue)}'s batch runs on another runner or model than its grant.`);
      const batch = grants.get(card.queue, card.batch);
      if (!batch || batch.state !== 'proposed' || batch.approval !== null)
        throw new Error(`batch ${card.batch} of ${queueName(card.queue)} is not waiting for its start.`);
      this.assertActiveCoordinator();
      const approvalId = this.grantApproved(
        s.id,
        'queue.start_batch',
        { ...card },
        `${queueName(card.queue)}'s batch ${card.batch}`,
      );
      grants.setCover(card.queue, card.batch, batch.round, approvalId, s.id);
      const out = this.decide(approvalId, 'approve', `grant:${s.id}`);
      if (out.pending || out.error) throw new Error(out.error ?? 'queue.start_batch did not answer at once.');
      return { approvalId };
    });
  }
  /** F-185-T04: the nervous RPC queue.startStep: one step of an approved batch, started through this store's jobs. */
  queueStartStep(params: StartStepParams): StartStepReply {
    const jobs = this.codingJobs;
    if (!jobs) throw new Error('Coding jobs are not available on this base.');
    return startQueueStep(
      {
        db: this.db,
        grants: this.queues().grants,
        queues: this.queues(),
        count: this.queueCount(),
        start: (input, sortieId) => jobs.start(input, sortieId),
        wait: (repo, step) => jobs.neighbours.wait(repo, { job: '', step }, true),
        limited: {
          told: (jobId) => this.sessionLimits.told(jobId),
          resume: (jobId, prompt) => jobs.resumeLimited(jobId, Date.now(), prompt),
          drop: (jobId) => this.sessionLimits.dropJob(jobId, 'its queue started the step in a new session'),
        },
      },
      params,
    );
  }
  /** B-441-T13: the flaky tests the records list, and what re-runs one once (it remembers the runs it decided). */
  private readonly knownFlakes = readKnownFlakes(
    fileURLToPath(new URL('../docs/work/known-flakes.json', import.meta.url)),
  );
  private readonly flakeRerunner = new FlakeRerunner(this.knownFlakes);
  /** B-441-T12: the lander of a repository whose queue waits on the open-PR limit, for its green PRs (the lander lives here). */
  async queueLandGreen(repo: string): Promise<LandGreenResult> {
    const lander = this.lander;
    if (!lander) throw new Error("NERV's lander is not available on this base.");
    return landGreenPrs(repo, {
      lander,
      list: readOpenPrList,
      outside: outsideLander,
      viewer: ghViewer,
      flakes: this.knownFlakes.flakes,
      aggregates: Object.keys(this.knownFlakes.aggregates),
      rerun: (target) => this.flakeRerunner.rerun(target),
    });
  }
  /**
   * F-191-T11: one pass of automatic landing: each repository's green, reviewed PRs whose push the owner approved, at
   * that push's head, are asked for together. A push under a queue grant counts while the grant holds.
   */
  async autoLand(): Promise<void> {
    const lander = this.lander;
    if (!lander || !this.home) return;
    const config = readConfig(this.home);
    if (config.autoLand === false) return;
    try {
      this.assertActiveCoordinator();
    } catch (e) {
      if (e instanceof CoordinatorAuthorityError) return; // only the active main lands
      throw e;
    }
    const pushes = approvedPushes(this.db).filter((p) => this.queueGrantHolds(p.approvalId));
    for (const { id: repo, defaultBranch } of config.codingRepos ?? []) {
      // Review of #2758: approved for the default branch and still going there; a PR moved to another base keeps its head.
      const mine = pushes.filter((p) => p.repo === repo && p.base === defaultBranch);
      if (!mine.length) continue;
      try {
        await landGreenPrs(repo, {
          lander,
          list: readOpenPrList,
          outside: outsideLander,
          viewer: ghViewer,
          only: (g) => g.base === defaultBranch && mine.some((p) => p.pr === g.pr && p.heads.includes(g.head)),
        });
      } catch (e) {
        if (this.stopping()) return;
        console.error(`Automatic landing did not read ${repo}'s PRs: ${landFailure(e)}.`);
      }
    }
  }
  /**
   * Review of #2758: why a PR automatic landing asked for may not land any more, read just before its lander starts: a
   * row may have waited for hours. A lander already at work is not stopped by the switch.
   */
  private async autoLandRefusal(repo: string, pr: number, head: string): Promise<string | null> {
    const config = this.home ? readConfig(this.home) : undefined;
    if (!config || config.autoLand === false) return 'automatic landing is off';
    const base = config.codingRepos?.find((r) => r.id === repo)?.defaultBranch;
    const approved = approvedPushes(this.db).some(
      (p) =>
        p.repo === repo &&
        p.pr === pr &&
        p.heads.includes(head) &&
        p.base === base &&
        this.queueGrantHolds(p.approvalId),
    );
    if (!base || !approved) return 'its approval no longer holds';
    const raw = await ghPr(repo, pr);
    const now = parsePrState(repo, pr, raw);
    if (now.base !== base) return `it goes to ${now.base || 'an unknown branch'}, not to ${base}`;
    return (raw as { reviewDecision?: unknown }).reviewDecision === 'CHANGES_REQUESTED' ? 'changes requested' : null;
  }
  /**
   * F-164-T93: the nervous RPC queue.stopJob: the queue's Stop stops its running job (its work kept on its branch),
   * then marks the job row, so Resume starts its step again once it ends cancelled; null when no job of the queue
   * runs here (none, or one that just ended): nothing to stop.
   */
  queueStopJob(queue: number): { jobId: string } | null {
    const job = this.queues().grants.running(queue);
    if (!job || !this.codingJobs) return null;
    try {
      this.codingJobs.stop(job.jobId);
    } catch {
      return null;
    }
    this.queues().grants.markStopped(job.jobId);
    return { jobId: job.jobId };
  }
  /**
   * F-185-T04 (design item 10): at nervous start, before any job begins: a running EVA receipt whose runner is gone
   * becomes uncertain (its lock kept until `nerv eva reconcile`), then running queue jobs and approved grants are
   * interrupted. B-415: one transaction, so the step's table creation and recovery commit once: at the connection's
   * own durability each commit waits for the disk, and 17 separate commits stalled a loaded Windows runner for 10 s.
   */
  recoverQueues(now = new Date()): void {
    transaction(this.db, () => {
      new EvaJobs(this.db).recover(this.ledger, now);
      this.codingHistory.settle();
      const { grants } = this.queues();
      // B-614: a job that still waits for its usage limit never started: its queue had only just taken it back.
      for (const { intent, job } of this.sessionLimits.list())
        if (job?.byQueue && intent.status === 'pending')
          grants.limitedAgain({
            jobId: job.jobId,
            reason: 'NERV stopped before it went on after its usage limit',
            ended: now.toISOString(),
            resetAt: new Date(intent.resetAt).toISOString(),
          });
      grants.recover(now);
    });
  }
  /** B-439-T06: when each runner last started a queue job, for the silent-source check. */
  runnerLastStarts(): Map<string, string> {
    return runnerLastStarts(this.db);
  }
  /** B-512-T01: the newest Codex queue job's usage-limit failure, for /api/usage. */
  codexLimitHit() {
    return codexLimitHit(this.db);
  }
  /** B-439-T09: the last reading of `agy usage`, for /api/usage. */
  agyUsage() {
    return readAgyUsage(this.home);
  }
  /** B-439-T05: the Claude API credit grants (config.json apiCredit.grants) and the recorded spend, for /api/usage. */
  apiCreditGrants(): { grants: ApiCreditGrant[]; spentSince(asOf?: string): number } {
    const spend = new ApiCreditSpend(this.db);
    return {
      grants: this.home ? (readConfig(this.home).apiCredit?.grants ?? []) : [],
      spentSince: (asOf) => spend.spentSince(asOf),
    };
  }
  /** B-283-T02: the queues that ran, for the forecast's speed per queue. */
  queuesRan(): number {
    return this.queues().queuesRan();
  }
  /** F-181-T07: each queue's latest batch, for the batch river; F-185-T14 with its closing and the report before. */
  queueBatches(): ServedQueueBatch[] {
    return this.queues().served();
  }
  /** B-368-T04: the registered outside agents still alive, as read-only running jobs. */
  outsideAgentJobs(): CodingJobSummary[] {
    return this.outsideAgents().running();
  }
  /** F-181-T31: the batches before each queue's latest that ended in the last day, for the River's past. */
  queuePast(): PastQueueBatch[] {
    return this.queues().past();
  }
  private orderDraftStore?: OrderDraftStore;
  /** F-164: a step's record Markdown for the task panel, from config.json `codingRepos`. */
  workshopDoc(repo: unknown, file: unknown): WorkshopDoc {
    return readWorkshopDoc(this.home ? (readConfig(this.home).codingRepos ?? []) : [], repo, file);
  }
  /** F-181-T34: a feature's approved mock beside its latest side-by-side screenshot, from config.json `codingRepos`. */
  featureMock(repo: unknown, record: unknown): FeatureMockView {
    return readFeatureMock(this.home ? (readConfig(this.home).codingRepos ?? []) : [], repo, record);
  }
  private indexCacheStore?: LiveIndexCache;
  /** F-196-T01: the last good answer of each index read, in this database. */
  indexCache(): LiveIndexCache {
    this.indexCacheStore ??= new LiveIndexCache(this.db);
    return this.indexCacheStore;
  }
  /** F-164: the Workshop's order draft, in this database. */
  orderDrafts(): OrderDraftStore {
    this.orderDraftStore ??= new OrderDraftStore(this.db);
    return this.orderDraftStore;
  }
  private positionsDraftStore?: PositionsDraftStore;
  /** F-164-T26: the Workshop's positions draft, in this database. */
  positionsDrafts(): PositionsDraftStore {
    this.positionsDraftStore ??= new PositionsDraftStore(this.db);
    return this.positionsDraftStore;
  }
  private stepNoteStore?: StepNoteStore;
  /** F-169-T02: the owner's notes on steps, in this database. */
  stepNotes(): StepNoteStore {
    this.stepNoteStore ??= new StepNoteStore(this.db);
    return this.stepNoteStore;
  }
  private gapDecisionStore?: GapDecisionStore;
  /** F-166-T17: the owner's decisions on Gap review proposals, in this database. */
  gapDecisions(): GapDecisionStore {
    this.gapDecisionStore ??= new GapDecisionStore(this.db);
    return this.gapDecisionStore;
  }
  private findingDecisionStore?: FindingDecisionStore;
  /** F-166-T18: the owner's decisions on review findings, in this database. */
  findingDecisions(): FindingDecisionStore {
    this.findingDecisionStore ??= new FindingDecisionStore(this.db);
    return this.findingDecisionStore;
  }
  private forecastSettingsStore?: ForecastSettingsStore;
  /** F-170-T10: the forecast settings the owner saved, in this database. */
  forecastSettings(): ForecastSettingsStore {
    this.forecastSettingsStore ??= new ForecastSettingsStore(this.db);
    return this.forecastSettingsStore;
  }
  private baselineStore?: BaselineStore;
  /** F-170-T04: the forecast's saved baselines, in this database. */
  baselines(): BaselineStore {
    this.baselineStore ??= new BaselineStore(this.db);
    return this.baselineStore;
  }
  private reviewMarkStore?: ReviewMarkStore;
  /** F-166-T10: the owner's marks on review results, in this database. */
  reviewMarks(): ReviewMarkStore {
    this.reviewMarkStore ??= new ReviewMarkStore(this.db);
    return this.reviewMarkStore;
  }
  close() {
    this.landerValue?.stop();
    this.db.close();
    this.photos.close();
  }
}
