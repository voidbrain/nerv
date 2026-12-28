import type { PauseAsk } from './store-sorties.ts';
// Storage boundary (A): the isolated child that owns SQLite, the ticker and the inbox; the coordinator reaches it only
// through schema-validated JSON-RPC IPC.
import { readModelLists } from './model-discovery.ts';
import { onStopSignal } from './stop-signals.ts';
import { provideModelLists } from './runner-models.ts';
import { recordHealth } from './milestones.ts';
import type { DeliveryChannel, DeliveryOutcome } from './delivery-state.ts';
import type { WorkerItem, WorkerContext, WorkerLease } from './worker-jobs.ts';
import type { RunReason } from './instrumentality-runs.ts';
import { parsePrices, type UsageObservation } from './model-usage.ts';
import { stepTokens } from './run-trace.ts';
import { PieceModelLink } from './orchestration-link.ts';
import { pieceRunner, type PieceModelReply } from './orchestration-turns.ts';
import { MISATO_SOURCE, OWNER_SOURCE, Store, settledOutcome } from './store.ts';
import {
  forgetOpenTerminal,
  forgetUnpairedLayouts,
  listOpenTerminals,
  readTerminalLayout,
  saveOpenTerminal,
  saveTerminalLayout,
  usedCommands,
  useCommand,
  type OpenTerminalRecord,
} from './terminal-layout.ts';
import type { SavedWindow } from './terminal-view.ts';
import {
  recordTerminalClosed,
  recordTerminalOpen,
  recordTerminalUnknown,
  type TerminalEnd,
  type TerminalOpening,
} from './terminal-ledger.ts';
import { recordOwnerUse } from './owner-records.ts';
import { gitCall } from './git-calls.ts';
import { createCdpBrowserDriver } from './browser-cdp-driver.ts';
import { endMacHelpers, liveDesktopControl } from './desktop-macos-driver.ts';
import { underTestRunner } from './slicer.ts';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startupWatch } from './startup-watch.ts';
import { watchThisProcess } from './held-watch.ts';
import { CoordinatorAuthorityError } from './coordinator-authority.ts';
import type { AgencySnapshot } from './executors.ts';
import type { Verdict } from './policy.ts';
import { MAX_FRAME_BYTES, READY, REFUSED_BEFORE_GATE, RpcFault, startupStep } from './rpc.ts';
import { ownServers } from './own-servers.ts';
import { readConfig, readScrolls } from './config.ts';
import { databaseInUse } from './database-in-use.ts';
import { Registry, type SignedRecord } from './kaji.ts';
import { factKey } from './memory.ts';
import { readConversation } from './conversation-reads.ts';
import { toolName } from './mcp.ts';
import { runSessionLimitTick } from './session-limit-resume.ts';
import { PrPoller } from './pr-threads.ts';
import { nameOpenedPrAsync, transientPushError } from './coding-job.ts';
import type { NoticeLevel } from './notice-levels.ts';
import { AUTO_LAND_MS } from './auto-land.ts';
import { landFailure } from './queue-land.ts';
import type { PeerApproval } from './peer-approval.ts';
// B-126-T02: each start-up step is reported before it runs, and one turn of the event loop lets the report go out, so
// a coordinator still waiting for READY at its deadline can say whether this child was loading, opening the database
// or ticking.
// B-126-T03: a step that blocks the main thread (an SQLite call) cannot be reported over IPC; the watch, on its own
// thread, writes the step it is stuck in to the error output after 10 s, which a not-ready error quotes.
const watch = startupWatch('nervous', 10_000);
const step = async (name: string) => {
  watch.step(name);
  process.send?.(startupStep(name));
  await new Promise((done) => setImmediate(done));
};
await step('modules loaded');
await step('opening the database');
// argv: database path, then the data home whose scrolls.json sets the gate rules (defaults when absent).
const openStore = () => {
  try {
    return new Store(process.argv[2]!, process.argv[3] ? readScrolls(process.argv[3]) : undefined, {
      ...(process.argv[3] ? { home: process.argv[3] } : {}),
      onStep: (name) => watch.step(name),
    });
  } catch (e) {
    throw databaseInUse(e, process.argv[3]);
  }
};
const store = openStore();
/** The owner's price snapshots as they are now; none readable means none. */
const currentPrices = () => {
  try {
    return parsePrices(JSON.parse(readFileSync(join(process.argv[3]!, 'model-prices.json'), 'utf8')));
  } catch {
    return [];
  }
};
provideModelLists(() => readModelLists(process.argv[3] ?? '')); // F-259-T03: the models a queue may name
// F-121-T02: under the test runner only, a test's Runtime records Bambu Connect hand-offs to a file.
const bambuLaunchLog = process.argv.find((arg) => arg.startsWith('--bambu-launch-log='))?.slice(19);
if (bambuLaunchLog && underTestRunner()) {
  store.bambuLauncher = (importLink) => {
    appendFileSync(bambuLaunchLog, `${importLink}\n`);
    return { opened: true };
  };
}
// F-089-T06: under the test runner only, a test's Runtime lets browser.click attach the CDP driver to the fake
// DevTools endpoint on config.json's debugging port (the default driver refuses under the test runner).
if (process.argv.includes('--browser-cdp-test') && underTestRunner()) {
  store.browserDriver = (port) => createCdpBrowserDriver({ port, settleMs: 1 });
}
// F-092-T05: only the service drives the desktop (macOS credits Accessibility to this node); under the test runner the
// live control refuses, so no test moves the mouse.
store.desktop = liveDesktopControl();
// B-436-T09: the first permission check runs now, beside the rest, so the first doctor has its answer.
store.desktop.status();
// F-185-T04: before any job begins, a coding job whose runner (a nervous process before this one) is gone becomes
// uncertain, and the queue jobs and grants it ran under are interrupted (docs/design/F-185-T04.md, item 10).
await step('recovering interrupted jobs');
store.recoverQueues();
// F-185-T04: under the test runner only, a test's Runtime runs a fake coding agent that writes each start to a file.
const codingAgentLog = process.argv.find((arg) => arg.startsWith('--coding-agent-log='))?.slice(19);
if (codingAgentLog && underTestRunner()) {
  store.codingAgentRunner = (agent, model) => async (worktree, prompt, _signal, onOutput) => {
    appendFileSync(codingAgentLog, `${JSON.stringify({ agent, model: model ?? null, worktree, prompt })}\n`);
    // B-577: it prints what the test put beside its log.
    if (existsSync(`${codingAgentLog}.out`)) onOutput?.(readFileSync(`${codingAgentLog}.out`, 'utf8'));
    return { testPassed: true, testSummary: 'fake agent', tokens: 0, costUsd: 0 };
  };
}
// F-191-T07: landings a stopped service left running wait again and run (only the service lands, never a CLI process).
store.lander?.resume();
// F-185-T34, review of #1888: a push a queue grant approved whose executor never ran (a stop in between) runs now, once.
try {
  store.resumeGrantPushes();
} catch (e) {
  console.error(`Queue grant pushes not resumed: ${e instanceof Error ? e.message : String(e)}`);
}
// F-173-T03: the one PR poller inside NERV, never one per agent: it follows the PRs that have a thread.
// B-438-T02: it also tries again to name, in its step's record, a PR NERV opened but could not name.
const prPoller = new PrPoller(store.prThreads, undefined, {
  name: (naming) => nameOpenedPrAsync(naming),
  transient: transientPushError,
  notify: (message) => store.addCodingJobNotice(message, undefined, undefined, 'info'),
});
prPoller.start();
// F-191-T11: automatic landing, now and every few minutes, one pass at a time.
let landing = false;
const autoLand = () => {
  if (landing) return;
  landing = true;
  void store
    .autoLand()
    .catch((e: unknown) => console.error(`Automatic landing failed: ${e instanceof Error ? e.message : String(e)}`))
    .finally(() => {
      landing = false;
    });
};
const landTimer = setInterval(autoLand, AUTO_LAND_MS);
autoLand();
// F-016-T16: a standby, fenced or lease-expired base runs no coordinator tick (the authority check refuses it),
// quietly; worker-scoped expiry still runs.
// F-135-T03: when the scheduler last finished a tick; the ping reports it, and the Kaji heartbeat stops when it is old.
let lastTick = Date.now();
const schedule = () => {
  try {
    store.tick();
  } catch (e) {
    if (!(e instanceof CoordinatorAuthorityError)) throw e;
  }
  store.expire();
  lastTick = Date.now();
};
await step('first scheduler tick');
schedule();
const { dispatch, run: timed } = watchThisProcess((line) => console.error(line));
const timer = setInterval(() => {
  try {
    timed('the scheduler', schedule);
  } catch {
    console.error('Nervous scheduler tick failed.');
  }
}, 250);
// F-090-T04: coding sessions recorded at their usage limit are resumed once after the reset. The run is an asynchronous
// child process, so the scheduler keeps ticking meanwhile; one pass at a time.
let resuming: Promise<void> | undefined;
const stopResumes = new AbortController();
const killResumes = new AbortController();
const resumeLimited = () => {
  if (resuming) return;
  let started = false;
  // B-608: said to the coordinator, which gives this process time to end the session before it kills it.
  const say = (on: boolean) => process.connected && process.send?.({ nerv: 'resuming', on });
  resuming = runSessionLimitTick(store.sessionLimits, store.resumeIntents, {
    owner: `serve:${process.pid}`,
    signal: stopResumes.signal,
    force: killResumes.signal,
    // With the 1.5 seconds the session has to end: within the 5 seconds macOS gives the service.
    lastLookMs: 1500,
    holdUnseen: true,
    // Read only when a job is due: reading it makes tables, and none may come after the Store has opened (B-444-T11).
    jobs: { resumeDue: (jobId, now) => store.codingJobs?.resumeDue(jobId, now) },
    onStart: () => {
      started = true;
      say(true);
    },
    notify: (message, level) =>
      store.addBrief(message.length > 4000 ? `${message.slice(0, 3999)}…` : message, new Date(), undefined, { level })
        .id,
  })
    .then(() => undefined)
    .catch(() => console.error('Session-limit resume pass failed.'))
    .finally(() => {
      resuming = undefined;
      if (started && !stopResumes.signal.aborted) say(false);
    });
};
const resumeTimer = setInterval(resumeLimited, 60_000);
resumeLimited();
const registry = () =>
  new Registry(
    store.db,
    process.argv[3]
      ? (() => {
          try {
            return readConfig(process.argv[3]!).kaji?.root;
          } catch {
            return undefined;
          }
        })()
      : undefined,
  );
// F-021: granted MCP tools as the gate knows them (effect class from the grant), read from config when asked.
const external = () => {
  try {
    const t = process.argv[3] ? readConfig(process.argv[3]).tools : undefined;
    // F-159: an off module's grants are kept in config.json but grant nothing until it is on again.
    const off = (t?.mcp ?? []).filter((s) => s.off).map((s) => s.id);
    const mine = t ? ownServers(process.argv[3]!, t.mcp) : new Set<string>();
    return (t?.grants ?? [])
      .filter((g) => !off.includes(g.server))
      .map((g) => ({
        name: toolName(g.server, g.tool),
        effect: g.effect,
        eva: `eva-${g.eva}` as const,
        ...(g.allowTainted ? { allowTainted: true as const } : {}),
        ...(mine.has(g.server) ? { mine: true as const } : {}),
      }));
  } catch {
    return [];
  }
};
// F-193-T13: the runner of approved plans. Nothing starts a plan yet: F-193-T05 will, after the owner's approval.
const pieceModel = new PieceModelLink((message) => process.send?.(message));
const planRunner = pieceRunner({
  store,
  pilots: () => (process.argv[3] ? (readConfig(process.argv[3]).pilots ?? []) : []),
  model: pieceModel.ask,
});
process.on('message', (value: unknown) => {
  // B-608-T04: NERV is stopping; the resumed session ends beside the rest, and at once when the owner asks again.
  const resumes = value as { nerv?: unknown; now?: unknown } | null;
  if (resumes?.nerv === 'stop-resumes') {
    stopResumes.abort();
    if (resumes.now === true) killResumes.abort();
    return;
  }
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_FRAME_BYTES) {
    process.exitCode = 1;
    stop();
    return;
  }
  void dispatch(value, (method, params) => {
    switch (method) {
      case 'instrumentality.claim':
        return store.instrumentality.claim(params.slot as string, params.now as string);
      case 'instrumentality.finish':
        return store.instrumentality.finish(
          params.id as string,
          params.status as 'failed' | 'completed' | 'skipped',
          params.reason as RunReason | null,
          params.now as string,
        );
      case 'instrumentality.latest':
        return store.instrumentality.latest();
      case 'dashboard.revision':
        return store.dashboardRevision();
      case 'events.cursors':
        return store.openEventCursors();
      case 'usage.begin':
        return store.usage.begin(params.operation as string);
      case 'usage.finish':
        store.usage.finish(
          params.id as string,
          params.observation as UsageObservation | null,
          parsePrices(params.prices),
        );
        return true;
      case 'lanes.next':
        // F-223-T06: the lane starter's next starts (expired lanes stop here).
        return store.prepareLaneStarts().then(() => store.laneStarts());
      case 'lanes.propose':
        // F-223-T05: a pending lane; its card is proposed by the coordinator through the gate.
        return store
          .createLane(
            params as {
              refs: string[];
              runner?: string;
              model: string;
              capUsd?: number;
              jobs?: number;
              until?: string;
            },
          )
          .then((lane) => lane.card);
      case 'coding.list':
        // F-090-T10: the newest coding jobs and their live output, read-only.
        return store.codingJobs?.list() ?? [];
      case 'coding.runs':
        // F-216-T08: a page of every run, newest first, read-only.
        return store.codingRuns(params as import('./coding-job-history.ts').CodingRunsQuery);
      case 'coding.output':
        return store.codingJobs?.output(params.jobId as string, params.after as number) ?? null;
      case 'coding.actions':
        return store.codingJobs?.actions(params.jobId as string, params.after as number) ?? null;
      case 'coding.runInfo':
        return store.codingRunInfo(params.jobId as string) ?? null;
      case 'queue.startStep':
        return store.queueStartPrepared(params as unknown as import('./queue-start.ts').StartStepParams);
      case 'queue.coverBatch':
        // F-185-T34: a batch of a queue whose grant holds starts with no card.
        return store.queueCoverBatch(params as { grant: string; request: string; card: unknown });
      case 'queue.saveSetting':
        return store.saveQueueSetting(
          params.setting as import('./queue-setting.ts').QueueSetting,
          params.by as 'page' | 'phone',
        );
      case 'queue.goOn':
        return store.saveQueueGoOn(params.go as import('./window-hold.ts').GoOn, params.by as 'page' | 'phone');
      case 'queue.landGreen':
        // B-540: only an RpcFault's words reach the caller, so the reason is one, in fixed words.
        return store.queueLandGreen(params.repo as string).catch((e: unknown) => {
          throw new RpcFault(-32603, landFailure(e));
        });
      case 'queue.stopJob':
        return store.queueStopJob(params.queue as number);
      case 'coding.modelLeases':
        // F-090-T14: local model slots held by running coding jobs, for the brain's per-model budget.
        return store.codingJobs?.modelLeases() ?? {};
      case 'orchestration.modelReply':
        pieceModel.answered(params as unknown as PieceModelReply & { id: string });
        return {};
      case 'usage.cloudSpend':
        // B-532-T01: a call recorded without a price is priced again with the snapshots as they are now.
        return store.usage.cloudSpend(params.since as string, currentPrices());
      case 'usage.page':
        return store.usage.page(params.before as number | undefined, params.limit as number | undefined);
      case 'runtime.ping':
        return { role: 'nervous', pid: process.pid, tick: lastTick };
      case 'runtime.doctor':
        return store.serviceDoctor();
      case 'reminders.list': {
        const p = store.reminderPage(0, 50);
        if (p.next) throw new Error('Use reminders.page.');
        return p.items.sort((a, b) => a.due.localeCompare(b.due));
      }
      case 'reminders.page':
        return store.reminderPage(params.before as number | undefined, params.limit as number | undefined);
      case 'inbox.history':
        return store.inboxHistory(params.before as number | undefined, params.limit as number | undefined);
      case 'dashboard.history':
        return store.dashboardHistory(params.since as string);
      case 'reminders.pending':
        return store.pendingReminders();
      case 'lists.show':
        return store.showList(params.list as string);
      case 'lists.toggle':
        return store.toggleListItem(params.itemId as string);
      case 'lists.setDone':
        return store.listsToggle(params.itemId as string, params.done as boolean | undefined);
      case 'reminders.add':
        try {
          return store.add(params.title as string, params.due as string, new Date(), {
            ...(params.kind !== undefined ? { kind: params.kind as string } : {}),
            ...(params.end !== undefined ? { end: params.end as string | null } : {}),
          });
        } catch {
          throw new Error('Invalid reminder.');
        }
      case 'reminders.update': {
        let r;
        try {
          r = store.update(params.id as string, {
            ...(params.title !== undefined ? { title: params.title as string } : {}),
            ...(params.due !== undefined ? { due: params.due as string } : {}),
            ...(params.kind !== undefined ? { kind: params.kind as string } : {}),
            ...(params.end !== undefined ? { end: params.end as string | null } : {}),
          });
        } catch {
          throw new Error('Invalid reminder.');
        }
        return r ?? null;
      }
      case 'reminders.cancel':
        return store.cancel(params.id as string);
      case 'reminders.done':
        return store.reminderDone(params.id as string);
      case 'push.key':
        return store.pushPublicKey();
      case 'push.subscribe':
        store.savePushSubscription({
          endpoint: params.endpoint as string,
          p256dh: params.p256dh as string,
          auth: params.auth as string,
          ...(params.userAgent ? { userAgent: params.userAgent as string } : {}),
          ...(params.deviceId ? { deviceId: params.deviceId as string } : {}),
        });
        return { ok: true };
      case 'push.forgetDevice':
        return store.forgetPushDevice(params.deviceId as string);
      case 'push.unsubscribe':
        return { ok: store.deletePushSubscription(params.endpoint as string) };
      case 'deliveries.record':
        return store.recordDelivery(
          params.id as string,
          params.channel as DeliveryChannel,
          params.outcome as DeliveryOutcome,
          params.reason as string | undefined,
        );
      case 'deliveries.fallback':
        return store.pushFallback(params.deadlineMs as number);
      case 'push.opened':
        return store.pushOpened(params.receipt as string);
      case 'inbox.read':
        return store.inboxRead(params.id as string);
      case 'inbox.answer':
        return store.inboxAnswer(params.id as string, params.answer);
      case 'deliveries.state':
        return store.deliveryState(params.id as string);
      case 'deliveries.unread':
        return store.unreadDeliveries(params.ids as string[]);
      case 'push.status': {
        const subs = store.listPushSubscriptions();
        return { subscribed: subs.length > 0, count: subs.length };
      }
      case 'inbox.list': {
        const p = store.inboxHistory(0, 50);
        if (p.next) throw new Error('Use inbox.history.');
        return p.items;
      }
      case 'inbox.brief':
        return store.addBrief(params.message as string, new Date(), params.day as string | undefined, {
          beforeStop: params.beforeStop === true,
          inboxOnly: params.inboxOnly === true,
          ...(params.level ? { level: params.level as NoticeLevel } : {}),
        });
      case 'inbox.lastBrief':
        return store.lastBrief();
      case 'inbox.notice':
        return store.toolNotice(params.sortieId as string, params.message as string);
      case 'alerts.ingest':
        return store.ingestAlerts(
          params.instance as string,
          typeof params.text === 'string' ? { text: params.text } : { error: (params.error as string) ?? 'no answer' },
          params.language as 'it' | 'en',
        );
      case 'alerts.reads':
        return store.alertReads();
      case 'approvals.expired':
        return store.expiredApprovals(params.since as string);
      case 'approvals.pendingIds':
        return store.pendingApprovalIds(params.ids as string[]);
      case 'approvals.hold':
        return store.holdApprovals(params.ids as string[]);
      case 'approvals.pending':
        return store.approvals(params.limit as number | undefined, params.offset as number | undefined);
      case 'batteries.cards':
        return store.batteryCards();
      case 'batteries.register':
        return store.registerBattery(params as unknown as import('./batteries.ts').RegisterBatteryInput);
      case 'approvals.decide':
        return settledOutcome(
          store.decide(params.id as string, params.decision as 'approve' | 'reject' | 'edit', params.source as string, {
            ...(params.useSuggestedFix === true ? { useSuggestedFix: true } : {}),
            ...(typeof params.version === 'string' ? { version: params.version } : {}),
          }),
        );
      case 'events.page':
        return store.events(
          params.sortieId as string,
          params.after as number | undefined,
          params.limit as number | undefined,
        );
      case 'sorties.list':
        return store.sorties(
          params.limit as number | undefined,
          params.before as string | undefined,
          params.q as string | undefined,
        );
      case 'sorties.get':
        return store.sortie(params.id as string);
      case 'sorties.closedSince':
        return store.closedSince(params.since as string);
      case 'pilots.unmatched':
        return store.unmatched(params.domain as string, params.since as string);
      case 'actions.shadowVote':
        return store.shadowVote(params.sortieId as string, params.actionId as string, {
          seat: params.seat as string,
          vote: params.vote as 'approve',
          reason: params.reason as string,
          ...(typeof params.confidence === 'number' ? { confidence: params.confidence } : {}),
        });
      case 'sorties.explain':
        return store.explain(params.ref as string);
      case 'sorties.spear':
        return store.spear(params.id as string, params.reason as string);
      case 'sorties.retry':
        // Its refusals are for the owner to read (F-257-T01).
        return store.retrySortie(params.id as string).catch((e: unknown) => {
          throw e instanceof RpcFault
            ? e
            : new RpcFault(REFUSED_BEFORE_GATE, e instanceof Error ? e.message.slice(0, 500) : 'Refused.');
        });
      case 'context.intake':
        return store.ledger.intake(
          params.sortieId as string,
          params.source as string,
          params.trust as 'trusted' | 'tainted',
        );
      case 'watch.poll':
        return store.watchPoll();
      case 'watch.recover':
        return store.watchRecover();
      case 'watch.claim':
        return store.watchClaim();
      case 'watch.get':
        return store.watchContext(params.sortieId as string);
      case 'watch.plan':
        return store.watchPlan(params.sortieId as string);
      case 'watch.finish':
        return store.watchFinish(params.sortieId as string, params.status as 'done' | 'failed', params.reply as string);
      case 'sorties.open':
        return store.ledger.openSortie(
          params.source === 'misato'
            ? MISATO_SOURCE
            : params.source === 'instrumentality'
              ? 'instrumentality'
              : params.source === 'marduk'
                ? 'marduk'
                : OWNER_SOURCE,
          params.title as string,
          'trusted',
        );
      case 'sorties.finish': {
        const id = params.sortieId as string;
        if (params.reply && store.sortie(id)?.status !== 'revoked')
          store.ledger.reply(
            id,
            params.reply as string,
            new Date(),
            typeof params.durationMs === 'number' ? params.durationMs : undefined,
            typeof params.model === 'string' ? params.model : undefined,
            stepTokens({ inputTokens: params.tokensIn, outputTokens: params.tokensOut }),
          );
        return params.status
          ? store.ledger.close(
              id,
              params.status as 'done' | 'failed',
              new Date(),
              typeof params.reason === 'string' ? params.reason : undefined,
            )
          : false;
      }
      case 'sorties.remoteResults':
        return store.ledger.remoteResults(params.sortieId as string);
      case 'sorties.timings':
        return store.timingSummary(params.since as string);
      case 'misato.note':
        return store.ledger.note(params.sortieId as string, params.kind as 'misato.step', params.payload as never);
      case 'misato.resumable':
        return store.ledger.resumable();
      case 'misato.interrupted':
        return store.ledger.interrupted(params.before as string);
      case 'misato.closeInterrupted':
        return store.ledger.closeInterrupted(params.sortieId as string, params.reply as string);
      // The owner's own changes (dashboard): source owner, every change in the fact's history.
      case 'memory.list':
        return store.memory.list(params.limit as number | undefined);
      case 'memory.add':
        return store.memory.add(params.text, 'owner');
      case 'memory.edit':
        return store.memory.edit(params.id as string, params.text, 'owner') ?? null;
      case 'memory.forget':
        return store.memory.forget(params.id as string, 'owner');
      case 'memory.share':
        return store.memory.share(params.id as string, params.shareable as boolean, 'owner') ?? null;
      case 'memory.history':
        return store.memory.historyOf(params.id as string);
      // Kaji registry for the coordinator's link: the root is re-read from config so an import while running applies.
      // F-083-T06: one saved document by exact title or id, else the only one a recall finds; null when unclear.
      case 'documents.find': {
        const q = params.query as string;
        const exact = store.documents.get(q);
        const found = exact ? [exact] : store.documents.recall(q);
        const doc = exact ?? (found.length === 1 ? found[0]! : null);
        if (!doc) return null;
        const photos = store.photos.list('recipe', doc.id).map((p) => ({
          id: p.id,
          url: p.url,
          ...(p.caption ? { caption: p.caption } : {}),
          stepIndex: p.stepIndex,
        }));
        return { title: doc.title, body: doc.body, ...(photos.length ? { photos } : {}) };
      }
      // F-143-T03: every saved document a recall finds, with its photo count, so chat can ask which one.
      case 'documents.matches':
        return store.documents.recall(params.query as string).map((d) => ({
          id: d.id,
          name: d.title,
          imageCount: store.photos.list('recipe', d.id).length,
        }));
      case 'kaji.bases':
        return registry().bases();
      case 'kaji.records':
        return registry().records();
      case 'kaji.lastSeen':
        return registry().lastSeen();
      case 'kaji.main':
        return registry().main() ?? null;
      case 'kaji.outboxCancels':
        return store.cancelledWorkerOutbox();
      case 'kaji.outboxAttempt':
        store.attemptWorkerOutbox(params.id as string);
        return true;
      case 'kaji.outboxHeld':
        return store.heldWorkerOutbox(params.before as number | undefined);
      case 'kaji.outbox':
        return store.outbox();
      case 'kaji.outboxProgress':
        return store.outboxProgress(params.id as string, params.result, params.said as { base: string; text: string });
      case 'kaji.outboxDone':
        return store.outboxDone(
          params.id as string,
          params.result,
          params.said as { base: string; text: string } | undefined,
        );
      case 'worker.open': {
        store.assertWorkerAuthority(params.owner as string, params.key as string, params.ownerKey as string);
        const opened = store.workerJobs.open(
          params.owner as string,
          params.session as string,
          Date.now(),
          params.key as string,
          params.ownerKey as string,
        );
        store.expire();
        return opened;
      }
      case 'worker.close':
        store.workerJobs.close(params.owner as string, params.session as string);
        store.expire();
        return true;
      case 'worker.claim':
        store.assertWorkerAuthority(params.owner as string, params.key as string, params.ownerKey as string);
        return store.workerJobs.claim(
          params.owner as string,
          params.item as unknown as WorkerItem,
          params.context as WorkerContext | undefined,
          Date.now(),
          params.key as string,
          params.ownerKey as string,
        );
      case 'worker.cancel':
        store.assertWorkerAuthority(params.owner as string, params.key as string, params.ownerKey as string);
        return store.cancelWorker(params.owner as string, params.id as string, params.reason as string, 'coordinator');
      case 'worker.finish':
        store.workerJobs.finish(params.lease as unknown as WorkerLease, params.result);
        return true;
      case 'kaji.add': {
        const r = registry();
        let added = 0;
        for (const rec of params.records as SignedRecord[]) {
          try {
            if (r.add(rec) === 'added') added++;
          } catch {
            /* a record not signed by our root is dropped */
          }
        }
        return added;
      }
      case 'milestones.health':
        return (
          recordHealth(
            store.db,
            params.scope as 'base' | 'route',
            params.subject as string,
            params.ok as boolean,
            params.at as string,
          ) ?? null
        );
      case 'kaji.seen':
        return registry().seen(params.updates as Record<string, string>);
      case 'memory.lastRequest':
        return store.ledger.lastRequestAt();
      case 'memory.episodes':
        return store.memory.episodes(params.limit as number | undefined);
      case 'memory.exchanges':
        return store.ledger.exchangesBetween(params.since as string, params.until as string);
      case 'memory.known': {
        // Known = already a fact, or already waiting on a memory.remember card: either way no second card.
        const waiting = store
          .approvals(5)
          .filter((a) => a.card.tool === 'memory.remember')
          .map((a) => String(a.card.args.text ?? ''));
        const known = new Set([...store.memory.list(200).map((f) => f.text), ...waiting].map(factKey));
        return (params.texts as string[]).filter((t) => known.has(factKey(t)));
      }
      case 'memory.saveEpisode':
        return store.saveEpisode(params as never);
      case 'memory.recall': {
        // Facts first, then up to two of Instrumentality's summaries (F-022); summaries come from the owner's own
        // conversations, so they are local-only and never offered to the cloud route.
        const text = params.text as string;
        return [
          ...store.memory
            .recall(text)
            .map((f) => ({ id: f.id, text: f.text, shareable: f.shareable, tainted: f.tainted, source: f.source })),
          ...store.memory.recallEpisodes(text, 2).map((e) => ({
            id: e.id,
            text: e.summary,
            shareable: false,
            tainted: e.tainted !== false,
            source: 'episode:' + e.id,
            kind: 'summary',
            when: e.until.slice(0, 10),
          })),
        ];
      }
      case 'misato.ask':
        return store.ledger.ask(
          params.sortieId as string,
          params.text as string,
          params.conversation as string,
          params.forwarded as { id: string; name: string } | undefined,
          new Date(),
          typeof params.durationMs === 'number' ? params.durationMs : undefined,
          stepTokens({ inputTokens: params.tokensIn, outputTokens: params.tokensOut }),
        );
      case 'misato.answer':
        return store.ledger.answer(params.conversation as string, params.sequence as number, params.text as string);
      case 'misato.question':
      case 'misato.context':
      case 'misato.older':
      case 'misato.said':
        return readConversation(store.ledger, method, params);
      case 'misato.claim':
        return store.claimResume(params.sortieId as string);
      case 'worker.refuseApproval':
        return store.refuseWorkerApproval(params.id as string, params.reason as string);
      case 'actions.authorizeApproved':
        return store.authorizeApproved(params.sortieId as string, params.actionId as string);
      case 'actions.finished':
        return store.finishedExternal(
          params.sortieId as string,
          params.actionId as string,
          params.tool as string,
          typeof params.error === 'string'
            ? { error: params.error, ...(params.unknown ? { unknown: true as const } : {}) }
            : { text: String(params.text ?? '') },
          typeof params.durationMs === 'number' ? params.durationMs : undefined,
        );
      case 'actions.preview':
        store.watchContext(params.sortieId as string);
        store.ledger.setExternal(external());
        return {
          ...store.ledger.preview(params.sortieId as string, params.tool as string),
          ...(params.args ? store.slicedStart(params.tool as string, params.args as Record<string, unknown>) : {}),
        };
      case 'coding.press':
        return store.pressJob(params as unknown as import('./job-press.ts').JobPress);
      case 'printer.pause':
        return store.pausePrinter(params as unknown as PauseAsk);
      case 'printer.resume':
        return store.resumePrinter(params as unknown as Parameters<typeof store.resumePrinter>[0]);
      case 'terminal.opened':
        return recordTerminalOpen(store.ledger, params as unknown as TerminalOpening);
      case 'terminal.closed':
        recordTerminalClosed(store, params as unknown as TerminalEnd);
        return {};
      case 'terminal.unknown':
        recordTerminalUnknown(store.ledger, params as unknown as { id: string; seenAt: string });
        return {};
      case 'database.used':
      case 'file.saved':
        return recordOwnerUse(store.ledger, method, params);
      case 'git.start':
      case 'git.end':
      case 'gitSettings.open':
      case 'gitSettings.answer':
        return gitCall(store, method, params);
      case 'terminal.openList':
        return listOpenTerminals(store.db);
      case 'terminal.openSave':
        saveOpenTerminal(store.db, params as unknown as OpenTerminalRecord);
        return {};
      case 'terminal.openForget':
        forgetOpenTerminal(store.db, params.id as string);
        return {};
      case 'terminal.layout':
        return readTerminalLayout(store.db, params.device as string);
      case 'terminal.saveLayout':
        saveTerminalLayout(store.db, params.device as string, params.windows as SavedWindow[]);
        return {};
      case 'terminal.forgetUnpaired':
        forgetUnpairedLayouts(store.db, params.paired as string[]);
        return {};
      case 'terminal.usedCommands':
        return usedCommands(store.db);
      case 'terminal.useCommand':
        useCommand(store.db, params.line as string);
        return {};
      case 'actions.act':
        store.ledger.setExternal(external());
        return store
          .prepareProposal(
            {
              tool: params.tool as string,
              args: params.args as Record<string, unknown>,
              stage: params.stage as 'production',
              ...(params.casper ? { casper: params.casper as Verdict } : {}),
              ...(Array.isArray(params.extras) ? { extras: params.extras as Verdict[] } : {}),
              ...(typeof params.lane === 'string' && !params.worker ? { lane: params.lane } : {}),
            },
            params.sortieId as string,
          )
          .catch((e: unknown) => {
            throw new RpcFault(REFUSED_BEFORE_GATE, e instanceof Error ? e.message.slice(0, 500) : 'Refused.');
          })
          .then((proposal) =>
            settledOutcome(
              store.runAction(
                params.sortieId as string,
                proposal,
                params.worker as unknown as WorkerLease | undefined,
                params.agency as AgencySnapshot | undefined,
                params.agenda,
                params.worker ? (params.peerApproval as PeerApproval | undefined) : undefined,
              ),
            ),
          );
      case 'inbox.page':
        return store.inboxPage(
          params.after as number | undefined,
          params.limit as number | undefined,
          params.afterId as string | undefined,
        );
    }
  })
    .then((reply) => {
      if (reply && process.connected) {
        if (Buffer.byteLength(JSON.stringify(reply)) > MAX_FRAME_BYTES)
          process.send?.({
            jsonrpc: '2.0',
            id: reply.id,
            error: { code: -32005, message: 'Response exceeds IPC bound; pagination required.' },
          });
        else process.send?.(reply);
      }
    })
    .catch(() => console.error('Nervous IPC failed.'));
});
let stopped = false;
function stop() {
  if (stopped) return;
  stopped = true;
  clearInterval(timer);
  clearInterval(resumeTimer);
  clearInterval(landTimer);
  stopResumes.abort();
  prPoller.stop();
  endMacHelpers();
  const end = () => {
    store.close();
    if (process.connected) process.disconnect();
  };
  // B-608: a session being resumed is ended first, and how it ended is kept and told.
  if (resuming) void resuming.finally(end);
  else end();
}
process.on('disconnect', stop);
process.on('SIGTERM', stop);
// Ctrl-C in a terminal reaches this process too.
process.on(
  'SIGINT',
  onStopSignal(stop, () => killResumes.abort()),
);
watch.done();
process.send?.(READY);
// F-193-T13: under the test runner only, a test's Runtime has a prepared plan run.
const testRun = process.argv.find((arg) => arg.startsWith('--orchestration-run='))?.slice(20);
if (testRun && underTestRunner()) void planRunner.run(testRun);
