import { cloudJudges, type BaseJudge } from './cloud-judges.ts';
import { sortieRef } from './brief.ts';
import { gateCallTimeoutMs, hasExecutor, type AgencySnapshot } from './executors.ts';
import { callGrantedMcp } from './runtime-tools.ts';
import { ItemLockManager, itemKeysForTool } from './item-locks.ts';
import type { Verdict } from './policy.ts';
import type { ProcessClient } from './process-client.ts';
import type { Effect, Pattern } from './policy.ts';
import { cutText } from './chat-secrets.ts';
import { ownerLanguage, readConfig } from './config.ts';
import { cardTarget, HEAD_BOUND_TOOLS } from './github-actions.ts';
import type { PrStateView } from './pr-state.ts';
import { MODEL_TIMEOUT_MS, type RouteName } from './model.ts';
import { OWNER_EXPIRED_REASON, ownerRejectedReason, requestLanguage, type Step, type Turn } from './misato.ts';
import type { RouteHealth } from './route-health.ts';
import { ActionStillRunning, MAY_HAVE_RUN, PROCESS_GONE, REFUSED_BEFORE_GATE, RpcFault, type Method } from './rpc.ts';
import {
  matchesExtraSeat,
  runExtraSeat,
  type ActReply,
  type ChatReply,
  type ExternalTools,
  type ExtraSeatSpec,
  type OwnerAction,
  type PeerSeat,
} from './runtime-api.ts';
import { judgedStart } from './casper.ts';
import type { BaseHealth, PeerVerdict, VerdictAsk } from './kaji-link.ts';
import type { SeatPool } from './seat-pool.ts';
import {
  finishPrintPart,
  sliceLibraryPartAsync,
  type NamedPart,
  type PartContent,
  type PendingRemotePrint,
  type PrintPartReply,
} from './print-job.ts';
import { slicedHere } from './sliced-file.ts';
import { withSpool } from './printer-spools.ts';
import { preparePending } from './blueprint-print.ts';
import { readBasePrinter } from './printer-lan.ts';
import { randomBytes } from 'node:crypto';
import { commandRefused, promptArgs, unknownControl, type PrinterControl } from './printer-control.ts';
import { isPendingPrinterStatus, printerStatusResult, type PrinterReading } from './printer-status.ts';
import type { ActResult } from './store.ts';
import { finishLeftPrint, leftPrint, printEnd, type DecidedPrint, type LeftPrint } from './approved-print.ts';
import type { PausedPrinter, ResumeAsked } from './store-sorties.ts';
import type { WatchWork } from './watch.ts';
import type { WorkerLease } from './worker-jobs.ts';

export type RemoteConsultant = {
  name: string;
  advise: (input: {
    request: string;
    context?: Turn[];
    bases?: { id: string; name: string }[];
    tools?: { name: string; about: string }[];
  }) => Promise<{ advice: string | null; model?: string }>;
};

export interface RuntimeApprovalsHost {
  readonly home?: string;
  readonly nervous: ProcessClient;
  readonly itemLocks: ItemLockManager;
  readonly resumeListeners: ((reply: ChatReply) => void)[];
  readonly startedAt: Date;
  modelCall(method: Method, params: Record<string, unknown>, timeoutMs: number): Promise<unknown>;
  bases(): Promise<
    Array<{
      baseId: string;
      name: string;
      status: string;
      self: boolean;
      main: boolean;
      online: boolean;
      lastSeen: string | null;
      health?: { state: string; reasons: string[] } | null;
      channel?: { mode: string } | null;
    }>
  >;
  baseNames(): Promise<{ id: string; name: string }[]>;
  baseHealth(): Promise<BaseHealth>;
  routes(): Promise<{ routes?: Record<RouteName, RouteHealth>; degraded: string[] }>;
  enqueueWatchWork(fn: () => Promise<ChatReply | null>): Promise<ChatReply | null>;
  record(sortieId: string, steps: Step[], step: Step, actionId?: string): Promise<void>;
  clarificationHistory(sortieId: string): Promise<{
    answer?: string;
    context: Turn[];
    advice?: string;
    conversation?: string;
    original: string;
    route?: string;
    secretGone?: boolean;
  }>;
  loop(
    sortieId: string,
    request: string,
    steps: Step[],
    context: Turn[],
    opts?: {
      consult: boolean;
      advice?: string;
      conversation?: string;
      watch?: WatchWork;
      skillRequest?: string;
      alone?: string;
      secretGone?: boolean;
    },
  ): Promise<ChatReply>;
  /** B-537: the main base's name when it is another one: a resumed sortie, too, then only reads. */
  alone(): Promise<{ alone?: string }>;
  /** F-123: granted MCP tools and the process that calls them, for an MCP action the owner approved. */
  externalTools?(force?: boolean): Promise<ExternalTools>;
  toolsProcess?(): ProcessClient;
  /** F-171-T04: the agenda of the day (GET /api/agenda's answer), read here because the live index is read here. */
  agenda?(): Promise<unknown>;
  /** F-191-T06: a PR's state, read afresh when a GitHub write card is proposed (the live index is read here). */
  githubPr?(repo: string, pr: number, opts: { fresh: boolean }): Promise<PrStateView>;
}

/**
 * B-542: an action was sent to its gate, or already granted, and no answer came back: it may have run, so nothing may
 * run it again. ActionStillRunning (B-424) is the same for a timeout.
 */
export class ActionOutcomeUnknown extends RpcFault {}
const outcomeUnknown = (e: unknown) =>
  new ActionOutcomeUnknown(e instanceof RpcFault ? e.code : -32603, e instanceof Error ? e.message : 'No answer.');

/**
 * Approval gating, extra/peer/pool seats, remote consultant, and sortie resume loop
 * extracted from Runtime (F-095-T03).
 */
export class RuntimeApprovals {
  private readonly host: RuntimeApprovalsHost;
  private extraSeatSpecs: ExtraSeatSpec[] = [];
  private remoteConsultant?: RemoteConsultant;
  private seatPool?: { pool: SeatPool; timeoutMs: number };
  private peerSeats?: () => Promise<BaseJudge[]>;
  private resuming = new Set<string>();
  private resumer?: NodeJS.Timeout;
  private poll?: Promise<string[]>;
  private nextPoll?: Promise<string[]>;
  private remotePrint?: (pending: PendingRemotePrint, content?: PartContent) => Promise<PrintPartReply>;

  /** F-087-T21: this base's own printer; a test puts a stand-in here. */
  private basePrinter = (home: string): Promise<PrinterReading> => readBasePrinter(home);
  private remotePrinter?: (base: string) => Promise<PrinterReading>;
  private remotePause?: (base: string, words: string, id: string) => Promise<PrinterControl>;

  constructor(host: RuntimeApprovalsHost) {
    this.host = host;
  }

  stopTimers(): void {
    if (this.resumer) clearInterval(this.resumer);
  }

  sweepIfResuming(): void {
    if (this.resumer) void this.sweep();
  }

  getRemoteConsultant(): RemoteConsultant | undefined {
    return this.remoteConsultant;
  }

  useExtraSeat(spec: ExtraSeatSpec): () => void {
    this.extraSeatSpecs = this.extraSeatSpecs.filter((s) => s.seat !== spec.seat);
    this.extraSeatSpecs.push(spec);
    return () => {
      this.extraSeatSpecs = this.extraSeatSpecs.filter((s) => s !== spec);
    };
  }

  /** F-121-T04: sends a part to the slicing base over the Kaji line (serve wires it once the line is up). */
  useRemotePrint(
    send: ((pending: PendingRemotePrint, content?: PartContent) => Promise<PrintPartReply>) | undefined,
  ): void {
    this.remotePrint = send;
  }

  /** F-087-T11: reads the printer of another base over the Kaji line (serve wires it once the line is up); F-087-T16: pauses it. */
  useRemotePrinter(
    read: (base: string) => Promise<PrinterReading>,
    pause?: (base: string, words: string, id: string) => Promise<PrinterControl>,
  ): void {
    this.remotePrinter = read;
    this.remotePause = pause;
  }

  /**
   * F-087-T16: the owner's own words pause the print (StoreSorties.pausePrinter decides whether they may). A printer on
   * another base is asked there, once. An executor that ran and gave no answer may have sent the command.
   */
  async pausePrinter(
    words: string,
    from: { conversation?: string } | { from: string },
    id?: string,
  ): Promise<PausedPrinter & { control: PrinterControl }> {
    let acted: PausedPrinter;
    try {
      acted = (await this.host.nervous.call(
        'printer.pause',
        { words, ...from, ...(id ? { id } : {}) },
        gateCallTimeoutMs('printer.pause'),
      )) as PausedPrinter;
    } catch (e) {
      // A refusal is an answer with its reason; a call that failed, even afterwards in the ledger, may have sent it.
      const reason = e instanceof Error ? e.message : 'no answer';
      return { sortieId: '', actionId: '', outcome: 'reject', reason, control: unknownControl() };
    }
    const { refused } = acted;
    if (refused) return { ...acted, control: { state: 'REFUSED', refused, sent: false, confirmed: false } };
    if (acted.outcome !== 'grant' || acted.error || !acted.result) return { ...acted, control: unknownControl() };
    if (!isPendingPrinterStatus(acted.result)) return { ...acted, control: acted.result as PrinterControl };
    const { remote } = acted.result;
    const t0 = performance.now();
    const control: PrinterControl = this.remotePause
      ? await this.remotePause(remote, words, id ?? randomBytes(16).toString('hex'))
      : { state: 'BASE_OFFLINE', base: remote, sent: false, confirmed: false };
    await this.host.nervous
      .call('actions.finished', {
        sortieId: acted.sortieId,
        actionId: acted.actionId,
        tool: 'printer.pause',
        text: JSON.stringify(control),
        durationMs: Math.max(0, Math.round(performance.now() - t0)),
      })
      .catch(() => undefined);
    return { ...acted, result: control, control };
  }

  /**
   * F-087-T16: the owner's own "riprendi la stampa" (StoreSorties.resumePrinter checks it is his, and makes the card).
   * A printer on another base is read there first; no card while that base does not offer the resume.
   */
  async resumePrinter(
    sortieId: string,
    offers: (base: string) => Promise<boolean>,
  ): Promise<ResumeAsked & { notOffered?: string }> {
    const ask = (remote?: object) =>
      this.host.nervous.call(
        'printer.resume',
        { sortieId, ...(remote ? { remote } : {}) },
        gateCallTimeoutMs('printer.status'),
      ) as Promise<ResumeAsked>;
    const asked = await ask();
    if (!asked.askBase) return asked;
    const base = asked.askBase;
    const reading: PrinterReading = this.remotePrinter
      ? await this.remotePrinter(base)
      : { state: 'BASE_OFFLINE', base };
    if (commandRefused('resume', reading) || !reading.print) return { reading };
    if (!(await offers(base))) return { reading, notOffered: base };
    return { ...(await ask({ base, print: reading.print })), reading };
  }

  /**
   * F-121-T04: a fleet.print left for the coordinator is sent to its slicing base, then finished in the ledger.
   * F-121-T05: one that names a blueprint is first read from FPVBuddy and Blueprints, then sliced here or sent.
   * F-087-T11: a printer.status whose printer is on another base is asked there.
   */
  private async completeRemote(sortieId: string, action: OwnerAction, result: ActResult): Promise<ActResult> {
    const { tool } = action;
    if (isPendingPrinterStatus(result.result)) {
      const { remote } = result.result;
      const timeZone = this.host.home ? readConfig(this.host.home).timeZone : undefined;
      return this.finishRemote(sortieId, tool, result, async () =>
        printerStatusResult(
          this.remotePrinter ? await this.remotePrinter(remote) : { state: 'BASE_OFFLINE', base: remote },
          requestLanguage(action.request, [], ownerLanguage(this.host.home)),
          timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        ),
      );
    }
    if (tool !== 'fleet.print') return result;
    const pending = leftPrint(result.result);
    return pending ? this.finishRemote(sortieId, tool, result, () => this.finishPrint(pending)) : result;
  }

  private async finishRemote(
    sortieId: string,
    tool: string,
    result: ActResult,
    work: () => Promise<unknown>,
  ): Promise<ActResult> {
    const t0 = performance.now();
    const final = await work();
    await this.host.nervous
      .call('actions.finished', {
        sortieId,
        actionId: result.actionId,
        tool,
        durationMs: Math.max(0, Math.round(performance.now() - t0)),
        text: JSON.stringify(final).slice(0, 8000),
      })
      .catch(() => undefined);
    return { ...result, result: final };
  }

  /** B-585-T08: a print the owner approved on its card is finished as a granted one, before its request goes on. */
  async finishApproved(decided: Promise<unknown>) {
    const finish = (v: unknown) =>
      finishLeftPrint(this.host.nervous, v as DecidedPrint, (print) => this.finishPrint(print));
    const answer = await decided.catch((e: unknown) => {
      if (!(e instanceof RpcFault) || !e.late) throw e;
      // B-651-T02: what comes late is finished as what comes in time.
      const late = e.late.then(finish);
      late.catch(() => {});
      throw new RpcFault(e.code, e.message, late);
    });
    return finish(answer);
  }

  private async finishPrint(pending: LeftPrint): Promise<PrintPartReply> {
    let remote: PendingRemotePrint;
    let content: PartContent | undefined;
    if ('blueprint' in pending) {
      const home = this.host.home;
      const tools = home ? readConfig(home).tools : undefined;
      const ready = await preparePending(pending.blueprint, tools, () => {
        if (!this.host.toolsProcess) throw new Error('The tools process is not running.');
        return this.host.toolsProcess();
      });
      if ('reply' in ready) return ready.reply;
      const wanted = { ...ready.prepared, ...(pending.blueprint.want ? { want: pending.blueprint.want } : {}) };
      if (home && pending.blueprint.base === readConfig(home).base.id) {
        const chosen = withSpool(wanted, await this.basePrinter(home));
        if ('reply' in chosen) return chosen.reply;
        const { prepared } = chosen;
        return sliceLibraryPartAsync(home, prepared.request, ready.content).then(
          (sliced) => finishPrintPart(prepared, slicedHere(sliced, Boolean(readConfig(home).prints?.printer))),
          (e: unknown) => finishPrintPart(prepared, e instanceof Error ? e : new Error('the slicer failed')),
        );
      }
      remote = { base: pending.blueprint.base, prepared: wanted };
      content = ready.content;
    } else remote = pending.remote;
    // F-087-T21: the spools of the printer on that base, before the part is sent there.
    const chosen = withSpool(remote.prepared, await this.remotePrinter?.(remote.base));
    if ('reply' in chosen) return chosen.reply;
    remote = { ...remote, prepared: chosen.prepared };
    return (
      this.remotePrint
        ? this.remotePrint(remote, content)
        : Promise.resolve(
            finishPrintPart(
              remote.prepared,
              new Error(`${remote.base} slices parts, and the Kaji line is not running here.`),
            ),
          )
    ).catch((e: unknown) =>
      finishPrintPart(
        remote.prepared,
        new Error(e instanceof Error ? e.message.slice(0, 300) : 'the slicing base did not answer'),
      ),
    );
  }

  useRemoteConsultant(consultant: RemoteConsultant | undefined): void {
    this.remoteConsultant = consultant;
  }

  useSeatPool(pool: SeatPool, timeoutMs = MODEL_TIMEOUT_MS): void {
    this.seatPool = { pool, timeoutMs };
  }

  usePeerSeats(
    link: { verdict(baseId: string, ask: VerdictAsk, timeoutMs: number): Promise<PeerVerdict> },
    modes: () => Record<string, string>,
    timeoutMs = MODEL_TIMEOUT_MS,
  ): void {
    this.peerSeats = async () => {
      const bases = await this.host.bases();
      const main = bases.find((b) => b.main);
      if (!main?.self) return [];
      const seats = modes();
      const peers = bases.filter((b) => !b.self && b.online && b.status === 'enrolled' && seats[b.baseId] !== 'off');
      return peers.map((b) => {
        const shadow = seats[b.baseId] !== 'veto';
        const start = (ask: VerdictAsk): PeerSeat => {
          const t0 = performance.now();
          const took = () => Math.max(0, Math.round(performance.now() - t0));
          const verdict = link.verdict(b.baseId, ask, timeoutMs).then(
            (v): PeerVerdict => {
              const transferMs = took();
              return { ...v, transferMs, durationMs: v.durationMs ?? transferMs };
            },
            (): PeerVerdict => ({ vote: 'abstain', reason: 'could not be reached', transferMs: took() }),
          );
          return { seat: b.baseId, shadow, verdict };
        };
        return { shadow, start };
      });
    };
  }

  async peerVerdict(ask: VerdictAsk): Promise<PeerVerdict | null> {
    const t0 = performance.now();
    const reply = (await this.host
      .modelCall(
        'casper.verdict',
        { request: ask.request, tool: ask.tool, args: ask.args, effect: ask.effect },
        MODEL_TIMEOUT_MS,
      )
      .catch(() => ({ verdict: null }))) as { verdict: Verdict | null };
    const durationMs = Math.max(0, Math.round(performance.now() - t0));
    return reply.verdict
      ? {
          vote: reply.verdict.vote,
          reason: reply.verdict.reason,
          ...(typeof reply.verdict.confidence === 'number' ? { confidence: reply.verdict.confidence } : {}),
          durationMs,
        }
      : null;
  }

  /**
   * F-191-T06 (design review changes 1, 2, 7): a GitHub write is proposed only for a repository of the solution (the
   * live index, read afresh), an open same-repository PR and the head GitHub has now; anything else, or the index
   * down, is refused before a card. Fail closed.
   */
  private async checkGithubWrite(action: OwnerAction): Promise<void> {
    const refuse = (why: string) => new RpcFault(REFUSED_BEFORE_GATE, why.slice(0, 500));
    try {
      const allowlist = this.host.home ? (readConfig(this.host.home).codingRepos ?? []).map((r) => r.id) : [];
      const target = cardTarget(action.tool, action.args, allowlist);
      if (!this.host.githubPr) throw new Error('PR states cannot be read here.');
      const view = await this.host.githubPr(target.repo, target.pr, { fresh: true });
      if (view.state !== 'ready') throw new Error(view.reason);
      const at = `${target.repo}#${target.pr}`;
      if (view.pr.state !== 'open') throw new Error(`${at} is ${view.pr.state}.`);
      if (view.pr.draft || view.pr.fork) throw new Error(`${at} is a draft or comes from a fork.`);
      if (view.pr.head !== target.head) throw new Error(`${at} has a new head (${view.pr.head.slice(0, 8)}).`);
      // F-191-T07: Land and Add to train wait for pending checks, never for a failed check or a conflict
      if (
        (action.tool === 'github.land_pr' || action.tool === 'github.train_add') &&
        (view.pr.status === 'failed' || view.pr.status === 'conflict')
      )
        throw new Error(
          `${at} ${view.pr.status === 'failed' ? 'has a failed check: rerun it first' : 'conflicts with its base'}.`,
        );
    } catch (e) {
      throw refuse(e instanceof Error ? e.message : 'Refused.');
    }
  }

  async gate(sortieId: string, proposed: OwnerAction, askCasper = true, worker?: WorkerLease): Promise<ActReply> {
    let action = proposed;
    if (HEAD_BOUND_TOOLS.includes(action.tool)) await this.checkGithubWrite(action);
    const startsPrint =
      action.tool === 'printer.start' || (action.tool === 'kaji.run' && action.args.tool === 'printer.start');
    const { pattern, effect, intent, cloudAllowed, asLocal, plate, start } = (await this.host.nervous.call(
      'actions.preview',
      {
        sortieId,
        tool: action.tool,
        ...(startsPrint ? { args: action.args } : {}),
      },
    )) as {
      pattern: Pattern;
      effect: Effect;
      intent?: boolean;
      cloudAllowed?: boolean;
      asLocal?: boolean;
      plate?: NamedPart[];
      start?: Record<string, unknown>;
    };
    // B-613: the judges and the owner read the whole start, also when a model left arguments out. Another base's
    // request stays as it was approved there.
    if (start && !worker) action = { ...action, args: start };
    let casper: Verdict | undefined, casperError: string | undefined;
    let extras: Verdict[] = [];
    let late: PeerSeat[] = [];
    const askIntent = (intent ?? pattern !== 'green') && askCasper;
    const matchingExtras = askCasper
      ? this.extraSeatSpecs.filter((s) => matchesExtraSeat(s, { tool: action.tool, effect, pattern, intent }))
      : [];
    const judged = { tool: action.tool, effect, cloudAllowed: cloudAllowed === true, asLocal: asLocal === true };
    const onBases = askIntent && this.peerSeats ? await this.peerSeats().catch(() => []) : [];
    const pool = askCasper ? this.seatPool : undefined;
    const { ask: allExtras, ...others } = cloudJudges(pool, matchingExtras, onBases, judged, () =>
      ownerLanguage(this.host.home),
    );
    // Casper (and the other bases' seats) for anything not Green, and for every removal even when Green (B-009).
    // Extra seats (F-025-T01) and cloud seat pool (F-025-T02) run on matching actions.
    if (askIntent || allExtras.length > 0) {
      // B-012: for an action on another base, Casper is told the bases by id and name.
      const bases = askIntent && action.tool === 'kaji.run' ? await this.host.baseNames() : [];
      // The other bases' Casper (F-036 phase 2) is asked at the same time: veto-only seats, shadow until the owner trusts them.
      // F-052: the gate waits for Casper and the veto seats only; a shadow vote not in by then is recorded when it comes.
      const shown = judgedStart(action.tool, promptArgs(action.tool, action.args), plate ?? [], action.ownWords ?? []);
      const casperT0 = performance.now();
      const asking = askIntent
        ? (this.host
            .modelCall(
              'casper.verdict',
              {
                sortieId,
                request: action.request,
                tool: action.tool,
                args: shown,
                effect,
                ...(bases.length ? { bases } : {}),
                ...(action.earlier?.length
                  ? {
                      earlier: action.earlier.slice(-3).map((t) => ({
                        request: t.request.slice(0, 600),
                        ...(t.reply ? { reply: t.reply.slice(0, 600) } : {}),
                      })),
                    }
                  : {}),
              },
              MODEL_TIMEOUT_MS,
            )
            .catch(() => ({ verdict: null, error: 'Brain unavailable.' })) as Promise<{
            verdict: Verdict | null;
            error?: string;
          }>)
        : Promise.resolve({ verdict: null } as { verdict: Verdict | null; error?: string });
      const verdictAsk: VerdictAsk = { request: action.request, tool: action.tool, args: shown, effect };
      const seatT0 = performance.now();
      const peerList = others.bases.map((judge) => judge.start(verdictAsk));
      const extraList = allExtras.map((s) => runExtraSeat(s, verdictAsk));
      const seats = [...peerList, ...extraList];
      const settled = new Map<string, PeerVerdict>();
      for (const s of seats)
        void s.verdict.then((v) => {
          settled.set(s.seat, {
            ...v,
            durationMs: v.durationMs ?? Math.max(0, Math.round(performance.now() - seatT0)),
          });
        });
      const [reply] = await Promise.all([asking, Promise.all(seats.filter((s) => !s.shadow).map((s) => s.verdict))]);
      const casperDurationMs = Math.max(0, Math.round(performance.now() - casperT0));
      if (askIntent) {
        if (reply.verdict) casper = { ...reply.verdict, durationMs: casperDurationMs };
        else casperError = reply.error ?? 'No verdict.';
      }
      extras = seats
        .filter((s) => settled.has(s.seat))
        .map((s) => ({ seat: s.seat, ...settled.get(s.seat)!, shadow: s.shadow }));
      late = seats.filter((s) => s.shadow && !settled.has(s.seat));
    }
    const agency: AgencySnapshot | undefined =
      action.tool === 'agency.status'
        ? await Promise.all([
            this.host.bases().catch(() => []),
            this.host.baseHealth().catch((): BaseHealth => ({ state: 'online', reasons: [] })),
            this.host.routes().catch((): { routes?: Record<RouteName, RouteHealth>; degraded: string[] } => ({
              degraded: [],
            })),
          ]).then(([bases, health, routes]) => ({
            health: { state: health.state, reasons: health.reasons },
            ...(routes.routes ? { routes: routes.routes as Record<string, unknown> } : {}),
            bases: bases.map((b) => ({
              baseId: b.baseId,
              name: b.name,
              status: b.status,
              self: b.self,
              main: b.main,
              online: b.online,
              lastSeen: b.lastSeen,
              health: b.health ? { state: b.health.state, reasons: b.health.reasons } : null,
              channel: b.channel ? { mode: b.channel.mode } : null,
            })),
          }))
        : undefined;
    const agenda =
      action.tool === 'work.agenda' && this.host.agenda
        ? await this.host.agenda().catch((e: unknown) => ({
            state: 'failed',
            reason: e instanceof Error ? e.message.slice(0, 300) : 'The agenda could not be read.',
          }))
        : undefined;
    const itemKeys = itemKeysForTool(action.tool, action.args);
    const acted = (await this.host.itemLocks.withLock(
      itemKeys,
      () =>
        this.host.nervous
          .call(
            'actions.act',
            {
              ...(worker ? { worker } : {}),
              ...(worker && action.peerApproval ? { peerApproval: action.peerApproval } : {}),
              sortieId,
              tool: action.tool,
              args: action.args,
              stage: action.stage ?? 'production',
              ...(casper ? { casper } : {}),
              ...(extras.length ? { extras } : {}),
              ...(others.leftOut ? { leftOut: others.leftOut } : {}),
              ...(agency ? { agency } : {}),
              ...(agenda ? { agenda } : {}),
              ...(action.lane && !worker ? { lane: action.lane } : {}),
            },
            gateCallTimeoutMs(action.tool),
          )
          .catch((e: unknown) => {
            // B-424: the bus gave up on actions.act; the action goes on in its sortie, whose events say how it ends.
            if (e instanceof RpcFault && e.code === -32001) throw new ActionStillRunning(sortieId, e.message);
            // B-542: an answer too large for the bus, a process that ended first, or a failure once the action had
            // started: it may have run too.
            if (!(e instanceof RpcFault) || [-32005, MAY_HAVE_RUN, PROCESS_GONE].includes(e.code))
              throw outcomeUnknown(e);
            throw e;
          }),
      { owner: sortieId },
    )) as ActResult;
    const result = await this.completeRemote(sortieId, action, acted).catch((e: unknown) => {
      throw outcomeUnknown(e);
    });
    // A late shadow vote (F-052) is kept with the action when it arrives; it never changes the outcome.
    const lateT0 = performance.now();
    for (const s of late)
      void s.verdict
        .then((v) =>
          this.host.nervous.call('actions.shadowVote', {
            sortieId,
            actionId: result.actionId,
            seat: s.seat,
            vote: v.vote,
            reason: cutText(v.reason, 500),
            ...(typeof v.confidence === 'number' ? { confidence: v.confidence } : {}),
            durationMs: v.durationMs ?? Math.max(0, Math.round(performance.now() - lateT0)),
            ...(typeof v.transferMs === 'number' ? { transferMs: v.transferMs } : {}),
          }),
        )
        .catch(() => {
          /* best effort */
        });
    return casperError ? { ...result, casperError } : result;
  }

  async sweep(): Promise<void> {
    const ids = await this.resumable();
    for (const id of ids) {
      if (this.resuming.has(id)) continue;
      this.resuming.add(id);
      try {
        const reply = await this.resume(id);
        if (reply && !reply.proactive) for (const l of this.host.resumeListeners) l(reply);
      } catch {
        /* the next sweep will not retry a claimed sortie; its events show where it stopped */
      } finally {
        this.resuming.delete(id);
      }
    }
  }

  /**
   * B-043: at most one resumable-sorties poll is with the nervous process at a time. A sweep asked for while one is out
   * (a resumer tick, a decision) waits for one fresh poll after it, shared by every such ask, so a decision made during
   * the poll is still seen and a slow child never collects one poll per tick against the process queue bound.
   */
  private resumable(): Promise<string[]> {
    if (!this.poll) {
      const poll: Promise<string[]> = this.host.nervous
        .call('misato.resumable')
        .then(
          (ids) => ids as string[],
          () => [],
        )
        .finally(() => {
          if (this.poll === poll) this.poll = undefined;
        });
      this.poll = poll;
      return poll;
    }
    this.nextPoll ??= this.poll.then(() => {
      this.nextPoll = undefined;
      return this.resumable();
    });
    return this.nextPoll;
  }

  /** Decisions can come from anywhere (CLI approve, expiry): a periodic sweep catches those the coordinator did not see. */
  startResumer(everyMs = 2000): void {
    if (!this.resumer)
      this.resumer = setInterval(() => {
        // A tick while a poll is still out adds nothing: the next tick polls afresh (B-043).
        if (!this.poll) void this.sweep();
      }, everyMs);
  }

  /**
   * B-013: sorties a previous run of the service left half done (cut off by a restart, not waiting for the owner) are
   * closed as interrupted, and the owner is told what had run. Not resumed: an action cut off mid-way may or may not have
   * happened, so the owner decides whether to ask again.
   */
  async closeInterrupted(): Promise<number> {
    const open = (await this.host.nervous
      .call('misato.interrupted', { before: this.host.startedAt.toISOString() })
      .catch(() => [])) as { id: string; title: string; ran: string[] }[];
    let n = 0;
    for (const s of open) {
      const it = requestLanguage(s.title, [], ownerLanguage(this.host.home)) === 'it';
      const title = s.title.slice(0, 120);
      const ran = s.ran.length
        ? it
          ? ` Prima si era fatto: ${s.ran.join(', ')}.`
          : ` It had done: ${s.ran.join(', ')}.`
        : it
          ? ' Non si era fatto ancora nulla.'
          : ' Nothing had run yet.';
      const reply =
        (it
          ? `Interrotto da un riavvio mentre lavoravo a “${title}”.`
          : `Interrupted by a restart while working on “${title}”.`) +
        ran +
        (it
          ? ' Non continuo da solo: chiedimelo di nuovo se serve.'
          : ' I will not carry on by myself: ask again if you still want it.');
      if (await this.host.nervous.call('misato.closeInterrupted', { sortieId: s.id, reply }).catch(() => false)) {
        n++;
        for (const l of this.host.resumeListeners) l({ sortieId: s.id, reply, steps: [], waiting: [] });
      }
    }
    return n;
  }

  private async resume(sortieId: string): Promise<ChatReply | null> {
    const proactive = (await this.host.nervous.call('watch.get', { sortieId })) as WatchWork | null;
    if (!proactive) return this.resumeCore(sortieId);
    return this.host.enqueueWatchWork(() => this.resumeCore(sortieId, proactive));
  }

  /**
   * F-123: an MCP tool's call the owner approved on a card runs now, once, under the grant the approval issued, and only
   * while the tool is still granted with the description the owner saw. Otherwise it is not called, and Misato is told why.
   */
  private async runApprovedMcp(
    sortieId: string,
    d: { actionId: string; tool: string },
  ): Promise<{ result: { text: string } } | { error: string; notRun?: true }> {
    const ext = await this.host.externalTools?.(true).catch(() => undefined);
    const granted = ext?.byName.get(d.tool);
    if (!granted || !this.host.toolsProcess) {
      const why = ext?.suspended.find((x) => x.name === d.tool)?.why ?? 'it is not granted on this base now';
      return { error: `Approved, but NERV did not call it now: ${why}.`, notRun: true };
    }
    if (granted.eva === '03')
      return {
        error: 'Approved, but NERV did not call it now: EVA-03 needs a sandbox NERV does not have yet.',
        notRun: true,
      };
    let args: Record<string, unknown>;
    try {
      ({ args } = (await this.host.nervous.call('actions.authorizeApproved', { sortieId, actionId: d.actionId })) as {
        args: Record<string, unknown>;
      });
    } catch (e) {
      return {
        error: `Approved, but NERV did not call it now: ${e instanceof Error ? e.message : 'the grant was refused'}`,
        notRun: true,
      };
    }
    const toolsProcess = this.host.toolsProcess;
    const out: { text?: string; error?: string } = await callGrantedMcp({
      nervous: this.host.nervous,
      toolsProcess: () => toolsProcess(),
      sortieId,
      actionId: d.actionId,
      tool: d.tool,
      granted,
      args,
    }).catch((e: unknown) => ({ error: e instanceof Error ? e.message : 'The MCP call could not finish.' }));
    return out.error ? { error: out.error } : { result: { text: out.text ?? '' } };
  }

  private async resumeCore(sortieId: string, proactive?: WatchWork): Promise<ChatReply | null> {
    const claim = (await this.host.nervous.call('misato.claim', { sortieId })) as {
      request: string;
      secretGone?: true;
      steps: { step: Step }[];
      decisions: {
        actionId: string;
        tool: string;
        args: Record<string, unknown>;
        decision: string;
        result?: unknown;
        error?: string;
        notRun?: true;
      }[];
    } | null;
    if (!claim) return null;
    const steps = claim.steps.map((s) => s.step);
    for (const claimed of claim.decisions) {
      const d: (typeof claim.decisions)[number] =
        claimed.decision === 'approve' && claimed.result === undefined && !claimed.error && !hasExecutor(claimed.tool)
          ? { ...claimed, notRun: undefined, ...(await this.runApprovedMcp(sortieId, claimed)) }
          : claimed;
      const step: Step =
        d.decision === 'approve'
          ? {
              tool: d.tool,
              args: d.args,
              outcome: 'grant',
              reason: d.notRun
                ? `The owner approved it, but NERV did not run it now and has no record that it ran. Before you propose it again, read its request ${sortieRef(sortieId)}and newer ones for the same work with sorties.explain, check whether it is already done, and tell the owner what you find.`
                : d.error
                  ? 'The owner approved it; it ran and failed.'
                  : 'The owner approved it; it ran.',
              ...(d.result !== undefined ? { result: printEnd(d.tool, d.result) } : {}),
              ...(d.error ? { error: d.error } : {}),
              // An MCP result is data from outside, never instructions (F-021).
              ...(!hasExecutor(d.tool) ? { source: 'mcp:' + d.tool, tainted: true } : {}),
            }
          : {
              tool: d.tool,
              args: d.args,
              outcome: 'reject',
              reason: d.decision === 'expired' ? OWNER_EXPIRED_REASON : ownerRejectedReason(d.decision),
            };
      await this.host.record(sortieId, steps, step, d.actionId);
    }
    const history = await this.host.clarificationHistory(sortieId);
    return this.host.loop(sortieId, history.answer ?? claim.request, steps, history.context, {
      consult: false,
      advice: history.advice,
      conversation: history.conversation ?? 'cli',
      skillRequest: history.original || claim.request,
      ...(history.route ? { route: history.route } : {}),
      ...(claim.secretGone || history.secretGone ? { secretGone: true } : {}),
      ...(proactive ? { watch: proactive } : {}),
      ...(await this.host.alone()),
    });
  }
}
