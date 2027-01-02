import type { MergeCheckApi } from './review-gate.ts';
import type { ChatOptions } from './chat-options.ts';
import type { ModelLists } from './runner-models.ts';
import { printerControlWords } from './printer-control.ts';
import { slicedPlateRefusal } from './print-answer.ts';
import type { PeerApproval } from './peer-approval.ts';
import type { ClearedOverride, CommonSettingsView } from './common-settings.ts';
import type { CodingJobView } from './coding-job-view.ts';
import type { ScheduleSettings } from './config.ts';
import type { SkillOverview } from './skills.ts';
import type { QueueHealth } from './queue-idle.ts';
import type { HistoryPage } from './history.ts';
import type { HealthMetricsSnapshot, HealthSampleStore, HealthThresholds } from './health-samples.ts';
import type { EvaInstancesSnapshot } from './eva-pool.ts';
import { sanitizeVerdict, type PeerVerdict, type VerdictAsk } from './kaji-link.ts';
import type { BaseEntry } from './kaji.ts';
import type { ActionDetail, Approval, Decision, SortieSummary } from './ledger.ts';
import type { SortieEvent } from './events.ts';
import type { Speared } from './speared.ts';
import { factKey, type Episode, type Fact } from './memory.ts';
import type { Recalled, Step } from './misato.ts';
import type { ModelCatalogue } from './model-catalogue-types.ts';
import type { ModelChange, ModelSetup } from './model-setup.ts';
import type { UsageRecord } from './model-usage.ts';
import { MODEL_TIMEOUT_MS, type Ask, type Reply } from './model.ts';
import type { OperatorResolution, PublicOperatorInfo } from './operator-directory.ts';
import type { Pilot, PilotPatch } from './pilots.ts';
import type { ThinkingEntry } from './thinking.ts';
import type { Effect, Pattern, Stage } from './policy.ts';
import type { QueueSnapshot } from './request-queue.ts';
import type { ListItem, ListView, OwnerList } from './lists.ts';
import type { BatteryDashboardCard } from './battery-health.ts';
import type { ActResult, InboxEntry, InboxPage, PushSubscriptionRecord, Reminder, ReminderInput } from './store.ts';
import type { RetriedSortie } from './store-sorties.ts';
import type { RoleTimingStats } from './timing.ts';
import type { ChatHistoryApi } from './older-messages.ts';

/** Granted MCP tools as Misato sees them, and those suspended (F-021). */
export interface ExternalTools {
  docs: { name: string; effect: string; about: string; args: string; version: string; source: `mcp:${string}` }[];
  byName: Map<
    string,
    { server: string; tool: string; fingerprint: string; eva: string; allowTainted?: true; mine?: true }
  >;
  suspended: { name: string; why: string }[];
}

/** B-456-T02: a remote result (remoteOutcomeText) that says the action did not run or failed. */
const REMOTE_FAILED = /\b(?:failed|could not|did not run|refused)\b|nothing was sent/i;
/** B-456-T02 review: "could not confirm whether it finished": it may have run, so it is never called failed. */
const REMOTE_UNCERTAIN = /\bcould not confirm\b|\bnon può confermare\b/i;
/** B-456-T02: a reply that says a job went out, waits in a queue or runs. */
const CLAIMS_SENT =
  /\b(?:inviat[oaie]|spedit[oaie]|in coda|in stampa|sta stampando|avviat[oaie]|partit[oaie]|sent|queued|printing|started)\b/iu;
const OUTCOME_WORDS = {
  en: {
    failed: 'It did not succeed:',
    part: 'Part of it did not succeed:',
    unsure: 'Not confirmed:',
    label: 'Failed: ',
  },
  it: {
    failed: 'Non è andato a buon fine:',
    part: 'Una parte non è andata a buon fine:',
    unsure: 'Non confermato:',
    label: 'Non riuscito: ',
  },
} as const;

/**
 * B-094: Misato's reply after a kaji.run, with the results other bases already sent for that sortie; unchanged when
 * none arrived. B-456-T02: when every result failed, the failure leads in the request's language, and a reply that
 * claims the job was sent, queued or printing is dropped. When only some failed, the lead says so, the failed lines
 * are named and the reply stays; an uncertain result leads as not confirmed, never as failed.
 */
export function withRemoteResults(reply: string, results: string[], lang: 'it' | 'en' = 'en'): string {
  if (!results.length) return reply;
  const words = OUTCOME_WORDS[lang];
  const failed = results.map((r) => REMOTE_FAILED.test(r) && !REMOTE_UNCERTAIN.test(r));
  const unsure = results.some((r) => REMOTE_UNCERTAIN.test(r));
  if (failed.every(Boolean))
    return `${words.failed}\n${results.join('\n')}${CLAIMS_SENT.test(reply) ? '' : `\n\n${reply}`}`;
  if (failed.some(Boolean))
    return `${words.part}\n${results.map((r, i) => (failed[i] ? `${words.label}${r}` : r)).join('\n')}\n\n${reply}`;
  if (unsure) return `${words.unsure}\n${results.join('\n')}\n\n${reply}`;
  return `${reply}\n\n${results.join('\n')}`;
}
/** F-087-T16: a resume on the printer's base, in that base's words. A refusal keeps its reason. The rest may have run. */
function resumeOutcomeText(base: string, result: Record<string, unknown>, language: 'it' | 'en'): string {
  const words = printerControlWords(language);
  const line = (result.result as { line?: unknown } | undefined)?.line;
  const refused = result.refused ?? (result.outcome === 'reject' && !result.error ? result.reason : undefined);
  if (typeof refused === 'string') return `A1 (${base}): ${words.not.resume} ${refused.slice(0, 300)}`;
  if (result.outcome === 'grant' && typeof line === 'string') return `A1 (${base}): ${line.slice(0, 600)}`;
  return `A1 (${base}): ${words.unknown.resume}`;
}

/** What the owner reads when another base answered a kaji.run (F-036 slice 3b). */
export function remoteOutcomeText(
  base: string,
  tool: string,
  result: Record<string, unknown>,
  args: Record<string, unknown> = {},
  language: 'it' | 'en' = 'en',
): string {
  if (tool === 'printer.resume' && result.outcome !== 'approval') return resumeOutcomeText(base, result, language);
  if (typeof result.refused === 'string') return `${base} did not run ${tool}: ${result.refused}.`;
  const o = result.outcome;
  // In plain words (B-011): the item's title or text, from the result or the action's arguments, never raw JSON.
  const r = result.result as Record<string, unknown> | undefined;
  const about = [r?.title, r?.text, args.title, args.text].find(
    (v): v is string => typeof v === 'string' && !!v.trim(),
  );
  if (o === 'grant')
    return typeof result.error === 'string'
      ? `${base} ran ${tool}, and it failed: ${result.error}`
      : `${base} ran ${tool}${about ? ` (“${about.slice(0, 120)}”)` : ''}.`;
  if (o === 'approval') return `${base} asks for your approval to run ${tool}: its card is waiting for you.`;
  if (o === 'uncertain')
    return language === 'it'
      ? `${base} non può confermare se ${tool} è finito: controlla la sua traccia prima di riprovare. Se ${base} resta occupata e sai che l’azione è ferma, esegui lì: nerv workers pending (mostra l’ID), poi nerv workers release ID --confirmed-stopped --reason "come si è fermata".`
      : `${base} could not confirm whether ${tool} finished; inspect its trace before retrying. If ${base} stays busy and you know the action has stopped, run there: nerv workers pending (shows the ID), then nerv workers release ID --confirmed-stopped --reason "how it stopped".`;
  // F-121-T08: the owner approved the card and the action failed (store-sorties decide): its error, not a refusal.
  if (o === 'reject' && result.decision === 'approve' && typeof result.error === 'string')
    return `${base} could not run ${tool}: ${result.error.replace(/[.!?]\s*$/, '')}.`;
  if (o === 'reject')
    return `${base} refused ${tool}: ${String(result.reason ?? 'its gate said no').replace(/[.!?]\s*$/, '')}.`;
  return `${base} answered for ${tool}: ${JSON.stringify(result).slice(0, 400)}`;
}

export type LogVerbosity = 'conversation' | 'steps' | 'all';

export interface ChatReply {
  proactive?: true;
  command?: boolean;
  sortieId: string;
  question?: { text: string; expires: string };
  reply?: string;
  surface?: unknown;
  error?: string;
  steps: Step[];
  waiting: { approvalId: string; tool: string; reason: string }[];
  confirmSpear?: { sortieId: string; ref: string; goal: string };
  /** The requests a command read: their words are in the reply. */
  about?: string[];
  logLevel?: LogVerbosity;
  /** Set when the main base handled the request (F-036 dispatch): its sortie, cards and memory are there. */
  base?: { id: string; name: string };
  /** Dispatch only: the main base turned the request away before running anything (B-021). */
  refused?: true;
}

/** One other base's seat for an action: its vote arrives when that base answers (F-052). */
export interface PeerSeat {
  seat: string;
  shadow: boolean;
  verdict: Promise<PeerVerdict>;
}

/** A veto-only extra MAGI seat attached by action class (F-025-T01); starts in shadow by default. */
export interface ExtraSeatSpec {
  seat: string;
  effects?: Effect[];
  tools?: string[];
  patterns?: Pattern[];
  shadow?: boolean;
  timeoutMs?: number;
  ask: (ask: VerdictAsk, signal: AbortSignal) => Promise<PeerVerdict>;
}

export function matchesExtraSeat(
  spec: ExtraSeatSpec,
  action: { tool: string; effect: Effect; pattern: Pattern; intent?: boolean },
): boolean {
  const hasFilter = !!(spec.effects?.length || spec.tools?.length || spec.patterns?.length);
  if (!hasFilter) return action.intent ?? action.pattern !== 'green';
  if (spec.effects?.length && !spec.effects.includes(action.effect)) return false;
  if (spec.tools?.length && !spec.tools.includes(action.tool)) return false;
  if (spec.patterns?.length && !spec.patterns.includes(action.pattern)) return false;
  return true;
}

export function runExtraSeat(spec: ExtraSeatSpec, ask: VerdictAsk): PeerSeat {
  const shadow = spec.shadow ?? true;
  const timeoutMs = spec.timeoutMs ?? MODEL_TIMEOUT_MS;
  const controller = new AbortController();
  const t0 = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<PeerVerdict>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ vote: 'abstain', reason: 'timed out', durationMs: Math.max(0, Math.round(performance.now() - t0)) });
    }, timeoutMs);
  });
  const asked = Promise.resolve()
    .then(() => spec.ask(ask, controller.signal))
    .then((v) => sanitizeVerdict(v) ?? { vote: 'abstain' as const, reason: 'invalid verdict' })
    .catch((err: unknown): PeerVerdict => ({
      vote: 'abstain',
      reason:
        err instanceof Error && err.message
          ? err.message.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200)
          : 'seat unavailable',
    }))
    .then((v) => ({ ...v, durationMs: v.durationMs ?? Math.max(0, Math.round(performance.now() - t0)) }))
    .finally(() => {
      if (timer) clearTimeout(timer);
    });
  return { seat: spec.seat, shadow, verdict: Promise.race([asked, timedOut]) };
}

/** An action the owner asks for directly: the request is what Casper checks the action against. */
/** `earlier`: the conversation's previous exchanges, for Casper's intent check (B-010). */
export interface OwnerAction {
  request: string;
  tool: string;
  args: Record<string, unknown>;
  stage?: Stage;
  earlier?: { request: string; reply?: string }[];
  /** B-497-T08: what the owner himself wrote about this action, the newest first; set only by the chat loop. */
  ownWords?: string[];
  /** F-223-T06: set only by the lane starter, never from a request body: the gate may cover this start by the lane. */
  lane?: string;
  /** F-121-T09: set only by runFromPeer, from the worker item: the gate uses it only with that worker lease. */
  peerApproval?: PeerApproval;
}

export type ActReply = ActResult & { casperError?: string };

export interface StoreApi extends ChatHistoryApi, MergeCheckApi {
  /** F-249-T03: NERV's quiet hours (the watch's `quietHours`) now: only what is urgent leaves for the owner. */
  quietHours?(now?: Date): boolean;
  /** F-159: every module (MCP servers and built-in packs) with on/off, reachable and tools. */
  modules?(): Promise<import('./modules.ts').ModuleRow[]>;
  /** F-159: turn one module on or off, keeping its grants and data; the modules as they are now. */
  setModule?(id: string, on: boolean): Promise<import('./modules.ts').ModuleRow[]>;
  /** Regrant MCP tools whose description changed since their grant, keeping effect and EVA. */
  regrantTools?(): Promise<import('./tools-regrant.ts').RegrantResult>;
  /** F-131-T01: the saved quick commands, each marked available or why not. */
  quickCommands?(): Promise<import('./quick-command-run.ts').QuickCommandView[]>;
  /** F-131-T01: replace the list; a new or changed command must be a granted read that can run now. */
  saveQuickCommands?(list: unknown): Promise<import('./quick-command-run.ts').QuickCommandView[]>;
  /** F-131-T01: run one saved command by id through the gate; unknown ids throw UnknownQuickCommand. */
  runQuickCommand?(id: string): Promise<import('./quick-command-run.ts').QuickRunReply>;
  liveIndex?(): Promise<import('./live-index.ts').LiveIndexView>;
  /** F-160-T01: the coordinator's work graph, read through the `work_graph` read grant. */
  liveIndexGraph?(
    query?: import('./live-index.ts').LiveIndexGraphQuery,
    part?: 'open' | 'done',
  ): Promise<import('./live-index.ts').LiveIndexGraphView>;
  /** F-164-T14: a record or step of any repository, read through the `record_document` read grant and rendered. */
  liveIndexRecord?(ref: unknown): Promise<import('./live-index.ts').LiveIndexRecordView>;
  /** F-164-T11: a step's open proposals, through the index's record_lookup read grant. */
  liveIndexProposals?(ref: unknown): Promise<import('./live-index.ts').LiveIndexProposalsView>;
  /** F-169-T01: open records and steps of every repository by their text, through the `search` read grant. */
  liveIndexSearch?(query: unknown, scope?: unknown): Promise<import('./live-index.ts').LiveIndexSearchView>;
  /** F-164-T25: the solution's areas in order with progress, read through the `solution_areas` read grant. */
  liveIndexAreas?(): Promise<import('./workshop-areas.ts').LiveIndexAreasView>;
  /** F-171-T01: the agenda of the day, from the live index and NERV's coding jobs. */
  agenda?(): Promise<import('./runtime-tools.ts').AgendaView>;
  /** F-191-T16: the stalls said, each in a line in the language asked, for Your turn. */
  stalls?(language: 'en' | 'it'): import('./stall-notices.ts').StallsView;
  /** F-164-T12: the batches `count` queues would freeze now, from the live index (nothing stored or started). */
  queuePreview?(count: number): Promise<import('./runtime-tools.ts').QueuePreviewView>;
  /** F-164-T31: the agent runway per repository, read through the `runway` read grant. */
  liveIndexRunway?(): Promise<import('./workshop-runway.ts').LiveIndexRunwayView>;
  /** F-166-T02: each repository's harness version, audit and reviews, through the `project_health` read grant. */
  liveIndexHealth?(): Promise<import('./workshop-health.ts').LiveIndexHealthView>;
  /** F-149-T06: merged PRs per week and project, through the `work_stats` read grant. */
  liveIndexMerged?(): Promise<import('./workshop-merged.ts').LiveIndexMergedView>;
  /** F-191-T05: a PR's state for its buttons (gh, cached 30 s); throws for a repository outside the solution or allowlist. */
  githubPr?(repo: string, pr: number): Promise<import('./pr-state.ts').PrStateView>;
  /** F-170-T24: the median PR lead time, through the `trend_stats` read grant. */
  liveIndexLanding?(): Promise<import('./workshop-landing.ts').LiveIndexLandingView>;
  /** F-166-T05: the Gap review proposals, through the `gap_review` read grant. */
  liveIndexGaps?(): Promise<import('./workshop-gaps.ts').LiveIndexGapsView>;
  /** F-150: the coordinator's solution order, read by the reorder job on the configured checkout. */
  liveIndexOrder?(): Promise<import('./solution-order.ts').SolutionOrderView>;
  /** F-150: validates a proposed order against the base the card loaded (read-only); the gated PR re-validates. */
  proposeOrder?(input: unknown): Promise<import('./solution-order.ts').OrderProposal>;
  /** F-164: the Workshop's order draft in NERV's SQLite (operational state, committed as one reorder PR). */
  orderDrafts?(): import('./order-draft.ts').OrderDraftStore;
  /** F-196-T01: the last good answer of each index read, served marked stale when a read fails. */
  indexCache?(): import('./live-index-cache.ts').LiveIndexCache;
  /** F-164-T26: the Now pins, area positions and area order, read by the coordinator's reorder job from origin. */
  liveIndexPositions?(): Promise<import('./workshop-positions.ts').PositionsView>;
  proposePositions?(input: unknown): Promise<import('./workshop-positions.ts').PositionsProposal>;
  positionsDrafts?(): import('./order-draft.ts').PositionsDraftStore;
  /** F-169-T02: the owner's notes on steps. */
  stepNotes?(): import('./step-notes.ts').StepNoteStore;
  reviewMarks?(): import('./review-marks.ts').ReviewMarkStore;
  gapDecisions?(): import('./gap-decisions.ts').GapDecisionStore;
  /** F-166-T18: the owner's decisions on review findings. */
  findingDecisions?(): import('./finding-decisions.ts').FindingDecisionStore;
  /** F-174-T24: the SSH hosts the owner saved, label and alias only. */
  sshHosts?(): import('./ssh-hosts.ts').SshHostStore;
  gitSettings?: import('./git-settings.ts').GitSettingsApi | undefined;
  /** F-170-T04: the forecast's saved baselines. */
  baselines?(): import('./forecast-baseline.ts').BaselineStore;
  /** F-170-T10: the forecast settings the owner saved. */
  forecastSettings?(): import('./forecast-settings-store.ts').ForecastSettingsStore;
  /** F-268-T03: the owner's Save of the queues from a page or phone session, which is their approval. */
  saveQueueSetting?(
    setting: import('./queue-setting.ts').QueueSetting,
    by: 'page' | 'phone',
  ):
    | { settings: Partial<import('./forecast.ts').ForecastSettings> }
    | Promise<{ settings: Partial<import('./forecast.ts').ForecastSettings> }>;
  /** F-268-T07: the owner's Go on anyway past 90% of a subscription's window, or its end, from a page or phone session. */
  saveQueueGoOn?(go: import('./window-hold.ts').GoOn, by: 'page' | 'phone'): unknown;
  /** F-185-T04: the owner saved the forecast settings; `countChanged` when Queues in parallel changed. */
  queuesSaved?(countChanged: boolean): Promise<void>;
  /** F-164-T93: the queues the owner paused or stopped, one source for every page. */
  queueControls?(): import('./queue-store.ts').QueueControlRow[];
  /** F-213-T06: each queue's claude-sdk spend, for the queue card's cap line. */
  queueSpend?(): { queue: number; usd: number }[];
  /** F-268-T03: the API credit's limits in force (config apiCredit, else the default), for the Run panel. */
  creditLimits?(): { jobUsd: number; dayUsd: number };
  /** F-164-T93: Pause, Stop or Resume one queue, or Pause all and Resume all; the controls after it. */
  queueControl?(
    queue: number | 'all',
    action: import('./queue-runs.ts').QueueControlAction,
  ): Promise<import('./queue-store.ts').QueueControlRow[]>;
  /** B-283-T02: the average number of queues that ran a day over the last 14 days. */
  queuesRan?(): number;
  /** B-439-T06: each runner's newest queue job start, so /api/usage can say a usage source stopped. */
  runnerLastStarts?(): Map<string, string>;
  /** B-512-T01: the newest Codex job's usage-limit failure, for /api/usage when no other Codex reading holds. */
  codexLimitHit?(): import('./usage-allowance.ts').CodexLimitHit | null;
  /** B-439-T09: the last reading of `agy usage`, for /api/usage. */
  agyUsage?(): import('./agy-usage.ts').AgyUsage | null;
  /** B-439-T05: the Claude API credit grants from config.json and the recorded claude-sdk spend, for /api/usage. */
  apiCreditGrants?(): { grants: import('./usage-allowance.ts').ApiCreditGrant[]; spentSince(asOf?: string): number };
  /** F-191-T03: the merge trains for the river's Landing zone. */
  landingZone?(named?: readonly { repo: string; pr: number }[]): Promise<import('./landing-zone.ts').LandingZoneView>;
  /** F-181-T07: each queue's latest batch, for the batch river. */
  queueBatches?(): import('./queue-store.ts').ServedQueueBatch[];
  /** B-368-T04: the registered outside agents still alive, as read-only running jobs. */
  outsideAgentJobs?(): import('./coding-job-output.ts').CodingJobSummary[];
  /** F-181-T31: the batches before each queue's latest that ended in the last day, for the River's past. */
  queuePast?(): import('./queue-store.ts').PastQueueBatch[];
  /** F-185-T12: the open PR wait before a batch's next step, from the last count; null while nothing waits. */
  queuePrWait?(b: import('./queue-store.ts').QueueBatch): import('./queues.ts').PrWait | null;
  /** F-170-T15: the queue state, for the night queues' settings and drafts. */
  queues?(): import('./queue-store.ts').QueueStore;
  /** F-170-T15: Confirm batch: the night queue's drafts that fit the next night become its batch. */
  queueConfirm?(queue: number): Promise<import('./queue-store.ts').QueueBatch>;
  /** F-185-T14: freezes the queue's next batch once its batch is closed. */
  queueNext?(queue: number): Promise<import('./queue-store.ts').QueueNext>;
  /** F-169-T06: plain words on a step that waits on the owner, from the local model. */
  explainStep?(input: unknown): Promise<import('./step-explain.ts').ExplainAnswer>;
  /** Plain words on a Gap review record, from the local model. */
  explainGap?(input: unknown): Promise<import('./step-explain.ts').ExplainAnswer>;
  /** F-169-T04: checks owner notes against their repositories' origin before the Orange card. */
  proposeNotes?(input: unknown): Promise<{ ok: true; title: string; repos: string[] } | { ok: false; message: string }>;
  /** F-185-T03: a runner proposed for steps from the Gauntlet coding pack; writes nothing. */
  suggestRunners?(
    input: unknown,
  ): Promise<
    | { ok: true; runners: import('./step-runner.ts').RunnerSuggestion[]; passed: number; cases: number }
    | { ok: false; message: string; noRuns?: true }
  >;
  /** F-169-T07: checks a new record's project against its origin before the Orange card. */
  proposeNewRecord?(input: unknown): Promise<{ ok: true; id: string; title: string } | { ok: false; message: string }>;
  /** F-164-T27: checks an area edit with the coordinator's area-edit job against origin. */
  proposeAreaEdit?(input: unknown): Promise<import('./area-edit.ts').AreaEditProposal>;
  /** F-164: the Workshop's view settings (show done, expanded), shared between devices. */
  workshopViews?(): import('./order-draft.ts').WorkshopViewStore;
  /** F-164: a step's record Markdown, rendered and sanitised, from a configured repository checkout. */
  workshopDoc?(repo: unknown, file: unknown): import('./workshop-doc.ts').WorkshopDoc;
  /** F-181-T34: a feature's approved mock beside its latest side-by-side screenshot. */
  featureMock?(repo: unknown, record: unknown): import('./feature-mock.ts').FeatureMockView;
  /** B-168: the owner's configured language (`config.language`), for replies to requests with no language signal. */
  language?(): 'it' | 'en';
  selectExecution?(
    req: import('./model.ts').OrchestrationRequest,
  ): Promise<import('./model.ts').OrchestrationSelection>;
  runOrchestratedJob?(input: {
    orchestration: import('./model.ts').OrchestrationRequest;
    ask: { prompt: string; system?: string; maxTokens?: number; temperature?: number };
    timeoutMs?: number;
  }): Promise<{
    selection: import('./model.ts').OrchestrationSelection;
    inference: import('./model.ts').WorkerInferReply;
    provenance: import('./model.ts').OrchestratedProvenance;
  }>;
  dashboardRevision?(): string | Promise<string>;
  openEventCursors?(): { id: string; sequence: number }[] | Promise<{ id: string; sequence: number }[]>;
  modelUsage?(
    before?: number,
    limit?: number,
  ): Promise<{ items: (UsageRecord & { sequence: number })[]; next: number | null }>;
  reminderPage(
    before?: number,
    limit?: number,
  ): HistoryPage<Reminder & { sequence: number }> | Promise<HistoryPage<Reminder & { sequence: number }>>;
  inboxHistory(before?: number, limit?: number): HistoryPage<InboxEntry> | Promise<HistoryPage<InboxEntry>>;
  dashboardHistory(since: string): unknown | Promise<unknown>;
  list(): Reminder[] | Promise<Reminder[]>;
  pendingReminders(): Reminder[] | Promise<Reminder[]>;
  inboxPage(after?: number, limit?: number, afterId?: string): InboxPage | Promise<InboxPage>;
  add(
    title: string,
    due: string,
    now?: Date,
    options?: ReminderInput,
  ): (Reminder & { existing?: true }) | Promise<Reminder & { existing?: true }>;
  update(
    id: string,
    patch: { title?: string; due?: string; kind?: string; end?: string | null },
  ): Reminder | undefined | null | Promise<Reminder | undefined | null>;
  cancel(id: string): boolean | Promise<boolean>;
  /** B-170: the owner marked it done; false when it is not delivered, cancelled or unknown. */
  reminderDone?(id: string): boolean | Promise<boolean>;
  prWatch?(repo: string, prs: number[], ttlMs: number): string | Promise<string>;
  showList?(name: string): ListView | null | Promise<ListView | null>;
  toggleListItem?(
    itemId: string,
  ):
    | { list: OwnerList; items: ListItem[]; item: ListItem }
    | null
    | Promise<{ list: OwnerList; items: ListItem[]; item: ListItem } | null>;
  listsShow?(name: string): ListView | null | Promise<ListView | null>;
  batteryCards?(): BatteryDashboardCard[] | Promise<BatteryDashboardCard[]>;
  registerBattery?(
    input: import('./batteries.ts').RegisterBatteryInput,
  ):
    | { battery: import('./batteries.ts').BatteryRecord; items: BatteryDashboardCard[] }
    | Promise<{ battery: import('./batteries.ts').BatteryRecord; items: BatteryDashboardCard[] }>;
  listsToggle?(
    itemId: string,
    done?: boolean,
  ):
    | { list: OwnerList; item: ListItem; view: ListView }
    | null
    | Promise<{ list: OwnerList; item: ListItem; view: ListView } | null>;
  pushPublicKey?(): Promise<string> | string;
  /** F-124-T01: shared delivery state: what a channel did with an inbox item, and every channel's state of it. */
  recordDelivery?(
    id: string,
    channel: import('./delivery-state.ts').DeliveryChannel,
    outcome: import('./delivery-state.ts').DeliveryOutcome,
    reason?: string,
  ): boolean | Promise<boolean>;
  /** F-004-T09: push first, Telegram as fallback: due fallbacks (claimed once) and the phone's open receipt. */
  pushFallback?(
    deadlineMs: number,
  ): import('./delivery-state.ts').FallbackItem[] | Promise<import('./delivery-state.ts').FallbackItem[]>;
  pushOpened?(receipt: string): boolean | Promise<boolean>;
  /** B-149: the owner read an inbox item in the app, so the Telegram fallback skips it. False for an unknown item. */
  inboxRead?(id: string): boolean | Promise<boolean>;
  /** F-004-T11: the owner's answer to an inbox question, checked against its input surface; the first is kept. */
  inboxAnswer?(
    id: string,
    answer: unknown,
  ): import('./inbox-surfaces.ts').InboxAnswerResult | Promise<import('./inbox-surfaces.ts').InboxAnswerResult>;
  deliveryState?(
    id: string,
  ): import('./delivery-state.ts').DeliveryState | Promise<import('./delivery-state.ts').DeliveryState>;
  /** F-249-T03: which of these inbox items the owner has not read or opened yet. */
  unreadDeliveries?(ids: string[]): string[] | Promise<string[]>;
  savePushSubscription?(sub: {
    endpoint: string;
    p256dh: string;
    auth: string;
    userAgent?: string;
    deviceId?: string;
  }): Promise<void> | void;
  deletePushSubscription?(endpoint: string): Promise<boolean> | boolean;
  /** B-170: removes a revoked paired device's subscriptions. */
  forgetPushDevice?(deviceId: string): Promise<number> | number;
  /** F-174-T68: deletes the terminal layouts of devices that are no longer paired. */
  forgetUnpairedLayouts?(paired: string[]): Promise<void>;
  listPushSubscriptions?(): Promise<PushSubscriptionRecord[]> | PushSubscriptionRecord[];
  pushStatus?(): Promise<{ subscribed: boolean; count: number }> | { subscribed: boolean; count: number };
  inbox(): unknown | Promise<unknown>;
  doctor(options?: { refresh?: boolean }): object | Promise<object>;
  health(): object | Promise<object>;
  pendingApprovalIds(ids: string[]): string[] | Promise<string[]>;
  /** F-142-T04: of these requests or cards, those whose words stay on this computer (src/kept-here.ts). */
  keptHere: import('./kept-asks.ts').AsksKept;
  approvals(limit?: number, offset?: number): Approval[] | Promise<Approval[]>;
  /** F-249-T03: cards held in quiet hours: their time counts from when these end. */
  holdApprovals?(ids: string[]): void | Promise<void>;
  expiredApprovals?(
    since: string,
  ):
    | { tool: string; sortieId: string; title: string; expired: string }[]
    | Promise<{ tool: string; sortieId: string; title: string; expired: string }[]>;
  decide(
    id: string,
    decision: Decision,
    source?: 'api' | 'dashboard' | 'cli' | 'telegram' | `panel:${string}`,
    options?: { useSuggestedFix?: boolean; version?: string },
  ):
    | { decision: string; result?: unknown; error?: string }
    | Promise<{ decision: string; result?: unknown; error?: string }>;
  act?(action: OwnerAction): Promise<ActReply>;
  /** F-223-T05: a pending lane and its approval card. */
  proposeLane?(input: {
    refs?: string[];
    next?: import('./lane-next.ts').LaneNext;
    runner?: string;
    model: string;
    capUsd?: number;
    jobs?: number;
    until?: string;
  }): Promise<ActReply>;
  chat?(message: string, conversation?: string, options?: ChatOptions): Promise<ChatReply>;
  /** B-605: whether spoken words are a whole command of the conversation's open cooking session: they need no yes. */
  handsFree?(message: string, conversation?: string): boolean;
  queueStatus?(): QueueSnapshot;
  /** B-441-T01: each queue's health (GET /api/queues/health). */
  queueHealth?(): QueueHealth[];
  listsShow?(name: string): Promise<ListView | null> | ListView | null;
  listsToggle?(
    itemId: string,
    done?: boolean,
  ):
    | Promise<{ list: OwnerList; item: ListItem; view: ListView } | null>
    | { list: OwnerList; item: ListItem; view: ListView }
    | null;
  cancelQueued?(id: string): boolean;
  onResumed?(listener: (reply: ChatReply) => void): void;
  reloadModels?(): Promise<{ error?: string; kept?: boolean; models: unknown }>;
  modelSetup?(): Promise<ModelSetup>;
  /** F-259-T03: the models each runner's provider lists, for the web forms. */
  modelLists?(): ModelLists;
  /** F-161-T01: local and cloud models with category, parameter size, capabilities and gauntlet strength. */
  modelCatalogue?(): Promise<ModelCatalogue>;
  /** F-021-T05: the MCP tools granted on this base now, and the suspended ones, for the dashboard's tool list. */
  externalTools?(): Promise<ExternalTools>;
  /** F-045/F-051: the pilot roster for the dashboard (config.json pilots, read now). */
  pilotRoster?(): Pilot[] | Promise<Pilot[]>;
  /** F-148: the model calls in flight (pilot, role, model, sortie, start); no prompt or answer text. */
  thinking?(): Promise<ThinkingEntry[]>;
  /** F-145: the skills store, read-only (names, versions, stages and evaluation numbers). */
  skills?(): SkillOverview[];
  workLanes?(from: Date, to: Date): import('./work-lanes.ts').WorkLanes;
  /** F-090-T10: the newest coding jobs this service ran. */
  codingJobList?():
    import('./coding-job-runner.ts').CodingJobSummary[] | Promise<import('./coding-job-runner.ts').CodingJobSummary[]>;
  /** F-216-T08: a page of every coding job's runs, newest first. */
  codingRuns?(
    query: import('./coding-job-history.ts').CodingRunsQuery,
  ): import('./coding-job-history.ts').CodingRunsPage | Promise<import('./coding-job-history.ts').CodingRunsPage>;
  /** F-216-T11: the owner's own press on a coding job: no card. */
  pressJob?(ask: import('./job-press.ts').JobPress): Promise<import('./job-press.ts').JobPressed>;
  /** F-090-T10: a job's redacted live output after an offset; undefined for an unknown job. */
  codingJobOutput?(
    jobId: string,
    after: number,
  ):
    | import('./coding-job-output.ts').OutputRead
    | undefined
    | Promise<import('./coding-job-output.ts').OutputRead | undefined>;
  /** F-216-T02: a job's redacted actions that are new or changed after a cursor; undefined for an unknown job. */
  codingJobActions?(
    jobId: string,
    after: number,
  ):
    | import('./job-events.ts').JobActionsRead
    | undefined
    | Promise<import('./job-events.ts').JobActionsRead | undefined>;
  codingJobView?(jobId: string): CodingJobView | undefined | Promise<CodingJobView | undefined>;
  /** F-174-T32: compares two versions of a project; it only reads. */
  compare?(): import('./version-compare-routes.ts').CompareApi;
  /** F-216-T04: a coding job's changed files, and one of them as its two texts. */
  codingJobChanges?(jobId: string): Promise<import('./coding-job-changes.ts').CodingJobChanges | undefined>;
  codingJobFile?(
    jobId: string,
    head: string,
    n: number,
  ): ReturnType<typeof import('./coding-job-changes.ts').readCodingJobFile>;
  /** F-216-T13: what a job's change, or one file of it, does, in plain words from a local model. */
  explainCodingJob?(
    jobId: string,
    input: unknown,
  ): Promise<import('./change-explain.ts').ChangeAnswer | 'moved' | undefined>;
  /** F-216-T15: resolves untrusted failure paths against the job's own commit into safe link targets. */
  codingJobPlaces?(
    jobId: string,
    paths: readonly string[],
    options: { filesReady: boolean; filePlaces?: readonly string[] },
  ): Promise<import('./failure-links.ts').ResolvedFailurePlaces | undefined>;
  /** F-049-T09: live EVA instances per class, per machine, for the dashboard. */
  evaInstances?(): EvaInstancesSnapshot | Promise<EvaInstancesSnapshot>;
  /** F-215-T03: each other enrolled base's last usage sample (asks the bases while a panel is open); none off the main base. */
  baseUsage?(): Promise<import('./host-usage.ts').BaseUsageRow[]>;
  /** F-103-T03: process health samples, per-peer link load, thresholds, and deduplicated warnings. */
  healthMetrics?(): HealthMetricsSnapshot | Promise<HealthMetricsSnapshot>;
  /** B-111: where the serving process records its own health samples when it has no `db` of its own (a Runtime). */
  healthSampleStore?(): HealthSampleStore;
  setHealthThresholds?(thresholds: unknown): HealthThresholds | Promise<HealthThresholds>;
  scheduleSettings?(): ScheduleSettings | Promise<ScheduleSettings>;
  /** F-110-T04: brief time, time zone and Telegram freshness; every given field is checked before any is saved. */
  setScheduleSettings?(patch: unknown): ScheduleSettings | Promise<ScheduleSettings>;
  /** F-110-T05/T09: common settings view, main-base edit, and clearing one base override (none when not linked). */
  commonSettings?(): Promise<CommonSettingsView | undefined>;
  setCommonSettings?(values: unknown): Promise<{ seq: number; took: number }>;
  clearCommonOverride?(key: unknown): Promise<ClearedOverride>;
  languageSettings?(): { language: 'it' | 'en' } | Promise<{ language: 'it' | 'en' }>;
  setLanguage?(language: unknown): { language: 'it' | 'en' } | Promise<{ language: 'it' | 'en' }>;
  genericPilot?(): Pilot | Promise<Pilot>;
  changePilotModel?(id: string, model: string): Promise<Pilot[]>;
  addPilot?(entry: Pilot): Promise<Pilot[]>;
  updatePilot?(id: string, patch: PilotPatch): Promise<Pilot[]>;
  setPilotFlag?(id: string, flag: 'pinned' | 'retired', on: boolean): Promise<Pilot[]>;
  changeModels?(change: ModelChange): Promise<{ error?: string; kept?: boolean; models: unknown }>;
  /** Kaji bases with their live status (F-036): online when heard from within the last 90 s. */
  bases?(): Promise<(BaseEntry & { lastSeen: string | null; online: boolean; self: boolean })[]>;
  /** F-163-T01: this base's id and the other enrolled bases' dashboard origins, the last known, at once. */
  dashboards?(): { self?: string; origins: string[] };
  /** F-070: authenticated public operator directory (no private channel IDs). */
  operators?(): Promise<PublicOperatorInfo[]>;
  resolveOperator?(query: string): Promise<OperatorResolution>;
  /** Lilith for the owner (dashboard): admin-only over REST, never on the read-only socket. */
  lilith?: {
    list(): Promise<Fact[]>;
    episodes(): Promise<Episode[]>;
    add(text: string): Promise<Fact>;
    edit(id: string, text: string): Promise<Fact | null>;
    forget(id: string): Promise<boolean>;
    share(id: string, shareable: boolean): Promise<Fact | null>;
    history(id: string): Promise<unknown[]>;
  };
  consolidate?(): Promise<{ summary?: string; exchanges: number; proposed: number; skipped: number; error?: string }>;
  /** `takenBack` (F-011-T18): the request itself was wrong, which says nothing about a pilot who advised on it. */
  spear?(id: string, reason: string, takenBack?: boolean): Speared | null | Promise<Speared | null>;
  /** F-257-T01: sends a failed sortie's action again on a new card, linked to it; null for an unknown ID. */
  retrySortie?(id: string): Promise<RetriedSortie | null>;
  events(sortieId: string, after?: number, limit?: number): SortieEvent[] | Promise<SortieEvent[]>;
  sorties(limit?: number, before?: string, q?: string): SortieSummary[] | Promise<SortieSummary[]>;
  closedSince?(
    since: string,
  ):
    | { done: number; failed: number; failures: { id: string; title: string; closed: string }[] }
    | Promise<{ done: number; failed: number; failures: { id: string; title: string; closed: string }[] }>;
  timingSummary?(since: string): RoleTimingStats[] | Promise<RoleTimingStats[]>;
  sortie(
    id: string,
  ): (SortieSummary & { detail: ActionDetail[] }) | null | Promise<(SortieSummary & { detail: ActionDetail[] }) | null>;
  remoteSortie?(
    baseId: string,
    sortieId: string,
  ): Promise<{
    base: { id: string; name: string };
    sortie: SortieSummary & { detail: ActionDetail[] };
    events: SortieEvent[];
  } | null>;
  ask?(ask: Ask): Promise<Reply>;
}

/** F-046: guard against exact-duplicate memory/reminder adds and enrich memory.edit with oldText. */
export function guardActionDuplicates(
  tool: string,
  args: Record<string, unknown>,
  memory: readonly Recalled[],
  steps: readonly Step[],
  pendingReminders: readonly Reminder[],
): { error: string } | { args: Record<string, unknown> } {
  if (slicedPlateRefusal(tool, steps)) return { error: slicedPlateRefusal(tool, steps)! };
  const knownFacts = [
    ...memory.map((m) => ({ id: m.id, text: m.text })),
    ...steps.flatMap((s) =>
      s.tool === 'memory.recall' && Array.isArray(s.result)
        ? (s.result as { id?: unknown; text?: unknown }[]).flatMap((f) =>
            typeof f?.id === 'string' && typeof f?.text === 'string' ? [{ id: f.id, text: f.text }] : [],
          )
        : [],
    ),
  ];
  if (tool === 'memory.remember' && typeof args.text === 'string') {
    const dup = knownFacts.find((f) => factKey(f.text) === factKey(args.text as string));
    if (dup) {
      return {
        error: `Already exists in memory (id ${dup.id}: "${dup.text}"). Do not propose memory.remember; reply to the owner that it already exists.`,
      };
    }
  }
  let nextArgs = args;
  if (tool === 'memory.edit' && typeof args.id === 'string' && typeof args.text === 'string') {
    const existing = knownFacts.find((f) => f.id === args.id);
    if (existing) {
      if (factKey(existing.text) === factKey(args.text)) {
        return {
          error: `Fact ${existing.id} already has that text ("${existing.text}"). Do not propose memory.edit; reply to the owner that it already exists.`,
        };
      }
      if (args.oldText === undefined) nextArgs = { ...args, oldText: existing.text };
    }
  }
  if (tool === 'reminders.add' && typeof args.title === 'string' && typeof args.due === 'string') {
    const normTitle = args.title.trim().replace(/\s+/g, ' ').toLowerCase();
    const targetKind = typeof args.kind === 'string' ? args.kind : 'at';
    const targetDueMs = Date.parse(args.due);
    const dup = pendingReminders.find((r) => {
      if (r.title.trim().replace(/\s+/g, ' ').toLowerCase() !== normTitle) return false;
      if (r.kind !== targetKind) return false;
      if (targetKind === 'all-day') return r.due.slice(0, 10) === (args.due as string).slice(0, 10);
      return Number.isFinite(targetDueMs) && Math.abs(Date.parse(r.due) - targetDueMs) < 60_000;
    });
    if (dup) {
      return {
        error: `This reminder already exists (id ${dup.id}: "${dup.title}", due ${dup.due}). Do not propose reminders.add; reply to the owner that it already exists.`,
      };
    }
  }
  return { args: nextArgs };
}
