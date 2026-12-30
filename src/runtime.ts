import type { ChatOptions, LoopOptions } from './chat-options.ts';
import { brainArgs } from './brain-args.ts';
import { readModelLists, refreshClaudeModels } from './model-discovery.ts';
import { allApprovals } from './approval-pages.ts';
import { provideModelLists, type ListedModel, type ModelLists } from './runner-models.ts';
import type { NoticeWay } from './notice-level.ts';
import type { TerminalEnd, TerminalOpening } from './terminal-ledger.ts';
import { gitSettingsOver, type GitSettingsApi } from './git-settings.ts';
import type { LayoutOf, OpenTerminalRecord } from './terminal-layout.ts';
import type { SavedWindow } from './terminal-view.ts';
import { agentAlive } from './agent-process.ts';
import { freeGB, sweepRepo } from './disk-guard.ts';
import { readCodingJobChanges, readCodingJobFile } from './coding-job-changes.ts';
import type { CodingRunInfo } from './coding-run-info.ts';
import { jobFailurePlaces, type PlacesOptions } from './failure-links-job.ts';
import { compareApi } from './version-compare-routes.ts';
import { findCodingJob, readCodingJobView, type CodingJobView } from './coding-job-view.ts';
import { skillsOverview, type SkillOverview } from './skills.ts';
import { jobsLeft, queueTerms, type QueueSetting } from './queue-setting.ts';
import { watchQuiet } from './watch.ts';
import type { DeliveryChannel, DeliveryOutcome, DeliveryState, FallbackItem } from './delivery-state.ts';
import { EvaPool, defaultEvaLimits, type EvaInstancesSnapshot, type EvaMachineInstances } from './eva-pool.ts';
import type { SeatPool } from './seat-pool.ts';
import type { WorkerContext, WorkerLease } from './worker-jobs.ts';
import type { InstrumentalityRun } from './instrumentality-runs.ts';
import type { KeyObject } from 'node:crypto';
import { join } from 'node:path';
import { AUTH_FAILURES_FILE, authFailures } from './auth-failures.ts';
import { type UsageObservation, type UsageRecord } from './model-usage.ts';
import type { StepTokens } from './run-trace.ts';
import { PROCESS_GONE, REFUSED_BEFORE_GATE, RpcFault, type Method, type ModelCall } from './rpc.ts';
import { gateCallTimeoutMs, PR_WORKER_MS } from './executors.ts';
import type { SweepPrResult } from './sweep-pr.ts';
import type { HistoryPage } from './history.ts';
import type { ChannelState, HeardChannel } from './channel-state.ts';
import { ThinkingRegistry, type ThinkingEntry } from './thinking.ts';
import { PieceModelRelay } from './orchestration-link.ts';
import { ProcessClient, STARTUP_MS } from './process-client.ts';
import { RequestQueue, type QueueSnapshot } from './request-queue.ts';
import { ItemLockManager, itemKeysForTool } from './item-locks.ts';
import type { RetriedSortie } from './store-sorties.ts';
import type { Reminder, ReminderInput, InboxEntry, InboxPage } from './store.ts';
import type { DecidedPrint } from './approved-print.ts';
import type { RouteHealth } from './route-health.ts';
import type { ModelChange, ModelSetup } from './model-setup.ts';
import {
  ownerLanguage,
  readConfig,
  setHealthThresholds as persistHealthThresholds,
  setLanguage as persistLanguage,
  setChannelFresh,
  setSchedule,
  setTimeZone,
  validateChannelFresh,
  validateLanguage,
  validateTimeZone,
  DEFAULT_API_CREDIT_CAPS,
  DEFAULT_CHANNEL_FRESH_SECONDS,
  type LanguageCode,
  type ScheduleSettings,
} from './config.ts';
import { ApiCreditSpend, creditBackAt } from './claude-sdk-runner.ts';
import { CommonSettingsRefused, type CommonSettingsService, type CommonSettingsView } from './common-settings.ts';
import { DEFAULT_UPDATE_SCHEDULE, type UpdateSchedule } from './update-policy.ts';
import type { ActionDetail, Approval, Decision, SortieSummary } from './ledger.ts';
import type { SortieEvent } from './events.ts';
import { ModelCallStops } from './model-call-stops.ts';
import type { Speared } from './speared.ts';
import type { WorkerLink } from './worker-link.ts';
import {
  MODEL_TIMEOUT_MS,
  type Ask,
  type EnrolledBaseCandidate,
  type OrchestratedProvenance,
  type OrchestrationRequest,
  type OrchestrationSelection,
  type RouteName,
  type WorkerInferReply,
  type WorkerInferRequest,
} from './model.ts';
import type { Effect, Stage } from './policy.ts';
import type { SortieStory } from './sortie-story.ts';
import type { ModelRound, RoleTimingStats, SortieTiming } from './timing.ts';
import type {
  PilotRegistry,
  CombinationEvidenceRef,
  ExecutionChoice,
  Pilot,
  PilotCandidate,
  PilotOffer,
  PilotPatch,
  PilotRecord,
  PlacementAssessment,
  PromotionAuthorityInput,
  QualificationEvidence,
  SubdomainSortie,
  RegisteredPilot,
} from './pilots.ts';
import {
  callModelWithUsage,
  loadExternalTools,
  mcpServerHealth,
  readLiveIndex,
  readLiveIndexGraph,
  readLiveIndexOrder,
  readLiveIndexAreas,
  readLiveIndexRunway,
  readLiveIndexMerged,
  readLiveIndexLanding,
  readLiveIndexHealth,
  readLiveIndexGaps,
  readLiveIndexRecord,
  readLiveIndexProposals,
  liveIndexRecordDocument,
  readLiveIndexSearch,
  readModules,
  readAgenda,
  readOpenPrSteps,
  readQueueConfirm,
  readQueueNext,
  readQueuePreview,
  type AgendaView,
  type QueuePreviewView,
  type ExternalToolsCache,
} from './runtime-tools.ts';
import { localClock } from './brief.ts';
import type { InboxAnswerResult } from './inbox-surfaces.ts';
import { DEFAULT_JOBS_PER_REPO } from './job-rules.ts';
import { setModuleOn, type ModuleRow } from './modules.ts';
import {
  listQuickCommands,
  runQuickCommand,
  saveQuickCommands,
  UnknownQuickCommand,
  type QuickCommandView,
  type QuickRunReply,
} from './quick-command-run.ts';
import { regrantChangedTools, type RegrantResult } from './tools-regrant.ts';
import { connectWithToken } from './mcp-token.ts';
import { AlertPoller, readGrantedAlerts } from './alert-poller.ts';
import { runningStepIds } from './live-index.ts';
import type {
  LiveIndexGraphQuery,
  LiveIndexGraphView,
  LiveIndexRecordView,
  LiveIndexProposalsView,
  LiveIndexSearchView,
  LiveIndexView,
} from './live-index.ts';
import {
  proposeAreaEditFromOrigin,
  proposeFromOrigin,
  proposePositionsFromOrigin,
  proposeNotesFromOrigin,
  proposeNewRecordFromOrigin,
  showPositionsFromOrigin,
} from './solution-order-job.ts';
import { parseAreaEditRequest, type AreaEditProposal } from './area-edit.ts';
import { suggestRunnersFromEvidence } from './step-runner.ts';
import { parsePositionsRequest, withOpenPins, type PositionsProposal } from './workshop-positions.ts';
import { parseReorderRequest, type OrderProposal, type SolutionOrderView } from './solution-order.ts';
import type { LiveIndexAreasView } from './workshop-areas.ts';
import type { LiveIndexRunwayView } from './workshop-runway.ts';
import {
  remoteOutcomeText,
  type ActReply,
  type ChatReply,
  type ExtraSeatSpec,
  type ExternalTools,
  type OwnerAction,
  type StoreApi,
} from './runtime-api.ts';
export { remoteOutcomeText };
export type {
  ActReply,
  ChatReply,
  ExtraSeatSpec,
  ExternalTools,
  OwnerAction,
  PeerSeat,
  StoreApi,
} from './runtime-api.ts';
import { RuntimePilots } from './runtime-pilots.ts';
import { RuntimeInstrumentality } from './runtime-instrumentality.ts';
import { RuntimeDispatch } from './runtime-dispatch.ts';
import { RuntimePeers } from './runtime-peers.ts';
import { RuntimeApprovals, type RemoteConsultant } from './runtime-approvals.ts';
import { RuntimeChat, type ChatNoteKind } from './runtime-chat.ts';
import { RuntimePlanning } from './runtime-planning.ts';
import { RuntimeBases, type RemoteSortieLoader } from './runtime-bases.ts';
import { RuntimeRoutes } from './runtime-routes.ts';
import type { RemoteOffer, Step, Turn } from './misato.ts';
import type { Episode, Fact } from './memory.ts';
import type { BaseEntry, SignedRecord } from './kaji.ts';
import { DatabaseSync } from 'node:sqlite';
import { OrderDraftStore, PositionsDraftStore, WorkshopViewStore } from './order-draft.ts';
import { parseNotesPrRequest, StepNoteStore } from './step-notes.ts';
import { GapDecisionStore } from './gap-decisions.ts';
import { FindingDecisionStore } from './finding-decisions.ts';
import { SshHostStore } from './ssh-hosts.ts';
import { DatabaseConnections } from './database-connections.ts';
import { keychainOf } from './database-keychain.ts';
import { BaselineStore } from './forecast-baseline.ts';
import { ForecastSettingsStore } from './forecast-settings-store.ts';
import { LiveIndexCache } from './live-index-cache.ts';
import type { GitFolder } from './git-panel.ts';
import { keeperReaders } from './keeper-readers.ts';
import { KeeperWatch } from './keeper-watch.ts';
import { keeperRoundOf } from './keeper-round.ts';
import { KeeperRepairs } from './keeper-repair.ts';
import { PlanStore } from './planner.ts';
import { plannerOf } from './planner-round.ts';
import { KeeperStore } from './keeper.ts';
import { readRoleTimes } from './role-times.ts';
import { researcherOf } from './research-runner.ts';
import { rounds, ticks, watchesHere } from './watch-rounds.ts';
import { LandingZoneReader, readOwnLandings, type LandingZoneView } from './landing-zone.ts';
import { storedReviewClass } from './pr-threads.ts';
import { PrStateReader, type PrStateView } from './pr-state.ts';
import {
  QueueStore,
  batchPrWait,
  type PastQueueBatch,
  type QueueBatch,
  type QueueControlRow,
  type QueueNext,
  type ServedQueueBatch,
} from './queue-store.ts';
import { OutsideAgents } from './outside-agents.ts';
import { prWatchOf } from './pr-wait.ts';
import { QueueSupervisor, verifyWiring, type StartStepReply } from './queue-supervisor.ts';
import { readSweepEvidence } from './queue-sweep.ts';
import { codexLimitHit, runnerLastStarts } from './queue-grants.ts';
import type { GoOn } from './window-hold.ts';
import type { ForecastSettings } from './forecast.ts';
import type { ApiCreditGrant, CodexLimitHit } from './usage-allowance.ts';
import { allowanceReadings, readAgyUsage } from './agy-usage.ts';
import { DEFAULT_QUEUE_RUNNER, runRows, type QueueControlAction } from './queue-runs.ts';
import { OpenPrCounts, branchPrs, countOpenPrs, ghList } from './open-prs.ts';
import { WaitingChecks } from './github-busy.ts';
import { readTaken } from './step-taken.ts';
import type { LandGreenResult } from './queue-land.ts';
import type { OpenPrCount, PrWait } from './queues.ts';
import { scanStalls, type StallsView } from './stall-notices.ts';
import { readUpdaterStatus } from './updater-status.ts';
import { checkStalls, readStallInput, StallLedger, stallsView } from './stall-watch.ts';
import type { QueueHealth } from './queue-idle.ts';
import { ReviewMarkStore } from './review-marks.ts';
import { parseNewRecordRequest } from './new-record.ts';
import { readWorkshopDoc, workshopDocText, type WorkshopDoc } from './workshop-doc.ts';
import { ChangeExplanations, explainChange } from './change-explain.ts';
import { stepGoal } from './step-file.ts';
import { ExplainCache, explainGap, explainStep, type ExplainAnswer } from './step-explain.ts';
import type { OperatorResolution, PublicOperatorInfo, SignedOperatorEntry } from './operator-directory.ts';
import { featureHeard, type PeerVerdict, type RunItem, type VerdictAsk } from './kaji-link.ts';
import type { BaseHealth, HeardHealth, RegistryPort } from './kaji-link.ts';
import { PromptSampleStore, type PromptMetrics } from './prompt-samples.ts';
import {
  DEFAULT_HEALTH_THRESHOLDS,
  HealthSampleStore,
  evaluateHealthWarnings,
  validateHealthThresholds,
  type HealthMetricsSnapshot,
  type HealthThresholds,
} from './health-samples.ts';
import type { BaseLinkMetrics } from './link-load.ts';
import type { PrinterControl } from './printer-control.ts';
import type { PrinterReading } from './printer-status.ts';
import type { PartContent, PendingRemotePrint, PrintPartReply } from './print-job.ts';
import { LaneStarter } from './lane-starter.ts';
import { Lanes, type LaneStart } from './lanes.ts';
import { nextLaneRefs, type LaneNext } from './lane-next.ts';
import { warmWhenFree, type WarmOutcome } from './model-warmup.ts';
import { olderMessages, stillSeen } from './conversation-reads.ts';
/** B-586-T04: growing pauses before trying the tools process again after a failed start (5 retries, then give up). */
const TOOLS_RETRY_PAUSES_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;

export class Runtime implements StoreApi {
  readonly nervous: ProcessClient;
  readonly brain: ProcessClient;
  readonly requestQueue = new RequestQueue();
  private readonly itemLocks = new ItemLockManager();
  private readonly database: string;
  readonly home: string | undefined;
  /**
   * `test.bambuLaunchLog` (tests only, needs `home`): the nervous process records Bambu Connect hand-offs to that
   * file instead of opening the app; it is honoured only under the test runner.
   * `test.browserCdp` (tests only): browser.click may attach the CDP driver to the test's fake DevTools endpoint on
   * config.json's debugging port; honoured only under the test runner.
   */
  constructor(
    database: string,
    brainEntry = new URL('./brain-process.ts', import.meta.url),
    home?: string,
    test: {
      bambuLaunchLog?: string;
      browserCdp?: boolean;
      /** F-185-T04 (tests only): coding jobs run a fake agent that writes each start to this file. */
      codingAgentLog?: string;
      /** F-193-T13 (tests only): the nervous process runs this prepared orchestration run. */
      orchestrationRun?: string;
      /** F-185-T04 (tests only): the queue supervisor's open PR count instead of `gh`. */
      openPrs?: (repo: string) => OpenPrCount;
      /** B-500 (tests only): the queue supervisor's free disk in GB instead of the test home's volume. */
      freeGB?: () => number;
      /** F-259-T03 (tests only): the brain asks this address instead of the real Models API. */
      modelsApi?: string;
      /** F-216-T18 (tests only): the brain sends cloud completions to this address instead of Anthropic. */
      cloudApi?: string;
      /** B-542-T02 (tests only): the nervous process's RPC timeout, for a test that waits out a stalled runner. */
      rpcTimeoutMs?: number;
      /** B-586-T04 (tests only): stand-in tools process, short retry pauses and log sink. */
      toolsEntry?: URL;
      toolsRetryPausesMs?: readonly number[];
      toolsLog?: (message: string) => void;
    } = {},
  ) {
    this.database = database;
    this.home = home;
    this.testOpenPrs = test.openPrs;
    this.testFreeGB = test.freeGB;
    this.testToolsEntry = test.toolsEntry;
    this.testToolsRetryPausesMs = test.toolsRetryPausesMs;
    this.testToolsLog = test.toolsLog;
    if (test.bambuLaunchLog && !home) throw new Error('bambuLaunchLog needs a data home.');
    this.nervous = new ProcessClient(
      new URL('./nervous-process.ts', import.meta.url),
      home
        ? [
            database,
            home,
            ...(test.bambuLaunchLog ? [`--bambu-launch-log=${test.bambuLaunchLog}`] : []),
            ...(test.browserCdp ? ['--browser-cdp-test'] : []),
            ...(test.orchestrationRun ? [`--orchestration-run=${test.orchestrationRun}`] : []),
            ...(test.codingAgentLog ? [`--coding-agent-log=${test.codingAgentLog}`] : []),
          ]
        : [database],
      'nervous',
      test.rpcTimeoutMs,
    );
    this.brain = new ProcessClient(brainEntry, brainArgs(home, test), 'brain', 1500);
    if (home) provideModelLists(() => readModelLists(home)); // F-259-T03
    // F-148-T02: the service mirrors the brain's thinking list; a brain that ends leaves nothing thinking.
    this.brain.onThinking = (entries) => this.thinkingNow.replace(entries);
    this.brain.child.once('exit', () => this.thinkingNow.clear());
    // F-193-T13: a plan piece asks its model through here: only the coordinator calls the brain.
    const pieces = new PieceModelRelay({
      call: (params) => this.modelCall('orchestration.turn', { ...params }, MODEL_TIMEOUT_MS),
      abort: (callId) => void this.brain.call('orchestration.abort', { callId }).catch(() => undefined),
      reply: (reply) => this.nervous.call('orchestration.modelReply', { ...reply }),
    });
    this.nervous.onPiece = (message) => void pieces.handle(message);
    // F-138-T02: a refused cloud key is recorded and told to the owner once per streak.
    if (home) {
      const auth = authFailures(
        join(home, AUTH_FAILURES_FILE),
        (message) => void this.notice(message, { level: 'important' }).catch(() => {}),
      );
      this.brain.onCloudKey = (ok) => (ok ? auth.succeeded('cloud') : auth.failed('cloud', 'HTTP 401'));
    }
  }
  private readonly thinkingNow = new ThinkingRegistry();
  private readonly callStops = new ModelCallStops(async (id) => (await this.sortie(id))?.status === 'revoked');
  /** F-148: the model calls in flight (pilot, role, model, sortie, start), for the dashboard; no prompt or answer. */
  async thinking(): Promise<ThinkingEntry[]> {
    return this.thinkingNow.snapshot();
  }
  private recordPromptSample(metrics: PromptMetrics): void {
    if (this.database === ':memory:') return;
    const db = new DatabaseSync(this.database);
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      new PromptSampleStore(db).record({ ...metrics, sampledAtMs: Date.now() });
    } finally {
      db.close();
    }
  }
  /** Persist before dispatch. Missing/late brain replies keep a durable unknown record. */
  private async modelCall(
    method: Method,
    params: Record<string, unknown>,
    timeoutMs: number,
    onUsage?: (observation: UsageObservation | null) => void,
    model?: ModelCall,
  ): Promise<unknown> {
    return this.callStops.run(params.sortieId, model, (followed) =>
      callModelWithUsage({
        home: this.home,
        nervous: this.nervous,
        brain: this.brain,
        method,
        params,
        timeoutMs,
        onPromptMetrics: (m) => this.recordPromptSample(m),
        ...(onUsage ? { onUsage } : {}),
        ...(followed ? { model: followed } : {}),
      }),
    );
  }
  async modelUsage(before?: number, limit?: number) {
    return (await this.nervous.call('usage.page', {
      ...(before === undefined ? {} : { before }),
      ...(limit === undefined ? {} : { limit }),
    })) as { items: (UsageRecord & { sequence: number })[]; next: number | null };
  }
  /** The ledger's revision, moved on by every change of who is thinking (F-148-T03); still two numbers, "a:b". */
  async dashboardRevision() {
    const [a, b] = ((await this.nervous.call('dashboard.revision')) as string).split(':');
    this.thinkingNow.snapshot();
    return `${a}:${Number(b) + this.thinkingNow.version}`;
  }
  /** B-427: the last event of each open sortie, for the dashboard stream's trace part. */
  async openEventCursors() {
    return (await this.nervous.call('events.cursors')) as { id: string; sequence: number }[];
  }
  async ready() {
    await this.nervous.call('runtime.ping');
  }
  async reminderPage(before = 0, limit = 20) {
    return (await this.nervous.call('reminders.page', { before, limit })) as HistoryPage<
      Reminder & { sequence: number }
    >;
  }
  async inboxHistory(before = 0, limit = 20) {
    return (await this.nervous.call('inbox.history', { before, limit })) as HistoryPage<InboxEntry>;
  }
  async dashboardHistory(since: string) {
    return this.nervous.call('dashboard.history', { since });
  }
  /** Internal brief reads yield between bounded pages; HTTP callers use reminderPage directly. */
  async list() {
    const items: Reminder[] = [];
    let before = 0;
    do {
      const p = await this.reminderPage(before, 50);
      items.push(...p.items);
      before = p.next ?? 0;
    } while (before);
    return items.sort((a, b) => a.due.localeCompare(b.due));
  }
  async pendingReminders() {
    return (await this.nervous.call('reminders.pending')) as Reminder[];
  }
  async inboxPage(after = 0, limit = 5, afterId?: string) {
    return (await this.nervous.call('inbox.page', { after, limit, ...(afterId ? { afterId } : {}) })) as InboxPage;
  }
  async add(title: string, due: string, _now?: Date, options?: ReminderInput) {
    return (await this.nervous.call('reminders.add', {
      title,
      due,
      ...(options?.kind !== undefined ? { kind: options.kind } : {}),
      ...(options?.end !== undefined ? { end: options.end } : {}),
    })) as Reminder & { existing?: true };
  }
  async update(id: string, patch: { title?: string; due?: string; kind?: string; end?: string | null }) {
    return this.itemLocks.withLock(`reminder:${id}`, () =>
      this.nervous.call('reminders.update', { id, ...patch }),
    ) as Promise<Reminder | null>;
  }
  async cancel(id: string) {
    return this.itemLocks.withLock(`reminder:${id}`, () =>
      this.nervous.call('reminders.cancel', { id }),
    ) as Promise<boolean>;
  }
  /** B-170: the owner marked a delivered reminder done. */
  async reminderDone(id: string) {
    return (await this.nervous.call('reminders.done', { id })) as boolean;
  }
  prWatch = prWatchOf(this); // F-173-T07
  async showList(name: string) {
    return (await this.nervous.call('lists.show', { list: name })) as ReturnType<
      import('./lists.ts').ListStore['show']
    >;
  }
  async toggleListItem(itemId: string) {
    return (await this.nervous.call('lists.toggle', { itemId })) as ReturnType<
      import('./lists.ts').ListStore['toggleItemById']
    >;
  }
  async listsShow(name: string) {
    return this.showList(name);
  }
  async listsToggle(itemId: string, done?: boolean) {
    return (await this.nervous.call('lists.setDone', done === undefined ? { itemId } : { itemId, done })) as ReturnType<
      import('./store.ts').Store['listsToggle']
    >;
  }
  async pushPublicKey() {
    return (await this.nervous.call('push.key')) as string;
  }
  async savePushSubscription(sub: {
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent?: string;
    deviceId?: string;
  }) {
    await this.nervous.call('push.subscribe', sub);
  }
  /** B-170: a revoked device gets no more pushes. */
  async forgetPushDevice(deviceId: string) {
    return (await this.nervous.call('push.forgetDevice', { deviceId })) as number;
  }
  async deletePushSubscription(endpoint: string) {
    const res = (await this.nervous.call('push.unsubscribe', { endpoint })) as { ok: boolean };
    return res.ok;
  }
  /** F-124-T01: what a channel did with an inbox item, in the shared delivery state. */
  async recordDelivery(id: string, channel: DeliveryChannel, outcome: DeliveryOutcome, reason?: string) {
    return (await this.nervous.call('deliveries.record', {
      id,
      channel,
      outcome,
      ...(reason !== undefined ? { reason } : {}),
    })) as boolean;
  }
  /** F-004-T09: the reminders queued for the phone that Telegram must now send, each handed out once. */
  async pushFallback(deadlineMs: number) {
    return (await this.nervous.call('deliveries.fallback', { deadlineMs })) as FallbackItem[];
  }
  /** F-004-T09: the phone's receipt for an opened notification. */
  async pushOpened(receipt: string) {
    return (await this.nervous.call('push.opened', { receipt })) as boolean;
  }
  /** B-149: the owner read an inbox item in the app. */
  async inboxRead(id: string) {
    return (await this.nervous.call('inbox.read', { id })) as boolean;
  }
  /** F-004-T11: the owner's answer to an inbox question. */
  async inboxAnswer(id: string, answer: unknown) {
    return (await this.nervous.call('inbox.answer', { id, answer })) as InboxAnswerResult;
  }
  async deliveryState(id: string) {
    return (await this.nervous.call('deliveries.state', { id })) as DeliveryState;
  }
  async unreadDeliveries(ids: string[]) {
    return (await this.nervous.call('deliveries.unread', { ids })) as string[];
  }
  async pushStatus() {
    return (await this.nervous.call('push.status')) as { subscribed: boolean; count: number };
  }
  async inbox() {
    return this.nervous.call('inbox.list');
  }
  async expiredApprovals(since: string) {
    return (await this.nervous.call('approvals.expired', { since })) as {
      tool: string;
      sortieId: string;
      title: string;
      expired: string;
    }[];
  }
  async pendingApprovalIds(ids: string[]) {
    return (await this.nervous.call('approvals.pendingIds', { ids })) as string[];
  }
  /** F-249-T03: these cards wait for the morning, and their time counts from then. */
  async holdApprovals(ids: string[]) {
    await this.nervous.call('approvals.hold', { ids });
  }
  async approvals(limit = 5, offset = 0) {
    return (await this.nervous.call('approvals.pending', { limit, offset })) as Approval[];
  }
  async batteryCards() {
    return (await this.nervous.call('batteries.cards', {})) as ReturnType<import('./store.ts').Store['batteryCards']>;
  }
  async registerBattery(input: import('./batteries.ts').RegisterBatteryInput) {
    return (await this.nervous.call('batteries.register', input as unknown as Record<string, unknown>)) as ReturnType<
      import('./store.ts').Store['registerBattery']
    >;
  }
  async decide(
    id: string,
    decision: Decision,
    source:
      'api' | 'dashboard' | 'cli' | 'telegram' | 'queue-supervisor' | `peer:${string}` | `panel:${string}` = 'api',
    options?: { useSuggestedFix?: boolean; version?: string },
  ) {
    // F-249-T04: in small pages; 20 large cards in one answer were an error, and the item locks were skipped.
    const pending = await allApprovals(this).catch(() => []);
    const match = pending.find((a) => a.id === id);
    const keys = match ? itemKeysForTool(match.card.tool, match.card.args) : [];
    const tool = match?.card.tool;
    try {
      // B-132: an approved executor that answers later is awaited here, within its own bound (not the IPC default).
      const decided = (await this.itemLocks.withLock(keys, () =>
        this.nervous.call(
          'approvals.decide',
          {
            id,
            decision,
            source,
            ...(options?.useSuggestedFix ? { useSuggestedFix: true } : {}),
            ...(options?.version ? { version: options.version } : {}),
          },
          // A print has the longest bound: an answer given up on here would leave it open.
          decision === 'approve' ? gateCallTimeoutMs(tool === 'fleet.print' ? undefined : tool) : undefined,
        ),
      )) as DecidedPrint;
      return await this.approvalsController.finishApproved(decided);
    } finally {
      if (decision === 'approve' && match?.card.tool === 'queue.change')
        void this.queuesSaved(true).catch(() => console.error('Queue supervisor tick failed.'));
      // Resume the sorties waiting on this card even when the call timed out or failed.
      this.approvalsController.sweepIfResuming();
    }
  }
  /** F-257-T01: sends a failed sortie's action again on a new card; null for an unknown ID. */
  async retrySortie(id: string) {
    // A browser click is bound to the open tab first: as long as any action may take.
    return (await this.nervous.call(
      'sorties.retry',
      { id },
      gateCallTimeoutMs('browser.click'),
    )) as RetriedSortie | null;
  }
  /**
   * Spear of Longinus for one sortie: revoke its unused grants, stand down its cards, close it, end its model call;
   * executed effects are reported. `takenBack`: the owner's own words were wrong, so no pilot who advised on them loses
   * trust (F-011-T18).
   */
  async spear(id: string, reason: string, takenBack = false) {
    if (!(await this.sortie(id))) return null;
    const result = (await this.nervous.call('sorties.spear', { id, reason })) as Speared;
    this.callStops.stop(id);
    if (result.remotePending) this.peersController.triggerCancelRemote();
    if (result.ended || takenBack) return result;
    const evs = await this.events(id).catch(() => []);
    for (const e of evs) {
      if (e.kind === 'misato.consult') {
        const pid = (e.payload as { pilot?: { id?: string } }).pilot?.id;
        if (pid) this.demotePilotOnSignal(pid, { spear: true });
      }
    }
    return result;
  }
  async closedSince(since: string) {
    return (await this.nervous.call('sorties.closedSince', { since })) as {
      done: number;
      failed: number;
      failures: { id: string; title: string; closed: string }[];
    };
  }
  async timingSummary(since: string) {
    return (await this.nervous.call('sorties.timings', { since })) as RoleTimingStats[];
  }
  async sorties(limit = 20, before?: string, q?: string) {
    return (await this.nervous.call('sorties.list', {
      limit,
      ...(before ? { before } : {}),
      ...(q ? { q } : {}),
    })) as SortieSummary[];
  }
  async sortie(id: string) {
    return (await this.nervous.call('sorties.get', { id })) as
      | (SortieSummary & {
          detail: ActionDetail[];
          timings?: SortieTiming[];
          rounds?: ModelRound[];
          story?: SortieStory;
        })
      | null;
  }
  async events(sortieId: string, after = 0, limit = 50) {
    return (await this.nervous.call('events.page', { sortieId, after, limit })) as SortieEvent[];
  }
  /** Coordinator side of the gate: open the sortie, ask Casper only for Orange/Blue, then ballot and (on a grant) run in the scheduler process. */
  async act(action: OwnerAction, worker?: WorkerLease): Promise<ActReply> {
    const sortieId = (await this.nervous.call('sorties.open', { title: action.request.slice(0, 500) })) as string;
    try {
      return await this.gate(sortieId, action, true, worker);
    } catch (e) {
      // F-089-T06: refused before its gate (a browser click it cannot bind): nothing ran, the sortie closes as failed.
      if (e instanceof RpcFault && e.code === REFUSED_BEFORE_GATE)
        await this.nervous
          .call('sorties.finish', { sortieId, status: 'failed', reply: e.message.slice(0, 4000) })
          .catch(() => undefined);
      throw e;
    }
  }
  private laneStarter?: LaneStarter;
  /** F-223-T06: the lane starter: while a lane is active, its next steps are proposed through the gate. */
  startLaneStarter(everyMs = 15_000): void {
    (this.laneStarter ??= new LaneStarter({
      next: async () => (await this.nervous.call('lanes.next', {})) as LaneStart[],
      act: (action) => this.act(action),
    })).start(everyMs);
  }
  /** The lanes' database, on the same connection as the order draft. */
  private laneDb(): DatabaseSync {
    this.orderDrafts();
    return this.healthDb!;
  }
  /** F-256-T13: one question to the local model, with no tool. */
  askLocal = (ask: { system: string; prompt: string }) =>
    this.routesController.explainModel().ask({ ...ask, privacy: 'local-only', route: 'local', think: false });
  private keeperRepairs?: KeeperRepairs;
  /** F-256-T13: the repairs of the project keepers, which the queues take as steps before the others. */
  private repairs = () => (this.keeperRepairs ??= new KeeperRepairs(this.laneDb(), new KeeperStore(this.laneDb())));
  private repairSteps = () =>
    this.repairs().nodes((this.home ? (readConfig(this.home).codingRepos ?? []) : []).map((r) => r.id));
  plan = () => new PlanStore(this.laneDb()).last(); // F-256-T17: the planner's newest proposals
  roleTimes = () => readRoleTimes(this.laneDb()); // F-256-T15: when each role was last seen done
  openPrSteps = readOpenPrSteps; // F-223-T11: as the queue's freeze reads them
  private laneFreezing: Promise<unknown> = Promise.resolve();
  /** The steps of a lane proposal, frozen in a pending lane; `next` is resolved here from the live work graph. */
  private async freezeLane({ next, ...rest }: Parameters<Runtime['proposeLane']>[0]) {
    let refs = rest.refs ?? [];
    if (next) {
      if (refs.length) throw new Error('Give steps or --next, not both.');
      const view = await this.liveIndexGraph();
      if (view.state !== 'ready') throw new Error('The live work graph is not available: name the steps instead.');
      const openPrs = await this.openPrSteps(view.graph.nodes);
      const taken = new Set([
        ...runningStepIds(await this.codingJobList()),
        ...this.queues().heldSteps(view.graph.nodes, new Date(), { openPrs }).taken,
        ...new Lanes(this.laneDb()).held(),
      ]);
      const repos = new Set((this.home ? (readConfig(this.home).codingRepos ?? []) : []).map((r) => r.id));
      refs = nextLaneRefs(view.graph.nodes, next, { taken, repos });
      if (!refs.length)
        throw new Error(`No ${next.category} step is ready for an agent${next.repo ? ` in ${next.repo}` : ''}.`);
    }
    return (await this.nervous.call('lanes.propose', { ...rest, refs })) as {
      laneId: string;
      steps: string[];
      runner?: string;
      model: string;
      capUsd?: number;
      jobs?: number;
      until: string;
    };
  }
  /**
   * F-223-T05: `nerv lane propose`: a pending lane and its one approval card. The card goes through the gate (Casper)
   * like any Blue action; only the owner's tap in Telegram approves it (F-223-T09).
   */
  async proposeLane(input: {
    refs?: string[];
    /** F-223-T08: the next steps of a category in Workshop order, resolved here and frozen as refs. */
    next?: LaneNext;
    runner?: string;
    model: string;
    capUsd?: number;
    jobs?: number;
    until?: string;
  }): Promise<ActReply> {
    // One at a time from the read to the stored lane, so two `--next` never freeze the same steps (F-223-T08).
    const freezing = this.laneFreezing.then(() => this.freezeLane(input));
    this.laneFreezing = freezing.catch(() => undefined);
    const card = await freezing;
    // F-223-T07: a local lane is capped by its job count, not dollars.
    const limit = card.jobs !== undefined ? `at most ${card.jobs} job(s)` : `up to $${card.capUsd!.toFixed(2)}`;
    let reply: ActReply | undefined;
    try {
      reply = await this.act({
        request:
          `Approve lane ${card.laneId}: ${card.steps.length} ${card.runner ?? 'claude-sdk'} step(s) on ${card.model}, one per ` +
          `repository at a time, ${limit}, until ${card.until}: ${card.steps.join(', ')}`,
        tool: 'lane.approve',
        args: card,
      });
    } finally {
      // With no card nobody can approve the lane: it must not hold its steps (F-223-T08).
      if (!reply?.approvalId) new Lanes(this.laneDb()).reject(card.laneId, new Date(), 'its card was not made');
    }
    // The steps the lane froze, so a --next proposal prints what it resolved.
    return Object.assign(reply, { steps: card.steps });
  }
  /** Veto-only extra seats attached by action class (F-025-T01); new seats start in shadow unless `shadow: false`. */
  private readonly startedAt = new Date();
  private _approvalsController?: RuntimeApprovals;
  private get approvalsController(): RuntimeApprovals {
    return (this._approvalsController ??= new RuntimeApprovals({
      nervous: this.nervous,
      home: this.home,
      itemLocks: this.itemLocks,
      resumeListeners: this.resumeListeners,
      startedAt: this.startedAt,
      modelCall: (method, params, timeoutMs) => this.modelCall(method, params, timeoutMs),
      bases: () => this.bases(),
      baseNames: () => this.baseNames(),
      baseHealth: () => this.baseHealth(),
      routes: () => this.routes(),
      enqueueWatchWork: (fn) => this.instrumentalityController.enqueueWatchWork(fn),
      record: (sortieId, steps, step, actionId) => this.record(sortieId, steps, step, actionId),
      githubPr: (repo, pr, opts) => this.githubPr(repo, pr, opts),
      clarificationHistory: (sortieId) => this.clarificationHistory(sortieId),
      loop: (sortieId, request, steps, context, opts) => this.loop(sortieId, request, steps, context, opts),
      alone: () => this.chatController.alone(),
      externalTools: (force) => this.externalTools(force),
      toolsProcess: () => this.toolsProcess(),
      agenda: () => this.agenda(),
    }));
  }
  useExtraSeat(spec: ExtraSeatSpec): () => void {
    return this.approvalsController.useExtraSeat(spec);
  }
  /** F-121-T04: how this base sends a part to its slicing base (`prints.slicer`); serve wires the Kaji line. */
  useRemotePrint(
    send: ((pending: PendingRemotePrint, content?: PartContent) => Promise<PrintPartReply>) | undefined,
  ): void {
    this.approvalsController.useRemotePrint(send);
  }
  /** F-087-T11: how this base reads the printer of its slicing base; serve wires the Kaji line. */
  useRemotePrinter(
    read: (base: string) => Promise<PrinterReading>,
    pause?: (base: string, words: string, id: string) => Promise<PrinterControl>,
  ): void {
    this.approvalsController.useRemotePrinter(read, pause);
  }
  /** F-087-T16: the main base's owner asked to pause this base's print; the store checks who asks and the words. */
  async pausePrinterFor(from: string, words: string, id: string): Promise<PrinterControl> {
    return (await this.approvalsController.pausePrinter(words, { from }, id)).control;
  }
  /** External/remote consultant without a vote (F-025-T03): receives only Scrolls-allowed data. */
  useRemoteConsultant(consultant: RemoteConsultant | undefined): void {
    this.approvalsController.useRemoteConsultant(consultant);
  }
  /** Free/external API seat pool (F-025-T02): rotates across actions, skips limited/unavailable seats, respects Scrolls. */
  useSeatPool(pool: SeatPool, timeoutMs = MODEL_TIMEOUT_MS): void {
    this.approvalsController.useSeatPool(pool, timeoutMs);
  }
  /**
   * The other bases' seats (F-036 phase 2), on the main base: every online enrolled base not set off, shadow unless set
   * veto. Each vote is a pending promise, so the gate waits only for the seats that count (F-052): serve and tests wire it here.
   */
  usePeerSeats(
    link: { verdict(baseId: string, ask: VerdictAsk, timeoutMs: number): Promise<PeerVerdict> },
    modes: () => Record<string, string>,
    timeoutMs = MODEL_TIMEOUT_MS,
  ) {
    this.approvalsController.usePeerSeats(link, modes, timeoutMs);
  }
  /** On the base asked: this base's Casper votes on the main base's action; no local model means no verdict (abstain). */
  async peerVerdict(ask: VerdictAsk): Promise<PeerVerdict | null> {
    return this.approvalsController.peerVerdict(ask);
  }
  private async gate(sortieId: string, action: OwnerAction, askCasper = true, worker?: WorkerLease): Promise<ActReply> {
    return this.approvalsController.gate(sortieId, action, askCasper, worker);
  }
  /** A new request to Misato (F-003): its text and every step go to the ledger, so the loop can resume later. */
  /** F-036 dispatch: while another base is the main one and online, requests go to its Misato; undefined means answer here. */
  private dispatch?: (
    message: string,
    conversation: string | undefined,
    forwarding: (base: { id: string; name: string }) => Promise<void>,
    about?: string,
  ) => Promise<ChatReply | undefined>;
  /** Forwarding to the main base (F-036); `forwarding(base)` is called just before the request goes, so this base records it (F-051). */
  setDispatch(
    fn: (
      message: string,
      conversation: string | undefined,
      forwarding: (base: { id: string; name: string }) => Promise<void>,
      about?: string,
    ) => Promise<ChatReply | undefined>,
  ) {
    this.dispatch = fn;
  }
  private pilots?: () => Pilot[];
  /** The pilot roster (F-045), read on every request so a change applies without a restart. */
  setPilots(fn: () => Pilot[]) {
    this.pilots = fn;
  }
  /** F-145: the skills store for the dashboard; no data home, no skills. A corrupt registry throws. */
  skills(): SkillOverview[] {
    return this.home ? skillsOverview(this.home) : [];
  }
  pilotRoster(): Pilot[] {
    try {
      return this.pilots?.() ?? [];
    } catch {
      return [];
    }
  }
  queueStatus(): QueueSnapshot {
    return this.requestQueue.snapshot();
  }
  /** B-441-T01: each queue's health from the supervisor's last pass; none before it runs. */
  queueHealth(): QueueHealth[] {
    return this.queueSupervisorValue?.health() ?? [];
  }
  cancelQueued(id: string): boolean {
    return this.requestQueue.cancel(id);
  }
  private _chatController?: RuntimeChat;
  private get chatController(): RuntimeChat {
    return (this._chatController ??= new RuntimeChat({
      nervous: this.nervous,
      home: this.home,
      kaji: this.kaji,
      requestQueue: this.requestQueue,
      operatorDirectoryState: this.basesController.operatorDirectoryState,
      getDispatch: () => this.dispatch,
      peerHasFeature: (id, feature) => this.peerHasFeature(id, feature),
      bases: () => this.bases(),
      baseHealth: () => this.baseHealth(),
      channelState: () => this.channelState(),
      channelFreshMs: () => this.channelFreshMs(),
      updatePostpone: (text) => this.updatePostpone?.(text),
      // A cooking timer the owner set.
      notice: (message) => this.notice(message, { level: 'urgent' }),
      toolsProcess: () => this.toolsProcess(),
      resolveOperator: (query, opts) => this.resolveOperator(query, opts),
      loop: (sortieId, request, steps, context, opts) => this.loop(sortieId, request, steps, context, opts),
      pausePrinter: (words, conversation, id) =>
        this.approvalsController.pausePrinter(words, conversation ? { conversation } : {}, id),
    }));
  }
  /** F-174-T02: the ledger's two records of a terminal (src/terminal-ledger.ts). */
  recordTerminalOpen(opening: TerminalOpening): Promise<string> {
    return this.nervous.call('terminal.opened', { ...opening }) as Promise<string>;
  }
  async recordTerminalClosed(end: TerminalEnd): Promise<void> {
    await this.nervous.call('terminal.closed', { ...end });
  }
  async recordTerminalUnknown(info: { id: string; seenAt: string }): Promise<void> {
    await this.nervous.call('terminal.unknown', { ...info });
  }
  /** F-239-T02: the questions about repositories' Git settings; the process that runs the jobs holds them. */
  readonly gitSettings: GitSettingsApi = gitSettingsOver((method, params) => this.nervous.call(method, params));
  /** F-174-T72: the ids of the open terminals, so one lost with the Mac or its host gets its end. */
  openTerminals(): Promise<OpenTerminalRecord[]> {
    return this.nervous.call('terminal.openList', {}) as Promise<OpenTerminalRecord[]>;
  }
  async saveOpenTerminal(entry: OpenTerminalRecord): Promise<void> {
    await this.nervous.call('terminal.openSave', { ...entry });
  }
  async forgetOpenTerminal(id: string): Promise<void> {
    await this.nervous.call('terminal.openForget', { id });
  }
  /** F-174-T03: where a device last had its terminal windows. */
  terminalLayout(device: string, of: LayoutOf = {}): Promise<SavedWindow[]> {
    return this.nervous.call('terminal.layout', { device, ...of }) as Promise<SavedWindow[]>;
  }
  async saveTerminalLayout(device: string, windows: SavedWindow[], screens?: string): Promise<void> {
    await this.nervous.call('terminal.saveLayout', { device, windows, ...(screens && { screens }) });
  }
  /** F-174-T68: deletes the layouts of devices that are no longer paired. */
  async forgetUnpairedLayouts(paired: string[]): Promise<void> {
    await this.nervous.call('terminal.forgetUnpaired', { paired });
  }
  /** F-174-T12: the launch buttons' commands the owner has run once. */
  terminalCommandsUsed(): Promise<string[]> {
    return this.nervous.call('terminal.usedCommands', {}) as Promise<string[]>;
  }
  async terminalCommandUsed(line: string): Promise<void> {
    await this.nervous.call('terminal.useCommand', { line });
  }
  language(): 'it' | 'en' {
    return ownerLanguage(this.home);
  }
  chat(message: string, conversation?: string, options?: ChatOptions): Promise<ChatReply> {
    return this.chatController.chat(message, conversation, options);
  }
  handsFree(message: string, conversation?: string): boolean {
    return this.chatController.handsFree(message, conversation);
  }
  /** F-250-T01: what Misato still sees of a conversation, its words only. */
  chatHistory(conversation: string) {
    return stillSeen(this.nervous, conversation);
  }
  /** F-250-T03: a page of what was said with her, before `before`. */
  chatOlder(conversation: string, before?: number) {
    return olderMessages(this, conversation, before);
  }
  /** Restore through bounded event pages, keeping the original request and the latest clarification context. */
  private async clarificationHistory(sortieId: string) {
    return this.chatController.clarificationHistory(sortieId);
  }
  private note(sortieId: string, kind: ChatNoteKind, payload: object) {
    return this.chatController.note(sortieId, kind, payload);
  }
  /** Records a step, cutting an oversized result so the event stays within its bound. */
  private async record(
    sortieId: string,
    steps: Step[],
    step: Step,
    actionId?: string,
    durationMs?: number,
    model?: string,
    tokens?: StepTokens,
  ) {
    return this.chatController.record(sortieId, steps, step, actionId, durationMs, model, tokens);
  }
  /**
   * Misato's loop: plan one action, gate it, show Misato the outcome, repeat until Misato replies or the step limit is
   * reached. When actions wait for the owner, the sortie stays open and resumes once they are decided (F-033).
   */
  private _planningController?: RuntimePlanning;
  private get planningController(): RuntimePlanning {
    return (this._planningController ??= new RuntimePlanning({
      nervous: this.nervous,
      home: this.home,
      modelCall: (method, params, timeoutMs, onUsage) => this.modelCall(method, params, timeoutMs, onUsage),
      reminderPage: (offset, limit) => this.reminderPage(offset, limit),
      note: (sortieId, kind, payload) => this.note(sortieId, kind, payload),
      record: (sortieId, steps, step, actionId, durationMs, model, tokens) =>
        this.record(sortieId, steps, step, actionId, durationMs, model, tokens),
      baseNames: () => this.baseNames(),
      revokedBases: () => this.revokedBases(),
      pilots: () => this.pilots?.() ?? [],
      externalTools: () => this.externalTools(),
      getRemoteConsultant: () => this.approvalsController.getRemoteConsultant(),
      proposePilot: (domain) => this.proposePilot(domain),
      remoteOffers: () => this.remoteOffers(),
      remotePilots: () => this.remotePilots(),
      resolveOperator: (query, opts) => this.resolveOperator(query, opts),
      spear: (id, reason) => this.spear(id, reason),
      chatOnce: (message, conversation, about, stop) =>
        this.chatController.chatOnce(message, conversation, about, stop),
      gate: (sortieId, action, askCasper, worker) => this.gate(sortieId, action, askCasper, worker),
      resumePrinter: (sortieId) =>
        this.approvalsController.resumePrinter(sortieId, async (base) =>
          (await this.remoteOffers()).some((o) => o.base === base && o.tools.includes('printer.resume')),
        ),
      toolsProcess: () => this.toolsProcess(),
    }));
  }
  private async loop(
    sortieId: string,
    message: string,
    steps: Step[],
    context: Turn[] = [],
    followup?: LoopOptions,
  ): Promise<ChatReply> {
    return this.planningController.loop(sortieId, message, steps, context, followup);
  }
  private resumeListeners: ((reply: ChatReply) => void)[] = [];
  /** Called with Misato's follow-up after a resume (Aoba sends it to the owner). */
  onResumed(listener: (reply: ChatReply) => void) {
    this.resumeListeners.push(listener);
  }
  /** What each other base said it lets the main base run there (F-036 slice 3b), from its own heartbeat. */
  private readonly offersHeard = new Map<string, { tools: string[]; at: number }>();
  notePeerOffers(baseId: string, tools: string[]) {
    this.offersHeard.set(baseId, { tools, at: Date.now() });
  }
  /** F-121-T09: what each other base said it understands on the Kaji line, from its own heartbeat. */
  private readonly featuresHeard = new Map<string, { features: string[]; at: number }>();
  notePeerFeatures(baseId: string, features: string[]) {
    this.featuresHeard.set(baseId, { features, at: Date.now() });
  }
  /** B-497-T01: the base said `feature` in a recent heartbeat. */
  peerHasFeature(baseId: string, feature: string): boolean {
    return featureHeard(this.featuresHeard.get(baseId), feature);
  }
  private _pilotsController?: RuntimePilots;
  private get pilotsController(): RuntimePilots {
    if (!this._pilotsController) {
      this._pilotsController = new RuntimePilots({
        home: this.home,
        nervous: this.nervous,
        pilotRoster: () => this.pilotRoster(),
        getPilots: () => this.pilots?.() ?? [],
        gate: (sortieId, action, intent) => this.gate(sortieId, action, intent),
        registeredPilots: (now) => this.registeredPilots(now),
        remoteOffers: () => this.remoteOffers(),
      });
    }
    return this._pilotsController;
  }
  private getPilotRegistry(): PilotRegistry {
    return this.pilotsController.getPilotRegistry();
  }
  /** Active local pilots offered to peers in Kaji heartbeats (F-045-T01). */
  offeredPilots(): PilotOffer[] {
    return this.pilotsController.offeredPilots();
  }
  /** Records pilots offered by an enrolled peer in its Kaji heartbeat (F-045-T01). */
  notePeerPilots(baseId: string, pilots: PilotOffer[], now = Date.now()): void {
    this.pilotsController.notePeerPilots(baseId, pilots, now);
  }
  /** Bases online now with something on offer: what Misato may send with kaji.run. */
  /**
   * F-045 detection: after PILOT_THRESHOLD requests in one domain within 30 days that no pilot fitted, NERV proposes a
   * pilot for it on a card (owner-only pilots.create). Not again while that card waits, nor for 30 days after a no.
   */
  proposePilot(domain: string, now = new Date()): Promise<boolean> {
    return this.pilotsController.proposePilot(domain, now);
  }
  private readonly testToolsEntry?: URL;
  private readonly testToolsRetryPausesMs?: readonly number[];
  private readonly testToolsLog?: (message: string) => void;
  private closed = false;
  private toolsClient?: ProcessClient;
  /** The tools process, started the first time a granted MCP tool is needed (F-021). */
  private toolsProcess(): ProcessClient {
    if (!this.toolsClient) {
      if (this.closed) throw new RpcFault(PROCESS_GONE, 'tools process unavailable.');
      this.toolsClient = new ProcessClient(
        this.testToolsEntry ?? new URL('./tools-process.ts', import.meta.url),
        this.home ? [this.home] : [],
        'tools',
        30_000,
        STARTUP_MS,
        {
          retryPausesMs: this.testToolsRetryPausesMs ?? TOOLS_RETRY_PAUSES_MS,
          ...(this.testToolsLog ? { log: this.testToolsLog } : {}),
        },
      );
    }
    return this.toolsClient;
  }
  private alertPoller?: AlertPoller;
  /** F-122-T04: reads each configured alert producer at its interval and hands every read to the ledger. */
  startAlerts(everyMs = 5_000): void {
    const home = this.home;
    if (!home || this.alertPoller) return;
    this.alertPoller = new AlertPoller({
      producers: () => readConfig(home).alerts?.producers ?? [],
      read: (p) =>
        readGrantedAlerts(p, { externalTools: () => this.externalTools(), toolsProcess: () => this.toolsProcess() }),
      ingest: (server, read) =>
        this.nervous.call('alerts.ingest', { instance: server, ...read, language: readConfig(home).language }),
    });
    this.alertPoller.start(everyMs);
  }
  private modelTimer?: NodeJS.Timeout;
  /** F-259-T03: the Claude models are read about once a day (looked at every hour); a failure keeps the last list. */
  startModelDiscovery(everyMs = 3_600_000): void {
    const home = this.home;
    if (!home || this.modelTimer) return;
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        await refreshClaudeModels({
          home,
          now: new Date(),
          language: readConfig(home).language,
          notice: (message) =>
            this.notice(message, { level: 'important' }).catch((e: unknown) =>
              console.error(
                `Claude model list saved, but its notice of a new model failed (nerv models shows it): ${e instanceof Error ? e.message : 'unknown'}`,
              ),
            ),
          list: async () =>
            ((await this.brain.call('models.discover', {}, 40_000)) as { models: ListedModel[] | null }).models,
        });
      } catch (e) {
        console.error(
          `Claude model list not updated, the last one stays: ${e instanceof Error ? e.message : 'unknown'}`,
        );
      } finally {
        busy = false;
      }
    };
    this.modelTimer = setInterval(() => void tick(), everyMs);
    void tick();
  }
  modelLists(): ModelLists {
    return this.home ? readModelLists(this.home) : {};
  }
  /** F-147: the coordinator's live index for the dashboard card, through the read grants and the tools process. */
  modules(): Promise<ModuleRow[]> {
    return readModules({
      home: this.home,
      toolsProcess: () => this.toolsProcess(),
      alertReads: async () => (await this.nervous.call('alerts.reads')) as { instance: string; okAt: string | null }[],
    });
  }
  async setModule(id: string, on: boolean): Promise<ModuleRow[]> {
    if (!this.home) throw new Error('No NERV home: modules live in its config.json.');
    setModuleOn(this.home, id, on);
    return this.modules();
  }
  async regrantTools(): Promise<RegrantResult> {
    if (!this.home) throw new Error('No NERV home: tool grants live in its config.json.');
    const res = await regrantChangedTools({
      home: this.home,
      listTools: async (srv) => {
        const c = connectWithToken(this.home!, srv);
        try {
          return await c.listTools();
        } finally {
          c.close();
        }
      },
    });
    this.externalCache = undefined;
    return res;
  }
  /** F-131-T01: the saved quick commands, each marked available or why not. */
  quickCommands(): Promise<QuickCommandView[]> {
    return this.home ? listQuickCommands(this.home, (f) => this.externalTools(f)) : Promise.resolve([]);
  }
  saveQuickCommands(list: unknown): Promise<QuickCommandView[]> {
    if (!this.home) throw new Error('No NERV home: quick commands live in its config.json.');
    return saveQuickCommands(this.home, list, (f) => this.externalTools(f));
  }
  /** F-131-T01: one saved command, by id only, as an owner action through the gate (reads only, never a card). */
  runQuickCommand(id: string, timeoutMs?: number): Promise<QuickRunReply> {
    if (!this.home) throw new UnknownQuickCommand('No NERV home: quick commands live in its config.json.');
    return runQuickCommand(
      {
        home: this.home,
        nervous: this.nervous,
        toolsProcess: () => this.toolsProcess(),
        externalTools: (f) => this.externalTools(f),
        gate: (sortieId, action) => this.gate(sortieId, action),
      },
      id,
      timeoutMs,
    );
  }
  liveIndex(): Promise<LiveIndexView> {
    return readLiveIndex({ home: this.home, toolsProcess: () => this.toolsProcess() });
  }
  liveIndexGraph(query?: LiveIndexGraphQuery, part?: 'open' | 'done'): Promise<LiveIndexGraphView> {
    return readLiveIndexGraph({ home: this.home, toolsProcess: () => this.toolsProcess() }, query, part);
  }
  liveIndexSearch(query: unknown, scope?: unknown): Promise<LiveIndexSearchView> {
    return readLiveIndexSearch({ home: this.home, toolsProcess: () => this.toolsProcess() }, query, scope);
  }
  liveIndexRecord(ref: unknown): Promise<LiveIndexRecordView> {
    return readLiveIndexRecord({ home: this.home, toolsProcess: () => this.toolsProcess() }, ref);
  }
  /** F-164-T11: a step's open proposals, from the live index. */
  liveIndexProposals(ref: unknown): Promise<LiveIndexProposalsView> {
    return readLiveIndexProposals({ home: this.home, toolsProcess: () => this.toolsProcess() }, ref);
  }
  /** F-164-T25: the solution's areas in order with progress, from the live index. */
  liveIndexAreas(): Promise<LiveIndexAreasView> {
    return readLiveIndexAreas({ home: this.home, toolsProcess: () => this.toolsProcess() });
  }

  liveIndexRunway(): Promise<LiveIndexRunwayView> {
    return readLiveIndexRunway({ home: this.home, toolsProcess: () => this.toolsProcess() });
  }
  /** F-149-T06: merged PRs per week and project, from the live index. */
  liveIndexMerged(): Promise<import('./workshop-merged.ts').LiveIndexMergedView> {
    return readLiveIndexMerged({ home: this.home, toolsProcess: () => this.toolsProcess() });
  }
  private landingTrains?: LandingZoneReader;
  /** The serving process's own connection for the Landing zone's reads; null for a store in memory. */
  private landingDb(): DatabaseSync | null {
    if (this.database === ':memory:') return null;
    this.orderDrafts();
    return this.healthDb!;
  }
  /** F-241-T03: the review class kept when NERV opened a PR; undefined for another. */
  prReviewClass = (repo: string, pr: number) => storedReviewClass(this.landingDb(), repo, pr);
  /** F-191-T03: the merge trains of the solution's repositories in the coding allowlist, read through gh. */
  landingZone(named: readonly { repo: string; pr: number }[] = []): Promise<LandingZoneView> {
    // F-191-T13: NERV's own landings (src/lander.ts) show before a lander holds their repository, and a change re-reads.
    const own = () => readOwnLandings(this.landingDb());
    this.landingTrains ??= new LandingZoneReader(undefined, undefined, undefined, own, this.prReviewClass);
    return this.landingTrains.read(
      {
        allowlist: () => (this.home ? (readConfig(this.home).codingRepos ?? []) : []).map((r) => r.id),
        solution: async () => {
          const view = await this.liveIndexGraph();
          if (view.state === 'ready') return view.graph.repos.map((r) => r.id);
          throw new Error('reason' in view ? view.reason : `the live index is ${view.state}`);
        },
      },
      named,
    );
  }
  private prStates?: PrStateReader;
  /** F-191-T05: a PR's state for its buttons, on a repository of the solution (the work graph) in codingRepos. */
  githubPr(repo: string, pr: number, opts: { fresh?: boolean } = {}): Promise<PrStateView> {
    this.prStates ??= new PrStateReader();
    return this.prStates.read(
      repo,
      pr,
      {
        allowlist: () => (this.home ? (readConfig(this.home).codingRepos ?? []) : []).map((r) => r.id),
        solution: async () => {
          const view = await this.liveIndexGraph();
          if (view.state === 'ready') return view.graph.repos.map((r) => r.id);
          throw new Error('reason' in view ? view.reason : `the live index is ${view.state}`);
        },
      },
      opts,
    );
  }

  /** F-170-T24: the median PR lead time, from the live index. */
  liveIndexLanding(): Promise<import('./workshop-landing.ts').LiveIndexLandingView> {
    return readLiveIndexLanding({ home: this.home, toolsProcess: () => this.toolsProcess() });
  }
  /** F-171-T01: the agenda of the day in the owner's time zone; with no jobs list, no running jobs. */
  /** F-164-T12: the batches `count` queues would freeze now. */
  queuePreview(count: number): Promise<QueuePreviewView> {
    return readQueuePreview({ home: this.home, toolsProcess: () => this.toolsProcess() }, count);
  }
  async agenda(): Promise<AgendaView> {
    const jobs = await this.codingJobList().catch(() => []);
    const day = localClock(new Date(), this.scheduleSettings().timeZone).date;
    return readAgenda({ home: this.home, toolsProcess: () => this.toolsProcess() }, { day, jobs });
  }
  liveIndexHealth(): Promise<import('./workshop-health.ts').LiveIndexHealthView> {
    return readLiveIndexHealth({ home: this.home, toolsProcess: () => this.toolsProcess() });
  }
  liveIndexGaps(): Promise<import('./workshop-gaps.ts').LiveIndexGapsView> {
    return readLiveIndexGaps({ home: this.home, toolsProcess: () => this.toolsProcess() });
  }
  /** F-164-T15: the solution order from the live index (coordinator `solution_order`), not the checkout. */
  liveIndexOrder(): Promise<SolutionOrderView> {
    return readLiveIndexOrder({ home: this.home, toolsProcess: () => this.toolsProcess() });
  }
  async proposeOrder(input: unknown): Promise<OrderProposal> {
    const checkout = this.home ? readConfig(this.home).solution?.checkout : undefined;
    if (!checkout)
      throw new Error(
        'No coordinator checkout configured. Add "solution": {"checkout": "/absolute/path/to/coordinator"} to config.json.',
      );
    return proposeFromOrigin({ checkout, ...parseReorderRequest(input) });
  }
  /** F-164-T26: the pins (B-630: the closed ones left out), area positions and area order as origin has them now. */
  async liveIndexPositions() {
    return withOpenPins(showPositionsFromOrigin({ checkout: this.solutionCheckout() }), await this.liveIndexGraph());
  }
  async proposePositions(input: unknown): Promise<PositionsProposal> {
    return proposePositionsFromOrigin({ checkout: this.solutionCheckout(), ...parsePositionsRequest(input) });
  }
  /** F-169-T04: checks owner notes against their repositories' origin before the Orange card. */
  async proposeNotes(
    input: unknown,
  ): Promise<{ ok: true; title: string; repos: string[] } | { ok: false; message: string }> {
    return proposeNotesFromOrigin({ checkout: this.solutionCheckout(), ...parseNotesPrRequest(input) });
  }
  /**
   * F-185-T03: a runner proposed for steps from the Gauntlet coding pack (F-155 selector, the CLI's 0.9 threshold and
   * 30-day age limit); it writes nothing: the client posts the owner's card.
   */
  async suggestRunners(input: unknown): Promise<ReturnType<typeof suggestRunnersFromEvidence>> {
    return suggestRunnersFromEvidence(input, this.home);
  }
  /** F-169-T07: checks a new record's project against its origin before the Orange card. */
  async proposeNewRecord(
    input: unknown,
  ): Promise<{ ok: true; id: string; title: string } | { ok: false; message: string }> {
    return proposeNewRecordFromOrigin({ checkout: this.solutionCheckout(), ...parseNewRecordRequest(input) });
  }
  async proposeAreaEdit(input: unknown): Promise<AreaEditProposal> {
    return proposeAreaEditFromOrigin({ checkout: this.solutionCheckout(), ...parseAreaEditRequest(input) });
  }
  private solutionCheckout(): string {
    const checkout = this.home ? readConfig(this.home).solution?.checkout : undefined;
    if (!checkout)
      throw new Error(
        'No coordinator checkout configured. Add "solution": {"checkout": "/absolute/path/to/coordinator"} to config.json.',
      );
    return checkout;
  }
  private externalCache?: ExternalToolsCache;
  /**
   * Granted MCP tools Misato may use now (F-021): only those whose description still has the fingerprint they were
   * granted with; a changed or missing one is left out, with the reason, for `nerv tools` and the dashboard.
   */
  async externalTools(force = false): Promise<ExternalTools> {
    const res = await loadExternalTools({
      home: this.home,
      force,
      cache: this.externalCache,
      toolsProcess: () => this.toolsProcess(),
    });
    this.externalCache = res.cache;
    return res.value;
  }
  /** Every enrolled base by id and name (this one included), for Casper and the consultant (B-012); none without the Kaji line. */
  async revokedBases(): Promise<{ id: string; name: string }[]> {
    try {
      return (await this.bases())
        .filter((b) => b.status === 'revoked')
        .slice(0, 20)
        .map((b) => ({ id: b.baseId.slice(0, 16), name: b.name.slice(0, 60) }));
    } catch {
      return [];
    }
  }
  async baseNames(): Promise<{ id: string; name: string }[]> {
    try {
      return (await this.bases())
        .filter((b) => b.status === 'enrolled')
        .slice(0, 20)
        .map((b) => ({ id: b.baseId.slice(0, 16), name: b.name.slice(0, 60) }));
    } catch {
      return [];
    }
  }
  private _dispatchController?: RuntimeDispatch;
  private get dispatchController(): RuntimeDispatch {
    if (!this._dispatchController) {
      this._dispatchController = new RuntimeDispatch({
        home: this.home,
        kaji: this.kaji,
        offersHeard: this.offersHeard,
        bases: () => this.bases(),
        ask: (ask) => this.ask(ask),
        act: (action) => this.act(action),
      });
    }
    return this._dispatchController;
  }
  /** Attaches the negotiated WorkerLink so selection sees peer offers and orchestrated jobs can invoke worker.infer/run. */
  useWorkerLink(link: WorkerLink): void {
    this.dispatchController.useWorkerLink(link);
  }
  /** Independent inference endpoint and execution worker selection (F-006-T02, F-006-T08). */
  async selectExecution(
    req: OrchestrationRequest,
    basesOverride?: readonly EnrolledBaseCandidate[],
  ): Promise<OrchestrationSelection> {
    return this.dispatchController.selectExecution(req, basesOverride);
  }
  private remoteEndpointDegraded(): string[] {
    return this.dispatchController.remoteEndpointDegraded();
  }
  /** Serves a signed worker.infer request through this base's own loopback S² server after strict authorization. */
  async serveRemoteInference(callerBaseId: string, req: WorkerInferRequest): Promise<WorkerInferReply> {
    return this.dispatchController.serveRemoteInference(callerBaseId, req);
  }
  /** Calls an enrolled Tailscale remote inference endpoint over WorkerLink with no silent fallback. */
  async inferRemote(
    targetBaseId: string,
    req: Omit<WorkerInferRequest, 'callerBaseId' | 'targetBaseId'>,
    timeoutMs = MODEL_TIMEOUT_MS,
  ): Promise<WorkerInferReply> {
    return this.dispatchController.inferRemote(targetBaseId, req, timeoutMs);
  }
  /** Joins independent inference and worker selection at execution time with structured provenance and zero fallback. */
  async runOrchestratedJob(input: {
    orchestration: OrchestrationRequest;
    ask: { prompt: string; system?: string; maxTokens?: number; temperature?: number };
    execute?: (
      inference: WorkerInferReply,
      selection: OrchestrationSelection,
      provenance: OrchestratedProvenance,
    ) => Promise<unknown>;
    cloudTransport?: (req: {
      model: string;
      prompt: string;
      system?: string;
      maxTokens?: number;
      temperature?: number;
    }) => Promise<WorkerInferReply>;
    item?: Omit<RunItem, 'request'> & { request?: string };
    timeoutMs?: number;
    basesOverride?: readonly EnrolledBaseCandidate[];
  }): Promise<{
    selection: OrchestrationSelection;
    inference: WorkerInferReply;
    execution?: unknown;
    provenance: OrchestratedProvenance;
  }> {
    return this.dispatchController.runOrchestratedJob(input);
  }
  private _peersController?: RuntimePeers;
  private get peersController(): RuntimePeers {
    if (!this._peersController) {
      this._peersController = new RuntimePeers({
        nervous: this.nervous,
        offersHeard: this.offersHeard,
        featuresHeard: this.featuresHeard,
        resumeListeners: this.resumeListeners,
        getSelfKey: () => this.selfKey,
        bases: () => this.bases(),
        getPilotRegistry: () => this.getPilotRegistry(),
        pilotRoster: () => this.pilotRoster(),
        act: (action, worker) => this.act(action, worker),
        externalTools: () => this.externalTools(),
        toolsProcess: () => this.toolsProcess(),
        language: () => this.language(),
      });
    }
    return this._peersController;
  }
  async remoteOffers(): Promise<RemoteOffer[]> {
    return this.peersController.remoteOffers();
  }
  /** Pilots registered across this base and online enrolled peer bases (F-045-T01). */
  async registeredPilots(now = Date.now()): Promise<RegisteredPilot[]> {
    return this.peersController.registeredPilots(now);
  }
  /** Pilots offered by online enrolled peer bases (F-045-T01). */
  async remotePilots(now = Date.now()): Promise<{ base: string; name: string; pilots: PilotOffer[] }[]> {
    return this.peersController.remotePilots(now);
  }
  /**
   * Sends the actions queued by kaji.run (F-036 slice 3b), oldest first, each with the same id every time until it reached
   * the base (which runs it once through its own gate and remembers the id). The result reaches the owner as a follow-up.
   */
  startOutbox(
    send: (
      base: string,
      item: RunItem,
      dispatching: () => Promise<void>,
    ) => Promise<{ reached: boolean; result?: unknown; refused?: string }>,
    everyMs = 3000,
    cancel?: (base: string, id: string, reason: string) => Promise<{ status: string; result?: unknown }>,
  ) {
    this.peersController.startOutbox(send, everyMs, cancel);
  }
  /** On the base asked (F-036 slice 3b): an action the main base sent, run once per id, only if this base offers it, and
     always through this base's own gate (it may run, ask the owner with a card, or refuse). */
  readonly worker = {
    cancel: async (owner: string, id: string, reason: string, ownerKey: string) =>
      (await this.nervous.call('worker.cancel', { owner, id, reason, key: this.selfKey, ownerKey })) as {
        status: string;
        result?: unknown;
      },
    open: async (owner: string, session: string, key: string, ownerKey: string) => {
      if (this.selfKey && this.selfKey !== key) throw new Error('Worker key differs.');
      this.selfKey = key;
      return (await this.nervous.call('worker.open', { owner, session, key, ownerKey })) as {
        epoch: number;
        cursor: number;
      };
    },
    close: async (owner: string, session: string) => {
      await this.nervous.call('worker.close', { owner, session });
    },
    run: (owner: string, item: RunItem, context: WorkerContext) =>
      this.runFromPeer(owner, item, this.home ? (readConfig(this.home).kaji?.offers ?? []) : [], context),
    infer: (owner: string, req: WorkerInferRequest) => this.serveRemoteInference(owner, req),
  };
  async runFromPeer(from: string, item: RunItem, offered: string[], context: WorkerContext): Promise<unknown> {
    return this.peersController.runFromPeer(from, item, offered, context);
  }

  /** Resumes every Misato sortie whose wait is over; each is claimed once in the ledger, so two sweeps never resume twice. */
  async sweep(): Promise<void> {
    return this.approvalsController.sweep();
  }
  /** Decisions can come from anywhere (CLI approve, expiry): a periodic sweep catches those the coordinator did not see. */
  startResumer(everyMs = 2000) {
    this.approvalsController.startResumer(everyMs);
  }
  /**
   * B-013: sorties a previous run of the service left half done (cut off by a restart, not waiting for the owner) are
   * closed as interrupted, and the owner is told what had run. Not resumed: an action cut off mid-way may or may not have
   * happened, so the owner decides whether to ask again.
   */
  async closeInterrupted(): Promise<number> {
    return this.approvalsController.closeInterrupted();
  }
  private _instrumentalityController?: RuntimeInstrumentality;
  private get instrumentalityController(): RuntimeInstrumentality {
    if (!this._instrumentalityController) {
      this._instrumentalityController = new RuntimeInstrumentality({
        home: this.home,
        nervous: this.nervous,
        storeApi: this,
        modelCall: (method, params, timeoutMs) => this.modelCall(method, params, timeoutMs),
        warmModel: (moment) => this.warmModel(moment),
        gate: (sortieId, action, intent) => this.gate(sortieId, action, intent),
        note: (sortieId, kind, payload) => this.note(sortieId, kind, payload),
        loop: (sortieId, request, steps, earlier, options) => this.loop(sortieId, request, steps, earlier, options),
        routes: () => this.routes(),
      });
    }
    return this._instrumentalityController;
  }
  /**
   * Instrumentality (F-022): Misato's exchanges since the last episode → a summary (kept) and candidate facts, each
   * proposed as a memory.remember card. Facts already known are skipped. The ledger is never changed.
   */
  async consolidate(
    now = new Date(),
    runId?: string,
  ): Promise<{ summary?: string; exchanges: number; proposed: number; skipped: number; error?: string }> {
    return this.instrumentalityController.consolidate(now, runId);
  }
  private readonly kajiListeners = new Set<() => void | Promise<void>>();
  /** The scheduler-process side of the Kaji link's registry. */
  readonly kaji: RegistryPort = {
    bases: async () => (await this.nervous.call('kaji.bases')) as BaseEntry[],
    records: async () => (await this.nervous.call('kaji.records')) as SignedRecord[],
    add: async (records) => {
      const added = (await this.nervous.call('kaji.add', { records })) as number;
      if (added > 0) await Promise.all([...this.kajiListeners].map((fn) => fn()));
      return added;
    },
    seen: async (updates) => {
      await this.nervous.call('kaji.seen', { updates });
    },
    lastSeen: async () => (await this.nervous.call('kaji.lastSeen')) as Record<string, string>,
    main: async () => ((await this.nervous.call('kaji.main')) as string | null) ?? undefined,
    reachability: async (baseId, ok, at) => {
      await this.nervous.call('milestones.health', { scope: 'base', subject: baseId, ok, at });
    },
    onChange: (listener) => {
      this.kajiListeners.add(listener);
      return () => {
        this.kajiListeners.delete(listener);
      };
    },
  };
  private selfKey?: string;
  private _basesController?: RuntimeBases;
  private get basesController(): RuntimeBases {
    return (this._basesController ??= new RuntimeBases({
      home: this.home,
      kaji: this.kaji,
      getSelfKey: () => this.selfKey,
      setSelfKey: (publicKey) => {
        this.selfKey = publicKey;
      },
      health: () => this.health(),
      channelFreshMs: () => this.channelFreshMs(),
    }));
  }
  /** Marks which entry is this base (by its public key) for the dashboard, and optionally holds its signing key. */
  setBaseKey(publicKey: string, privateKey?: KeyObject) {
    this.basesController.setBaseKey(publicKey, privateKey);
  }
  ownOperatorEntry(): SignedOperatorEntry | undefined {
    return this.basesController.ownOperatorEntry();
  }
  notePeerOperator(baseId: string, entry: SignedOperatorEntry, bases?: BaseEntry[]): void {
    this.basesController.notePeerOperator(baseId, entry, bases);
  }
  async operators(): Promise<PublicOperatorInfo[]> {
    return this.basesController.operators();
  }
  async resolveOperator(query: string, options?: { excludeSelf?: boolean }): Promise<OperatorResolution> {
    return this.basesController.resolveOperator(query, options);
  }
  setChannelState(read: () => ChannelState) {
    this.basesController.setChannelState(read);
  }
  private updatePostpone?: (text: string) => { postponed: boolean; reply?: string } | undefined;
  /** F-102-T02: "aspetta"/"wait" in chat postpones an announced automatic update, answered before planning. */
  setUpdatePostpone(fn: (text: string) => { postponed: boolean; reply?: string } | undefined) {
    this.updatePostpone = fn;
  }
  /** An owner notice into the inbox: every channel (Telegram, web push, dashboard) delivers it from there, once. */
  /**
   * F-135-T03: whether the part that delivers reminders lives: the nervous process answers its ping within 5 s and its
   * scheduler finished a tick in the last minute. The Kaji heartbeat stops while it does not.
   */
  async deliveryAlive(): Promise<boolean> {
    try {
      const p = (await this.nervous.call('runtime.ping', {}, 5000)) as { tick?: unknown };
      return typeof p.tick !== 'number' || Date.now() - p.tick < 60_000;
    } catch {
      return false;
    }
  }
  async notice(message: string, options: { beforeStop?: boolean } & NoticeWay): Promise<void> {
    // F-133 review: a notice written just before NERV stops goes to Telegram at once, not push first.
    // B-454-T03: an inbox-only notice is never pushed nor sent to Telegram.
    await this.nervous.call('inbox.brief', {
      message,
      ...(options.beforeStop ? { beforeStop: true } : {}),
      ...(options.inboxOnly ? { inboxOnly: true } : {}),
      ...(options.level ? { level: options.level } : {}),
    });
  }
  channelState(): ChannelState {
    return this.basesController.channelState();
  }
  setDashboardOrigin(...how: Parameters<RuntimeBases['setDashboardOrigin']>) {
    this.basesController.setDashboardOrigin(...how);
  }
  dashboardOrigin(): string | undefined {
    return this.basesController.dashboardOrigin();
  }
  dashboards() {
    return this.basesController.dashboards();
  }
  notePeerDashboard(baseId: string, origin: string | null) {
    return this.basesController.notePeerDashboard(baseId, origin);
  }
  notePeerChannel(baseId: string, channel: HeardChannel | null) {
    this.basesController.notePeerChannel(baseId, channel);
  }
  notePeerHealth(baseId: string, health: HeardHealth) {
    this.basesController.notePeerHealth(baseId, health);
  }
  notePeerReachable(baseId: string, peers: string[], at?: string) {
    this.basesController.notePeerReachable(baseId, peers, at);
  }
  /** This base's health as it reports it to its peers: degraded with the reasons doctor and status give. */
  async baseHealth(): Promise<BaseHealth> {
    return this.basesController.baseHealth();
  }
  private _evaPool?: EvaPool;
  get evaPool(): EvaPool {
    return (this._evaPool ??= new EvaPool(
      (this.home ? readConfig(this.home).eva?.limits : undefined) ?? defaultEvaLimits(),
    ));
  }
  async evaInstances(): Promise<EvaInstancesSnapshot> {
    const enrolled = (await this.bases().catch(() => [])).filter((b) => b.status !== 'revoked');
    const selfBase = enrolled.find((b) => b.self);
    const localMachine: EvaMachineInstances = {
      machineId: selfBase?.baseId ?? 'local',
      machineName: selfBase?.name ?? 'this machine',
      self: true,
      online: true,
      reported: true,
      limits: this.evaPool.limits,
      instances: this.evaPool.instances(),
    };
    const peers: EvaMachineInstances[] = enrolled
      .filter((b) => !b.self)
      .map((b) => ({
        machineId: b.baseId,
        machineName: b.name,
        self: false,
        online: b.online,
        reported: false,
        instances: [],
      }));
    return { machines: [localMachine, ...peers] };
  }
  private linkMetricsProvider?: () => BaseLinkMetrics[];
  private memoryHealthThresholds: HealthThresholds = { ...DEFAULT_HEALTH_THRESHOLDS };
  setLinkMetricsProvider(provider: () => BaseLinkMetrics[]): void {
    this.linkMetricsProvider = provider;
  }
  healthMetrics(): HealthMetricsSnapshot {
    const recentSamples = (() => {
      if (this.database === ':memory:') return [];
      const db = new DatabaseSync(this.database);
      try {
        db.exec('PRAGMA busy_timeout = 5000');
        return new HealthSampleStore(db).list(60);
      } finally {
        db.close();
      }
    })();
    const latestSample = recentSamples[0] ?? null;
    const links = this.linkMetricsProvider ? this.linkMetricsProvider() : [];
    const thresholds = this.home
      ? (readConfig(this.home).health?.thresholds ?? this.memoryHealthThresholds)
      : this.memoryHealthThresholds;
    const warnings = evaluateHealthWarnings(latestSample, links, thresholds);
    return {
      latestSample,
      recentSamples,
      links,
      thresholds,
      warnings,
    };
  }
  setHealthThresholds(thresholds: unknown): HealthThresholds {
    if (this.home) return persistHealthThresholds(this.home, thresholds);
    this.memoryHealthThresholds = validateHealthThresholds(thresholds);
    return this.memoryHealthThresholds;
  }
  private memorySchedule: ScheduleSettings = {
    brief: '08:00',
    timeZone: 'Europe/Rome',
    channelFreshSeconds: DEFAULT_CHANNEL_FRESH_SECONDS,
  };
  /** NERV's quiet hours, as stall and stuck-queue notices use them (B-435-T04). */
  quietHours(now = new Date()): boolean {
    return watchQuiet(
      now,
      this.scheduleSettings().timeZone,
      this.home ? readConfig(this.home).watch?.quietHours : undefined,
    );
  }
  scheduleSettings(): ScheduleSettings {
    if (!this.home) return { ...this.memorySchedule };
    const cfg = readConfig(this.home);
    return {
      brief: cfg.brief?.at ?? 'off',
      timeZone: cfg.timeZone,
      channelFreshSeconds: cfg.channelFreshSeconds ?? DEFAULT_CHANNEL_FRESH_SECONDS,
    };
  }
  setScheduleSettings(patch: unknown): ScheduleSettings {
    const p = patch as Record<string, unknown>;
    const keys = p && typeof p === 'object' && !Array.isArray(p) ? Object.keys(p) : [];
    if (!keys.length || keys.some((k) => !['brief', 'timeZone', 'channelFreshSeconds'].includes(k)))
      throw new Error('Give one or more of brief, timeZone and channelFreshSeconds.');
    // Every field is checked before any is saved, so a refused request changes nothing.
    const brief = 'brief' in p ? p.brief : undefined;
    if (
      brief !== undefined &&
      (typeof brief !== 'string' || (brief !== 'off' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(brief)))
    )
      throw new Error('brief must be HH:MM or off.');
    const timeZone = 'timeZone' in p ? validateTimeZone(p.timeZone) : undefined;
    const fresh = 'channelFreshSeconds' in p ? validateChannelFresh(p.channelFreshSeconds) : undefined;
    if (this.home && this.common) {
      // F-110-T05: on a linked base an edit here is this base's override; common values come only from the main base.
      const now = this.scheduleSettings();
      this.common.overrideChanged(
        { 'brief.at': brief as string | undefined, timeZone, channelFreshSeconds: fresh },
        { 'brief.at': now.brief, timeZone: now.timeZone, channelFreshSeconds: now.channelFreshSeconds },
      );
    } else if (this.home) {
      if (brief !== undefined) setSchedule(this.home, { brief });
      if (timeZone !== undefined) setTimeZone(this.home, timeZone);
      if (fresh !== undefined) setChannelFresh(this.home, fresh);
    } else
      this.memorySchedule = {
        brief: brief ?? this.memorySchedule.brief,
        timeZone: timeZone ?? this.memorySchedule.timeZone,
        channelFreshSeconds: fresh ?? this.memorySchedule.channelFreshSeconds,
      };
    return this.scheduleSettings();
  }
  private common?: CommonSettingsService;
  /** F-110-T05: set by `serve` on a linked base; without it the settings routes write config.json as before. */
  useCommonSettings(service: CommonSettingsService): void {
    this.common = service;
  }
  async commonSettings(): Promise<CommonSettingsView | undefined> {
    return this.common?.view();
  }
  async setCommonSettings(values: unknown): Promise<{ seq: number; took: number }> {
    if (!this.common) throw new CommonSettingsRefused(404, 'not_linked', 'this base is not on the Kaji line.');
    return this.common.change(values);
  }
  /** F-110-T05: a schedule saved from this base's dashboard is its override when it differs from the one in force. */
  overrideUpdateSchedule(schedule: UpdateSchedule | undefined): void {
    if (!this.home || !this.common || !schedule) return;
    const now = readConfig(this.home).updatePolicy?.schedule ?? DEFAULT_UPDATE_SCHEDULE;
    this.common.overrideChanged({ 'updatePolicy.schedule': schedule }, { 'updatePolicy.schedule': now });
  }
  /** F-110-T04: the Telegram freshness window the doctor, status and bases read, from the saved setting. */
  channelFreshMs(): number {
    return this.scheduleSettings().channelFreshSeconds * 1000;
  }
  private memoryLanguage?: LanguageCode;
  languageSettings(): { language: LanguageCode } {
    return { language: this.home ? readConfig(this.home).language : (this.memoryLanguage ?? 'en') };
  }
  setLanguage(language: unknown): { language: LanguageCode } {
    const valid = validateLanguage(language);
    if (this.home) persistLanguage(this.home, valid);
    else this.memoryLanguage = valid;
    return { language: valid };
  }
  async bases() {
    return this.basesController.bases();
  }
  /** The owner's main base as this base sees it (F-036 phase 2): whether it is this base and whether it is online now. */
  async mainBase(): Promise<{ baseId: string; self: boolean; online: boolean } | undefined> {
    return this.basesController.mainBase();
  }
  setRemoteSortie(loader: RemoteSortieLoader): void {
    this.basesController.setRemoteSortie(loader);
  }
  async remoteSortie(baseId: string, sortieId: string) {
    return this.basesController.remoteSortie(baseId, sortieId);
  }
  readonly lilith = {
    list: async () => (await this.nervous.call('memory.list', { limit: 200 })) as Fact[],
    episodes: async () => (await this.nervous.call('memory.episodes', { limit: 10 })) as Episode[],
    add: async (text: string) => (await this.nervous.call('memory.add', { text })) as Fact,
    edit: async (id: string, text: string) =>
      (await this.itemLocks.withLock(`fact:${id}`, () =>
        this.nervous.call('memory.edit', { id, text }),
      )) as Fact | null,
    forget: async (id: string) =>
      (await this.itemLocks.withLock(`fact:${id}`, () => this.nervous.call('memory.forget', { id }))) as boolean,
    share: async (id: string, shareable: boolean) =>
      (await this.itemLocks.withLock(`fact:${id}`, () =>
        this.nervous.call('memory.share', { id, shareable }),
      )) as Fact | null,
    history: async (id: string) => (await this.nervous.call('memory.history', { id })) as unknown[],
  };
  /** F-144-T03: the brain loads the local model now (skipped when resident, busy or during an image run); the outcome goes to the log only,
   and a failure never reaches the caller. */
  async warmModel(moment: string): Promise<void> {
    try {
      // F-144-T06: held by an image run, it tries again when the run ends (at most 30 minutes).
      const outcome = await warmWhenFree(
        async () => ((await this.brain.call('model.warm', {}, 200_000)) as { outcome: WarmOutcome }).outcome,
      );
      console.error(`Local model warm-up (${moment}): ${outcome}.`);
    } catch {
      console.error(`Local model warm-up (${moment}): the brain did not answer.`);
    }
  }
  /**
   * Hyuga's brief (F-003, F-028), written into the inbox once a local day at its time, so every channel delivers it from
   * there (Telegram, the menu-bar app, the dashboard) and none sends it twice. The schedule is read on every tick, so a
   * change by chat applies within a minute. `initial` is the last brief sent before briefs lived in the inbox.
   */
  startBrief(
    schedule: () => { at: string; timeZone: string; language: 'it' | 'en'; base?: string } | undefined,
    initial?: string,
    everyMs = 60_000,
  ) {
    this.instrumentalityController.startBrief(schedule, initial, everyMs);
  }
  /** One serial proactive attempt; admission, claim and planner reservations are durable in A. */
  checkWatch(): Promise<ChatReply | null> {
    return this.instrumentalityController.checkWatch();
  }
  /**
   * F-054-T04: the model routes' outages and recoveries for the chronicle. The brain keeps route health in memory; once a
   * minute its view is read and a route down, or back after being down, is recorded with the time it changed. A flap
   * shorter than the poll is not recorded.
   */
  async logRoutes(): Promise<void> {
    return this.instrumentalityController.logRoutes();
  }
  startRouteLog(everyMs = 60_000) {
    this.instrumentalityController.startRouteLog(everyMs);
  }
  startWatch(everyMs = 60_000) {
    this.instrumentalityController.startWatch(everyMs);
  }
  /** Durable claims survive restart; episode checkpoints and scheduled success commit together in A. */
  startInstrumentality(
    schedule: () => { mode?: { at: string } | { when: 'idle' }; timeZone: string },
    everyMs = 60_000,
    clock: () => Date = () => new Date(),
  ) {
    this.instrumentalityController.startInstrumentality(schedule, everyMs, clock);
  }
  private async scheduledHealth(): Promise<{ instrumentality?: InstrumentalityRun | null; degraded: string[] }> {
    return this.instrumentalityController.scheduledHealth();
  }
  /** Re-reads config.json and the cloud key in the brain, without restarting the service. */
  /** F-038: the model settings (never the key), whether the key is there, and what Ollama has. */
  private _routesController?: RuntimeRoutes;
  private get routesController(): RuntimeRoutes {
    return (this._routesController ??= new RuntimeRoutes({
      home: this.home,
      nervous: this.nervous,
      brain: this.brain,
      modelCall: (...call) => this.modelCall(...call),
      scheduledHealth: () => this.scheduledHealth(),
      remoteEndpointDegraded: () => this.remoteEndpointDegraded(),
      channelState: () => this.channelState(),
      channelFreshMs: () => this.channelFreshMs(),
      mcpHealth: () => mcpServerHealth({ home: this.home, toolsProcess: () => this.toolsProcess() }),
    }));
  }
  async modelSetup(): Promise<ModelSetup> {
    return this.routesController.modelSetup();
  }
  async modelCatalogue() {
    return this.routesController.modelCatalogue();
  }
  /** The base's generic pilot in the most restrictive EVA its stage allows (F-045-T02). */
  genericPilot(): Pilot {
    return this.pilotsController.genericPilot();
  }
  /** F-045-T04: selects a pilot for execution mode by domain and evidence, defaulting to suggest-only. */
  selectPilotForExecution(
    request: string,
    candidates?: readonly (Pilot | RegisteredPilot | PilotCandidate)[],
    opts?: { suggestOnly?: boolean },
  ): ExecutionChoice {
    return this.pilotsController.selectPilotForExecution(request, candidates, opts);
  }
  /** F-045-T05: selects across local and online enrolled peer pilots and verifies remote grant rules. */
  async selectRemotePilotForExecution(
    request: string,
    tool?: string,
    opts?: { suggestOnly?: boolean },
  ): Promise<{ choice: ExecutionChoice; remote: boolean; allowed: boolean; reason?: string }> {
    return this.pilotsController.selectRemotePilotForExecution(request, tool, opts);
  }
  /** F-045-T04: evaluates owner-approved promotion eligibility (never automatic). */
  evaluatePilotPromotion(id: string, record: PilotRecord & { daysInStage?: number }) {
    return this.pilotsController.evaluatePilotPromotion(id, record);
  }
  /** F-006-T10: rechecks candidate artifact identity, protected grader hash, and current NERV authority before promotion. */
  verifyPilotPromotionAuthority(
    id: string,
    input: Omit<PromotionAuthorityInput, 'pilot' | 'policy'> & {
      evidence: CombinationEvidenceRef;
      policy?: PromotionAuthorityInput['policy'];
    },
  ) {
    return this.pilotsController.verifyPilotPromotionAuthority(id, input);
  }
  /** F-025-T04: automatic watermelon trust demotion on failure, override spike, or Spear revocation. */
  demotePilotOnSignal(
    id: string,
    signals: { failure?: boolean; spear?: boolean; overrides?: number; maxOverrides?: number },
  ): { demoted: boolean; from?: Stage; to?: Stage; reason?: string } {
    return this.pilotsController.demotePilotOnSignal(id, signals);
  }
  /** F-045-T06: assesses F-006-T03/T04 individual, combination, and placement evidence without auto-promoting. */
  assessPilotPlacement(
    id: string,
    evidence: readonly QualificationEvidence[],
    opts?: { baseId?: string; partnerPilotIds?: readonly string[] },
  ): PlacementAssessment {
    return this.pilotsController.assessPilotPlacement(id, evidence, opts);
  }
  /** F-045-T06: selects an execution pilot together with its qualification placement assessment (suggest-only). */
  selectQualifiedPilotForExecution(
    request: string,
    evidence: readonly QualificationEvidence[],
    opts?: { partnerPilotIds?: readonly string[]; candidates?: readonly (Pilot | RegisteredPilot | PilotCandidate)[] },
  ) {
    return this.pilotsController.selectQualifiedPilotForExecution(request, evidence, opts);
  }
  /** F-045-T07: resolves a pilot's cloud/other-provider route against configured Models, Scrolls, and trust stage. */
  selectPilotInference(
    id: string,
    input: {
      trust: 'trusted' | 'tainted';
      privacy: 'local-only' | 'owner-bases' | 'any';
      tool?: string;
      effect?: Effect;
    },
  ) {
    return this.pilotsController.selectPilotInference(id, input);
  }
  /** F-045-T08: proposes an owner-approved pilot split when sorties cluster in a higher-scoring subdomain. */
  async proposePilotSplit(parentId: string, sorties: readonly SubdomainSortie[]) {
    return this.pilotsController.proposePilotSplit(parentId, sorties);
  }
  /** F-045-T08: proposes an owner-approved pilot merge when two active pilots overlap with equivalent evidence. */
  async proposePilotMerge(records?: ReadonlyMap<string, PilotRecord & { score?: number }>) {
    return this.pilotsController.proposePilotMerge(records);
  }
  /** F-045-T09: proposes owner-approved tool acquisition or discard for a pilot from missing/unused tool evidence. */
  async proposePilotTools(
    pilotId: string,
    evidence: {
      missingTools?: readonly { tool: string; count: number }[];
      unusedTools?: readonly { tool: string; daysUnused: number; uses?: number }[];
    },
  ) {
    return this.pilotsController.proposePilotTools(pilotId, evidence);
  }
  /** F-045: change one specialist's local model; re-read the roster after discovery so concurrent changes survive. */
  async changePilotModel(id: string, model: string): Promise<Pilot[]> {
    return this.pilotsController.changePilotModel(id, model);
  }
  /** F-045-T02: add a specialist pilot to the local roster. */
  async addPilot(entry: Pilot): Promise<Pilot[]> {
    return this.pilotsController.addPilot(entry);
  }
  /** F-045-T02: rename or update a specialist pilot in the local roster. */
  async updatePilot(id: string, patch: PilotPatch): Promise<Pilot[]> {
    return this.pilotsController.updatePilot(id, patch);
  }
  /** F-045-T02: pin/unpin or retire/restore a specialist pilot in the local roster. */
  async setPilotFlag(id: string, flag: 'pinned' | 'retired', on: boolean): Promise<Pilot[]> {
    return this.pilotsController.setPilotFlag(id, flag, on);
  }
  /** Applies a change (validated, checked against Ollama's models), writes config.json and reloads the brain in place. */
  async changeModels(change: ModelChange) {
    return this.routesController.changeModels(change);
  }
  async reloadModels() {
    return this.routesController.reloadModels();
  }
  async ask(ask: Ask, call?: ModelCall) {
    return this.routesController.ask(ask, call);
  }
  /** The brain's view of the model routes (F-030); a brain that does not answer is itself the degraded reason. */
  private async routes(): Promise<{ routes?: Record<RouteName, RouteHealth>; degraded: string[] }> {
    return this.routesController.routes();
  }
  async health() {
    return this.routesController.health();
  }
  async doctor() {
    return this.routesController.doctor();
  }
  private healthDb?: DatabaseSync;
  /** B-111: the serving process's own connection for its health samples (the store itself lives in the nervous process). */
  /** F-090-T11: a coding job's view data (PR, checks, comments, diff, docs, file tree) over config codingRepos. */
  /** F-090-T10: coding jobs run in the nervous process; their list and output are read from it. */
  async codingJobList() {
    return (await this.nervous.call('coding.list', {})) as import('./coding-job-runner.ts').CodingJobSummary[];
  }
  /** F-216-T08: a page of every coding job's runs. */
  /** F-216-T11: the owner's own press on a coding job (StoreSorties.pressJob). */
  async pressJob(ask: import('./job-press.ts').JobPress) {
    return (await this.nervous.call(
      'coding.press',
      { ...ask },
      gateCallTimeoutMs('coding.start_job'),
    )) as import('./job-press.ts').JobPressed;
  }
  async codingRuns(query: import('./coding-job-history.ts').CodingRunsQuery) {
    return (await this.nervous.call('coding.runs', { ...query })) as import('./coding-job-history.ts').CodingRunsPage;
  }
  async codingJobOutput(jobId: string, after: number) {
    return ((await this.nervous.call('coding.output', { jobId, after })) ?? undefined) as
      import('./coding-job-output.ts').OutputRead | undefined;
  }
  /** F-216-T02: a job's actions that are new or changed after a cursor. */
  async codingJobActions(jobId: string, after: number) {
    return ((await this.nervous.call('coding.actions', { jobId, after })) ?? undefined) as
      import('./job-events.ts').JobActionsRead | undefined;
  }
  private codingJob(jobId: string) {
    return findCodingJob(this.home ? (readConfig(this.home).codingRepos ?? []) : [], jobId);
  }
  codingJobView(jobId: string): CodingJobView | undefined {
    const job = this.codingJob(jobId);
    return job && readCodingJobView(job);
  }
  /** F-174-T32: a read, so no gate; each comparison is a sortie of the ledger. One, as it knows what it recorded. */
  private readonly comparisons = compareApi(
    () => (this.home ? (readConfig(this.home).codingRepos ?? []) : []),
    async (title) => {
      const sortieId = await this.nervous.call('sorties.open', { title });
      return (status) => this.nervous.call('sorties.finish', { sortieId, status });
    },
  );
  compare() {
    return this.comparisons;
  }
  async codingJobChanges(jobId: string) {
    const job = this.codingJob(jobId);
    return job && readCodingJobChanges(job);
  }
  private readonly changeExplanations = new ChangeExplanations();
  async explainCodingJob(jobId: string, input: unknown) {
    const job = this.codingJob(jobId);
    if (!job) return undefined;
    const goal = async () => {
      const run = (await this.codingJobList()).find((j) => j.worktreeJob === jobId);
      return stepGoal(job.repoPath, run?.stepId);
    };
    return explainChange({ job, goal, ...this.routesController.explainModel() }, input, this.changeExplanations);
  }
  async codingJobFile(jobId: string, head: string, n: number) {
    const job = this.codingJob(jobId);
    return job && readCodingJobFile(job, head, n);
  }
  async codingJobPlaces(jobId: string, paths: readonly string[], options: PlacesOptions) {
    const run = (await this.nervous.call('coding.runInfo', { jobId })) as CodingRunInfo | null;
    return jobFailurePlaces(this.home ? (readConfig(this.home).codingRepos ?? []) : [], run, jobId, paths, options);
  }
  private workshopViewStore?: WorkshopViewStore;
  /** F-164: the Workshop's view settings, on the same connection as the order draft. */
  workshopViews(): WorkshopViewStore {
    this.orderDrafts();
    return (this.workshopViewStore ??= new WorkshopViewStore(this.healthDb!));
  }
  private orderDraftStore?: OrderDraftStore;
  /** F-164: a step's record Markdown for the task panel, from config.json `codingRepos`. */
  private readonly explainCache = new ExplainCache();
  private explainSources() {
    const options = { home: this.home, toolsProcess: () => this.toolsProcess() };
    return {
      record: async (ref: string) => {
        const doc = await liveIndexRecordDocument(options, ref);
        return 'reason' in doc ? null : doc.text;
      },
      procedure: (repo: string, file: string) => {
        const text = workshopDocText(this.home ? (readConfig(this.home).codingRepos ?? []) : [], repo, file);
        return typeof text === 'string' ? text : null;
      },
      ask: (ask: Parameters<Runtime['ask']>[0]) => this.ask(ask),
    };
  }
  /** F-169-T06: Explain reads the step, its record and its procedure, and asks the local model only. */
  explainStep(input: unknown): Promise<ExplainAnswer> {
    return explainStep(this.explainSources(), input, this.explainCache);
  }
  /** Explains a Gap review record from its Markdown, asking the local model only. */
  explainGap(input: unknown): Promise<ExplainAnswer> {
    return explainGap(this.explainSources(), input, this.explainCache);
  }
  workshopDoc(repo: unknown, file: unknown): WorkshopDoc {
    return readWorkshopDoc(this.home ? (readConfig(this.home).codingRepos ?? []) : [], repo, file);
  }
  /** F-164: the Workshop's order draft, on the serving process's own connection (as the health samples). */
  orderDrafts(): OrderDraftStore {
    if (!this.orderDraftStore) {
      if (!this.healthDb) {
        this.healthDb = new DatabaseSync(this.database);
        this.healthDb.exec('PRAGMA busy_timeout = 5000');
      }
      this.orderDraftStore = new OrderDraftStore(this.healthDb);
    }
    return this.orderDraftStore;
  }
  private positionsDraftStore?: PositionsDraftStore;
  /** F-164-T26: the positions draft, on the same connection as the order draft. */
  positionsDrafts(): PositionsDraftStore {
    this.orderDrafts();
    return (this.positionsDraftStore ??= new PositionsDraftStore(this.healthDb!));
  }
  private stepNoteStore?: StepNoteStore;
  /** F-169-T02: the owner's notes on steps, on the same connection as the order draft. */
  stepNotes(): StepNoteStore {
    this.orderDrafts();
    return (this.stepNoteStore ??= new StepNoteStore(this.healthDb!));
  }
  private gapDecisionStore?: GapDecisionStore;
  /** F-166-T17: the owner's decisions on Gap review proposals, on the same connection as the order draft. */
  gapDecisions(): GapDecisionStore {
    this.orderDrafts();
    return (this.gapDecisionStore ??= new GapDecisionStore(this.healthDb!));
  }
  private findingDecisionStore?: FindingDecisionStore;
  /** F-166-T18: the owner's decisions on review findings, on the same connection as the order draft. */
  findingDecisions(): FindingDecisionStore {
    this.orderDrafts();
    return (this.findingDecisionStore ??= new FindingDecisionStore(this.healthDb!));
  }
  private sshHostStore?: SshHostStore;
  /** F-174-T24: the saved SSH hosts, on the same connection as the order draft. */
  sshHosts(): SshHostStore {
    this.orderDrafts();
    return (this.sshHostStore ??= new SshHostStore(this.healthDb!));
  }
  private connectionStore?: DatabaseConnections;
  /** F-174-T79: the saved database connections, on the same connection as the order draft; passwords in the Keychain. */
  databaseConnections(): DatabaseConnections {
    this.orderDrafts();
    return (this.connectionStore ??= new DatabaseConnections(this.healthDb!, keychainOf()));
  }
  private indexCacheStore?: LiveIndexCache;
  /** F-196-T01: the last good answer of each index read, on the same connection as the order draft. */
  indexCache(): LiveIndexCache {
    this.orderDrafts();
    return (this.indexCacheStore ??= new LiveIndexCache(this.healthDb!));
  }
  private forecastSettingsStore?: ForecastSettingsStore;
  /** F-170-T10: the forecast settings the owner saved, on the same connection as the order draft. */
  forecastSettings(): ForecastSettingsStore {
    this.orderDrafts();
    return (this.forecastSettingsStore ??= new ForecastSettingsStore(this.healthDb!));
  }
  private queueStore?: QueueStore;
  /** B-283-T02: the queues that ran (from `nerv queue`, in the same database), for the forecast's speed per queue. */
  queuesRan(): number {
    return this.queues().queuesRan();
  }
  /** B-439-T06: each runner's newest queue job start, on this process's own connection (the Runtime has no `db`). */
  runnerLastStarts(): Map<string, string> {
    return runnerLastStarts(this.laneDb());
  }
  /** B-512-T01: the newest Codex job's usage-limit failure, for /api/usage. */
  codexLimitHit(): CodexLimitHit | null {
    return codexLimitHit(this.laneDb());
  }
  /** B-439-T09: the last reading of `agy usage`, for /api/usage. */
  agyUsage() {
    return readAgyUsage(this.home);
  }
  /** B-439-T05: the Claude API credit grants (config.json apiCredit.grants) and the recorded spend, for /api/usage. */
  apiCreditGrants(): { grants: ApiCreditGrant[]; spentSince(asOf?: string): number } {
    this.orderDrafts();
    const spend = new ApiCreditSpend(this.healthDb!);
    return {
      grants: this.home ? (readConfig(this.home).apiCredit?.grants ?? []) : [],
      spentSince: (asOf) => spend.spentSince(asOf),
    };
  }
  creditLimits(): { jobUsd: number; dayUsd: number } {
    const { jobUsd, dayUsd } = (this.home ? readConfig(this.home).apiCredit : undefined) ?? DEFAULT_API_CREDIT_CAPS;
    return { jobUsd, dayUsd };
  }
  /** F-213-T06: what each capped queue's current claude-sdk run has spent against its cap (as the runner counts it). */
  queueSpend(): { queue: number; usd: number }[] {
    this.orderDrafts();
    const spend = new ApiCreditSpend(this.healthDb!);
    return runRows(this.forecastSettings().get(), Date.now())
      .flatMap((row) => row.agents)
      .flatMap(({ queue, run }) =>
        run?.capSince === undefined
          ? []
          : [{ queue, usd: spend.queueUsed(queue, new Date(run.capSince).toISOString()) }],
      );
  }
  /** F-181-T07: each queue's latest batch (from `nerv queue`), for the batch river; F-185-T14 with its closing. */
  queueBatches(): ServedQueueBatch[] {
    return this.queues().served();
  }
  /** B-368-T04: the registered outside agents still alive, as read-only running jobs. */
  outsideAgentJobs(): import('./coding-job-output.ts').CodingJobSummary[] {
    this.orderDrafts();
    return new OutsideAgents(this.healthDb!).running();
  }
  workLanes = (from: Date, to: Date) => (this.orderDrafts(), new OutsideAgents(this.healthDb!).lanes(from, to)); // F-276-T02
  /** F-181-T31: the batches before each queue's latest that ended in the last day, for the River's past. */
  queuePast(): PastQueueBatch[] {
    return this.queues().past();
  }
  private openPrCounts?: OpenPrCounts;
  /**
   * F-185-T12: the open PR wait before a batch's next step, from the last count (refreshed in the background, so the
   * river's read never waits on gh); null while nothing waits or before the first count.
   */
  queuePrWait(b: QueueBatch): PrWait | null {
    const counts = (this.openPrCounts ??= new OpenPrCounts());
    const limit = this.home ? readConfig(this.home).queueOpenPrLimit : undefined;
    return batchPrWait(b, (repo) => counts.get(repo) ?? { open: 0 }, limit);
  }
  /** F-185-T14: the queue's next batch from the live index, once its batch is closed. */
  queueNext(queue: number): Promise<QueueNext> {
    const q = this.queues();
    // F-185-T26: the steps the owner named on the queue's + Queue run go first.
    const run = runRows(this.forecastSettings().get(), Date.now())[0]!.agents.find((a) => a.queue === queue)?.run;
    // F-252-T01: a verify queue freezes only implemented steps whose work merged.
    return readQueueNext(
      { home: this.home, toolsProcess: () => this.toolsProcess(), first: this.repairSteps },
      q,
      queue,
      run?.steps ?? [],
      run?.verify === true,
      () => {
        const now = new Date();
        const config = this.home ? readConfig(this.home) : undefined;
        const runner = config?.queueRunner ?? DEFAULT_QUEUE_RUNNER;
        const terms = queueTerms(this.forecastSettings().get(), queue, now, runner, config?.models?.local?.model);
        return jobsLeft(terms, q.grants, queue, now);
      },
      () => new Lanes(this.laneDb()).held(),
    );
  }
  /** F-170-T15: the queue state, for the night queues' settings and drafts. */
  queues(): QueueStore {
    this.orderDrafts();
    const base = () => (this.home ? readConfig(this.home).base.id : null);
    return (this.queueStore ??= new QueueStore(this.healthDb!, base));
  }
  /** F-170-T15: Confirm batch, packed by the hours the live index gives the drafts. */
  queueConfirm(queue: number): Promise<QueueBatch> {
    return readQueueConfirm({ home: this.home, toolsProcess: () => this.toolsProcess() }, this.queues(), queue);
  }
  private readonly testOpenPrs?: (repo: string) => OpenPrCount;
  private readonly testFreeGB?: () => number;
  private queueSupervisorValue?: QueueSupervisor;
  /**
   * F-185-T04: the queue supervisor (docs/design/F-185-T04.md): cards through this runtime's gate, steps started in the
   * nervous process over `queue.startStep`, on the same connection as the order draft.
   */
  private queueSupervisor(): QueueSupervisor {
    if (this.queueSupervisorValue) return this.queueSupervisorValue;
    this.orderDrafts();
    const db = this.healthDb!;
    const home = this.home;
    const config = () => (home ? readConfig(home) : undefined);
    const waiting = new WaitingChecks();
    const base = config()?.base.id;
    this.queueSupervisorValue = new QueueSupervisor({
      db,
      ...(base ? { base } : {}),
      settings: () => this.forecastSettings().get(),
      nodes: async () => {
        const view = await this.liveIndexGraph();
        return view.state === 'ready' ? [...this.repairSteps(), ...view.graph.nodes] : null;
      },
      repos: () => (config()?.codingRepos ?? []).map((r) => r.id),
      queueRunner: () => config()?.queueRunner ?? DEFAULT_QUEUE_RUNNER,
      localModel: () => config()?.models?.local?.model,
      language: () => ownerLanguage(home),
      note: (ref) => {
        const n = this.stepNotes()
          .list()
          .find((x) => x.ref === ref);
        return n ? `The owner's note on this step (${n.updated.slice(0, 10)}): ${n.text}` : this.repairs().note(ref);
      },
      approval: (id) =>
        (db.prepare('SELECT decision, expires FROM approvals WHERE id = ?').get(id) as
          { decision: string | null; expires: string } | undefined) ?? null,
      act: (action) => this.act(action),
      // B-444-T10: under its own source, so the ledger does not say the owner declined it.
      cancelCard: (id) => this.decide(id, 'reject', 'queue-supervisor'),
      startStep: (params) => this.nervous.call('queue.startStep', { ...params }) as Promise<StartStepReply>,
      // F-185-T34: each batch under the owner's Save starts in the nervous process with no card.
      coverBatch: (params) =>
        this.nervous.call('queue.coverBatch', { ...params, card: { ...params.card } }) as Promise<{
          approvalId: string;
        }>,
      // F-185-T37: a finished batch closes by itself (report and sweep from the queue's data), then the next freezes.
      sweepEvidence: (batch) => readSweepEvidence(batch),
      ...verifyWiring(() => this.landingDb()),
      next: (queue) => this.queueNext(queue),
      timeZone: () => config()?.timeZone,
      stopJob: (queue) => this.nervous.call('queue.stopJob', { queue }),
      // B-441-T12: over the open-PR limit, the repository's lander lands its green PRs; one line in the queue log.
      // B-540: gh may take 30 s for each read (src/queue-land.ts), so the usual 5 s is too short; nothing waits on this.
      landGreen: (repo) => this.nervous.call('queue.landGreen', { repo }, 120_000) as Promise<LandGreenResult>,
      // F-185-T39: it reads GitHub, fetches and pushes, one PR at a time; nothing waits on this.
      openSweepPr: (repo) =>
        this.nervous.call('queue.openSweepPr', { repo }, 2 * PR_WORKER_MS) as Promise<SweepPrResult>,
      // No queue log exists: the line goes to the service log (stdout), beside the inbox.
      log: (line) => console.log(line),
      openPrs: this.testOpenPrs ?? ((repo) => countOpenPrs(repo, (a) => ghList(a, 5_000))),
      // B-516-T01, F-260-T01: a test that fakes the count runs no gh.
      ...(this.testOpenPrs
        ? {}
        : {
            taken: (repo: string) => readTaken(repo),
            waitingChecks: (repos: readonly string[]) => waiting.read(repos),
          }),
      ...(config()?.queueWaitingChecksLimit !== undefined
        ? { waitingChecksLimit: config()!.queueWaitingChecksLimit! }
        : {}),
      // B-441-T11: a job that ended without reporting is marked done only from a PR of its own branch.
      branchPrs: (repo, branch) => branchPrs(repo, branch),
      jobsPerRepo: () => config()?.codingJobsPerRepo ?? DEFAULT_JOBS_PER_REPO,
      ...(config()?.queueOpenPrLimit !== undefined ? { prLimit: config()!.queueOpenPrLimit! } : {}),
      // F-221-T01: a Stuck queue tells the inbox once; a usage limit's reset comes from the allowance snapshots.
      notify: (message, level) => this.notice(message, { level }),
      // B-435-T04 (owner 2026-12-17: no notice every few minutes at night): NERV's quiet hours hold a stuck queue's card.
      quiet: (at) => watchQuiet(at, this.scheduleSettings().timeZone, config()?.watch?.quietHours),
      allowances: () => allowanceReadings(home),
      creditBackAt: () =>
        creditBackAt(
          new ApiCreditSpend(this.healthDb!),
          config()?.apiCredit ?? DEFAULT_API_CREDIT_CAPS,
          new Date(),
          this.scheduleSettings().timeZone,
        ),
      agentAlive,
      // B-440-T01: the worktree sweep after each batch and nightly, and no new job under 20 GB free.
      ...(home
        ? {
            freeGB: this.testFreeGB ?? (() => freeGB(home)),
            sweep: async (repo: string) => {
              const found = config()?.codingRepos?.find((r) => r.id === repo);
              return found && (await sweepRepo(found.localPath, undefined, found.defaultBranch));
            },
          }
        : {}),
    });
    return this.queueSupervisorValue;
  }
  /** F-185-T04: the service ticks the queue supervisor every minute (`serve` only). */
  startQueueSupervisor(everyMs = 60_000): void {
    this.queueSupervisor().start(everyMs);
    void this.queueSupervisor()
      .tick()
      .catch(() => console.error('Queue supervisor tick failed.'));
  }
  /** F-185-T04: the owner saved the queues: the supervisor ticks at once; a new count, or a save while one is Stuck
   * (F-221-T01), lets a refused card be asked again. */
  async queuesSaved(countChanged: boolean): Promise<void> {
    return this.queueSupervisor().settingsSaved(countChanged);
  }
  /** F-268-T03: the owner's Save of the queues, written with its approval in the nervous process. */
  async saveQueueSetting(
    setting: QueueSetting,
    by: 'page' | 'phone',
  ): Promise<{ settings: Partial<ForecastSettings>; approved: number[] }> {
    return (await this.nervous.call('queue.saveSetting', { setting: { ...setting }, by })) as Awaited<
      ReturnType<Runtime['saveQueueSetting']>
    >;
  }
  /** F-268-T07: Go on anyway, written with its approval in the nervous process. */
  async saveQueueGoOn(go: GoOn, by: 'page' | 'phone'): Promise<unknown> {
    return this.nervous.call('queue.goOn', { go: { ...go }, by });
  }
  /** F-164-T93: the queues the owner paused or stopped. */
  queueControls(): QueueControlRow[] {
    return this.queues().controls();
  }
  /**
   * F-164-T93: Pause, Stop or Resume through the supervisor, which obeys it at once; the controls after it. B-545: the
   * answer comes once the control is stored; the pass that obeys it goes on by itself.
   */
  async queueControl(queue: number | 'all', action: QueueControlAction): Promise<QueueControlRow[]> {
    const supervisor = this.queueSupervisor();
    supervisor.setControl(queue, action);
    void supervisor.tick().catch(() => console.error('Queue supervisor tick failed.'));
    return this.queueControls();
  }
  private stallLedger?: StallLedger;
  private stallTimer?: NodeJS.Timeout;
  /** F-191-T17: whether this base is the active main (coordinator lease); set by startStallWatch. */
  private stallAuthority?: (() => boolean) & { close(): void };
  private keeperTimer?: NodeJS.Timeout; // F-256-T12, F-256-T16: keepers and researcher, on the base that watches for stalls
  startKeepers(folders: () => readonly GitFolder[], everyMs = 5 * 60_000) {
    const known = () => (this.home ? (readConfig(this.home).codingRepos ?? []) : []).map((r) => r.id);
    const [db, readers] = [this.laneDb(), keeperReaders({ index: this, folders, known })];
    const watch = new KeeperWatch(db, readers, () => this.scheduleSettings().timeZone);
    const round = keeperRoundOf(db, this); // F-256-T13: after the look, what comes of each finding
    const both = [
      { tick: () => watch.tick().finally(() => round.tick()) },
      researcherOf(db, this),
      plannerOf(db, this),
    ];
    this.keeperTimer ??= rounds('Project keepers', async () => (await this.watchesHere()) && ticks(both), everyMs);
  }
  private watchesHere = () => watchesHere(this.stallAuthority, () => this.mainBase());
  /** F-191-T01: one check for stalled work; each stall due goes to the owner once, together (src/stall-watch.ts). */
  async checkStalls(now = new Date()): Promise<string[]> {
    // F-191-T17: only the active main checks and says stalls; a standby would read the same sources and say them twice.
    if (!(await this.watchesHere())) return [];
    this.orderDrafts();
    const db = this.healthDb!;
    const timeZone = this.scheduleSettings().timeZone;
    const sources = {
      db,
      graph: () => this.liveIndexGraph(),
      jobs: () => this.codingJobList(),
      health: () => this.liveIndexHealth(),
      queueAgents: () => this.queueBatches().flatMap((b) => (b.agent ? [b.agent] : [])),
      queueHealth: () => this.queueHealth(),
      updater: () => (this.home ? readUpdaterStatus(this.home) : null),
      // F-170-T15: the night queues live in the queue state, beside the settings.
      settings: () => ({ ...this.forecastSettings().get(), nights: this.queues().nightPlans() }),
      allowlist: () => (this.home ? (readConfig(this.home).codingRepos ?? []) : []).map((r) => r.id),
    };
    return checkStalls({
      ledger: (this.stallLedger ??= new StallLedger(db)),
      scan: async () => scanStalls(await readStallInput(sources, now, timeZone)),
      notify: (message, level) => this.notice(message, { level }),
      record: (message) => this.notice(message, { inboxOnly: true }),
      // Owner 2026-12-14 ("nerv already have silent hours"): NERV's quiet hours hold the notice, as watch notices.
      quiet: (at) => watchQuiet(at, timeZone, this.home ? readConfig(this.home).watch?.quietHours : undefined),
      nightCovers: (at) => this.queues().nightCovers(at),
      stuckCard: () => this.queues().anyStuck(),
      // B-454-T03: the repositories of the open steps of the queues' batches.
      queueRepos: () =>
        new Set(
          this.queueBatches().flatMap((b) =>
            b.steps.filter((s) => s.state === 'open').map((s) => s.step.slice(0, s.step.indexOf(':'))),
          ),
        ),
      language: ownerLanguage(this.home),
      timeZone,
      now,
    });
  }
  /** F-191-T16: the stalls said, for Your turn, in the page's language. */
  stalls(language: 'en' | 'it', now = new Date()): StallsView {
    this.orderDrafts();
    const ledger = (this.stallLedger ??= new StallLedger(this.healthDb!));
    return stallsView(ledger, language, { now, timeZone: this.scheduleSettings().timeZone });
  }
  /** F-191-T01: the stall check every 5 minutes, one at a time; F-191-T17: while `authority` says this base is the main. */
  startStallWatch(authority: (() => boolean) & { close(): void }, everyMs = 5 * 60_000) {
    this.stallAuthority = authority;
    this.stallTimer ??= rounds('Stall check', () => this.checkStalls(), everyMs);
  }
  private baselineStore?: BaselineStore;
  /** F-170-T04: the forecast's saved baselines, on the same connection as the order draft. */
  baselines(): BaselineStore {
    this.orderDrafts();
    return (this.baselineStore ??= new BaselineStore(this.healthDb!));
  }
  private reviewMarkStore?: ReviewMarkStore;
  /** F-166-T10: the owner's marks on review results, on the same connection as the order draft. */
  reviewMarks(): ReviewMarkStore {
    this.orderDrafts();
    return (this.reviewMarkStore ??= new ReviewMarkStore(this.healthDb!));
  }
  healthSampleStore(): HealthSampleStore {
    if (!this.healthDb) {
      this.healthDb = new DatabaseSync(this.database);
      this.healthDb.exec('PRAGMA busy_timeout = 5000');
    }
    return new HealthSampleStore(this.healthDb);
  }
  /** B-118: the child processes are always stopped (bounded by ProcessClient.close), even when a step before throws. */
  async close() {
    this.closed = true;
    this.laneStarter?.stop();
    try {
      this.queueSupervisorValue?.stop();
      this.queueSupervisorValue = undefined;
      if (this.stallTimer) clearInterval(this.stallTimer);
      this.stallTimer = undefined;
      if (this.keeperTimer) clearInterval(this.keeperTimer);
      this.keeperTimer = undefined;
      this.stallLedger = undefined;
      this.stallAuthority?.close();
      this.stallAuthority = undefined;
      this.healthDb?.close();
      this.healthDb = undefined;
      this.orderDraftStore = undefined;
      this.positionsDraftStore = undefined;
      this.stepNoteStore = undefined;
      this.reviewMarkStore = undefined;
      this.workshopViewStore = undefined;
      this.requestQueue.close();
      this.alertPoller?.stop();
      if (this.modelTimer) clearInterval(this.modelTimer);
      this.instrumentalityController.stopTimers();
      this.peersController.stopTimers();
      this.approvalsController.stopTimers();
    } finally {
      await Promise.allSettled([this.toolsClient?.close(), this.nervous.close(), this.brain.close()]);
    }
  }
}
