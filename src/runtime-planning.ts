import { GATE_UNKNOWN, spearedReply, stoppedReply, type ChatStop, type LoopOptions } from './chat-options.ts';
import type { ResumeAsked } from './store-sorties.ts';
import { ownerLanguage, readConfig, readScrolls } from './config.ts';
import { toolDocs } from './executors.ts';
import { TOOL_INDEX_READ, freeReadTurns } from './tool-index.ts';
import { builtinPackRegistry } from './packs.ts';
import { argsHash } from './ledger.ts';
import { repeats, slicedReply } from './approved-print.ts';
import {
  aloneLine,
  aloneRefusal,
  MAX_REPLY_CHARS,
  MAX_STEPS,
  adviserTools,
  filterConsultantInput,
  formatFleetChatReply,
  matchExistingReminders,
  ownerDeclined,
  declinedReply,
  readResultReply,
  requestLanguage,
  secretGoneText,
  unknownReply,
  waitingReply,
  validateFleetChatReply,
  validateReminderTitle,
  type Plan,
  type Recalled,
  type RemoteOffer,
  type Step,
  type Turn,
} from './misato.ts';
import { MODEL_TIMEOUT_MS, type CloudRoute } from './model.ts';
import { misatoCloudFallback, type LocalFailure } from './model-fallback.ts';
import { cloudBudgetRefusal, monthStart, type CloudSpend } from './cloud-budget.ts';
import { cloudAllows, cloudStepInput } from './cloud-privacy.ts';
import { parsePrices, type Price, type UsageObservation } from './model-usage.ts';
import { stepTokens, type StepTokens } from './run-trace.ts';
import { otherAdvice } from './other-adviser.ts';
import { pictureRead } from './picture-turn.ts';
import { failedReply, heardFrom, routeProblem, stillLocal, withoutAdviser } from './chosen-route.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EvaSandboxUnavailableError } from './eva-runner.ts';
import { runScriptPlanInEva03 } from './script-plan.ts';
import { callGrantedMcp } from './runtime-tools.ts';
import type { OperatorResolution } from './operator-directory.ts';
import { canRunRemotePilot, chooseAdvisers, rankPilots, type Chosen, type Pilot, type PilotOffer } from './pilots.ts';
import { TAINTED_ISOLATION, defaultPolicy, isolationRefusalReply } from './policy.ts';
import {
  commandRefused,
  printerCommand,
  printerControlText,
  printerControlWords,
  printerName,
} from './printer-control.ts';
import {
  askedStart,
  judgeRefused,
  readyPlate,
  startChoice,
  startQuestion,
  startReply,
  startNews,
  startedReply,
  type StartNews,
} from './print-question.ts';
import { isPrinterStatusAsk, printerStatusText } from './printer-status.ts';
import { asksForSecret, cutText, hasSecretMark, hideParts, hideSecrets, secretParts } from './chat-secrets.ts';
import { withContext } from './comms-view.ts';
import { blueprintPrintReady, printRequestRoute, withNotes } from './print-route.ts';
import type { ProcessClient } from './process-client.ts';
import { changes, ranReply } from './looked-only.ts';
import { askedAgain, questionRefusal } from './question-words.ts';
import { reconcileReminderArgs } from './reminder-time.ts';
import { chooseActiveSkill, type AppliedSkill } from './skills.ts';
import { ActionStillRunning, PROCESS_GONE, REFUSED_BEFORE_GATE, RpcFault, type Method } from './rpc.ts';
import {
  guardActionDuplicates,
  type ActReply,
  type ChatReply,
  type ExternalTools,
  type OwnerAction,
  withRemoteResults,
} from './runtime-api.ts';
import { ActionOutcomeUnknown, type RemoteConsultant } from './runtime-approvals.ts';
import type { ChatNoteKind } from './chat-options.ts';
import type { Reminder } from './store.ts';
import { isAgencyQuestion } from './why.ts';
import type { WorkerLease } from './worker-jobs.ts';

export interface RuntimePlanningHost {
  readonly nervous: ProcessClient;
  readonly home?: string;
  modelCall(
    method: Method,
    params: Record<string, unknown>,
    timeoutMs: number,
    onUsage?: (observation: UsageObservation | null) => void,
  ): Promise<unknown>;
  reminderPage(offset: number, limit: number): Promise<{ items: Reminder[] }>;
  note(sortieId: string, kind: ChatNoteKind, payload: object): Promise<unknown>;
  record(
    sortieId: string,
    steps: Step[],
    step: Step,
    actionId?: string,
    durationMs?: number,
    model?: string,
    tokens?: StepTokens,
  ): Promise<void>;
  baseNames(): Promise<{ id: string; name: string }[]>;
  /** Bases the owner revoked (B-094): named as revoked, never as offline. */
  revokedBases(): Promise<{ id: string; name: string }[]>;
  pilots(): Pilot[];
  externalTools(): Promise<ExternalTools>;
  getRemoteConsultant(): RemoteConsultant | undefined;
  brain: ProcessClient;
  proposePilot(domain: string, by: string): Promise<unknown>;
  remoteOffers(): Promise<RemoteOffer[]>;
  remotePilots(): Promise<{ base: string; name: string; pilots: PilotOffer[] }[]>;
  resolveOperator(query: string, opts: { excludeSelf?: boolean }): Promise<OperatorResolution>;
  spear(id: string, reason: string): Promise<unknown>;
  chatOnce(message: string, conversation?: string, about?: string, stop?: ChatStop): Promise<ChatReply>;
  gate(sortieId: string, action: OwnerAction, askCasper?: boolean, worker?: WorkerLease): Promise<ActReply>;
  toolsProcess(): ProcessClient;
  /** F-087-T16: the owner's card for his own "riprendi la stampa", or why there is none. */
  resumePrinter(sortieId: string): Promise<ResumeAsked & { notOffered?: string }>;
}

/** F-021: the reason recorded when the gate refuses an action's shape outright; the schema-rejected site below matches it. */
const GATE_MALFORMED = 'The gate refused this action as malformed (unknown shape or too large).';
const READ_LOST = 'No answer came back from this read. You may ask it once more, or tell the owner it did not answer.';
const GATE_NOT_STARTED =
  'The gate did not answer: this action was not started and nothing ran. You may propose it again.';
/** Why a gate call failed, for the planner: refused, sent with its outcome unknown, never started, or malformed. */
function gateFailure(e: unknown, isRead: boolean): string {
  // F-089-T06: a browser click the nervous process could not bind says why (wrong page, no allowlist).
  if (e instanceof RpcFault && e.code === REFUSED_BEFORE_GATE) return e.message;
  if (e instanceof ActionStillRunning || e instanceof ActionOutcomeUnknown) return isRead ? READ_LOST : GATE_UNKNOWN;
  // Before the action was sent: timed out, queue full, not ready, or the process is gone. Any other error is the gate
  // refusing the action's shape, which may ask the cloud (F-155-T03).
  if (e instanceof RpcFault && [-32001, -32004, -32006, PROCESS_GONE].includes(e.code)) return GATE_NOT_STARTED;
  return GATE_MALFORMED;
}
/** The recorded error of an answer that was not one JSON action, question or reply: its repeat is invalid-after-repair. */
const PLAN_UNPARSEABLE = 'Reply was not one JSON action, question or reply.';

/**
 * Misato's planning, consultation, validation, and action-gating loop
 * extracted from Runtime (F-095-T03).
 */
export class RuntimePlanning {
  private readonly host: RuntimePlanningHost;

  constructor(host: RuntimePlanningHost) {
    this.host = host;
  }

  async loop(
    sortieId: string,
    message: string,
    steps: Step[],
    context: Turn[] = [],
    followup?: LoopOptions,
  ): Promise<ChatReply> {
    const waiting: ChatReply['waiting'] = [];
    // F-011-T18: its sortie is speared already: nothing more is asked, done or recorded.
    const proactive = followup?.watch;
    // A watch asks its own guard at each turn, and says how it ended there.
    const stopped = async () =>
      stoppedReply(followup?.stop, sortieId, steps, waiting) ??
      (proactive ? undefined : await spearedReply(this.host.nervous, sortieId, steps, waiting));
    const alone = followup?.alone;
    // F-011-T20: the route the owner chose stays with the request; no other one is taken in its place.
    let chosen = followup?.route ?? followup?.stop?.route;
    const readHere = async (read: Step): Promise<Step> => {
      const { step, route } = await pictureRead(this.host, sortieId, read, chosen);
      chosen = route;
      return step;
    };
    const byNerv = () => followup?.stop?.byNerv?.();
    let keptLocal = false;
    // B-143: relative times ("in 2 minutes") count from when the owner asked: the sortie opens with the request
    // (an answer to Misato's question arrives now), never from the model step that writes the call minutes later.
    const requestedAt = followup?.answering
      ? new Date().toISOString()
      : await this.host.nervous
          .call('sorties.get', { id: sortieId })
          .then((s) => (s as { created?: unknown } | null)?.created)
          .then((c) => (typeof c === 'string' && Number.isFinite(Date.parse(c)) ? c : new Date().toISOString()))
          .catch(() => new Date().toISOString());
    const fromPage = withContext(message, followup?.about ?? '');
    // B-497-T08: the owner's own words for the judges: earlier ones only while he answers a question about them.
    const ownWords = [message, ...(followup?.answering ? (followup.said ?? []).toReversed() : [])];
    const queryText = [message, ...context.slice(-3).map((t) => t.request)].join(' ').slice(0, 8000);
    // LCL fill: Lilith's facts and matching pending reminders for this request and its recent conversation.
    const memory = (await this.host.nervous.call('memory.recall', { text: queryText }).catch(() => [])) as Recalled[];
    const pendingReminders = (await this.host.reminderPage(0, 50).catch(() => ({ items: [] as Reminder[] }))).items;
    const matchedReminders = matchExistingReminders(queryText, pendingReminders, 5).map((r) => ({
      id: r.id,
      title: r.title,
      due: r.due,
      ...(r.kind !== 'at' ? { kind: r.kind } : {}),
      ...(r.end ? { end: r.end } : {}),
    }));
    for (const t of context)
      await this.host.nervous.call('context.intake', {
        sortieId,
        source: ('conversation:' + (t.source ?? 'legacy')).slice(0, 100),
        trust: t.tainted ? 'tainted' : 'trusted',
      });
    for (const m of memory.slice(0, 10))
      await this.host.nervous.call('context.intake', {
        sortieId,
        source: ('memory:' + m.id).slice(0, 100),
        trust: m.tainted ? 'tainted' : 'trusted',
      });
    // F-146-T03: the active skill this request follows, set before the first planning step.
    let skill: AppliedSkill | undefined;
    // F-129-T01: a timed round (a step or the reply) records the model that answered this turn.
    let stepModel: string | undefined;
    // F-211-T03: the tokens the same round's route reported, logged with it so its trace span carries them.
    let roundTokens: StepTokens = {};
    const record = (sortieId: string, steps: Step[], step: Step, actionId?: string, durationMs?: number) =>
      this.host.record(
        sortieId,
        steps,
        step,
        actionId,
        durationMs,
        durationMs !== undefined ? stepModel : undefined,
        durationMs !== undefined ? roundTokens : undefined,
      );
    // B-497-T09: what came of the prints this request started: one can be running now.
    const printNews = async (): Promise<StartNews | undefined> => {
      const maybe = (x: Step) => x.reason === GATE_UNKNOWN;
      if (!steps.some((x) => startNews([x], maybe).running || startNews([x], maybe).why)) return undefined;
      const remote = await this.host.nervous.call('sorties.remoteResults', { sortieId }).catch(() => []);
      return startNews(steps, maybe, Array.isArray(remote) ? (remote as string[]) : []);
    };
    const finish = async (
      status: 'done' | 'failed',
      reply?: string,
      error?: string,
      durationMs?: number,
    ): Promise<ChatReply> => {
      const end = await stopped();
      if (end) return end;
      if (durationMs === undefined) byNerv(); // no model wrote it
      // The service names the skill and version under the planner's reply; the model never writes this line.
      if (skill && status === 'done' && reply && !waiting.length) {
        const line = `Skill: ${skill.title} (${skill.id} ${skill.version})`;
        reply = `${cutText(reply, MAX_REPLY_CHARS - line.length - 2)}\n\n${line}`;
      }
      // B-094: a worker can answer a kaji.run while Misato is still writing; her reply then carries that result.
      if (reply && !waiting.length && steps.some((s) => s.tool === 'kaji.run' && s.outcome === 'grant' && !s.error))
        reply = cutText(
          withRemoteResults(
            reply,
            (await this.host.nervous.call('sorties.remoteResults', { sortieId }).catch(() => [])) as string[],
            lang(),
          ),
          4000,
        );
      // B-495: a failed turn always answers the owner with its reason in words; the reason also goes on sortie.failed.
      // A blank error gets the fixed reason, so the reply never ends in ": ".
      const said = status === 'failed' && !reply && !proactive;
      const why = error?.trim();
      const news = said ? await printNews() : undefined;
      if (news) reply = startedReply(lang(), news);
      else if (said) reply = cutText(failedReply(chosen, why, steps, lang()), MAX_REPLY_CHARS);
      // B-542: a model can say "Done" about an action nobody heard back from: the owner reads NERV's own line first.
      if (reply)
        for (const s of steps.filter((x) => x.reason === GATE_UNKNOWN)) {
          const line = unknownReply(lang(), s.tool!, s.args ?? {});
          if (!reply.includes(line)) reply = cutText(`${line}\n\n${reply}`, MAX_REPLY_CHARS);
        }
      if (reply) reply = cutText(withNotes(message, reply, steps, alone && aloneLine(lang(), alone)), MAX_REPLY_CHARS);
      if (waiting.length && reply) {
        // Not finished: the reply is recorded, the sortie waits for the owner's decisions and then resumes.
        await this.host.nervous.call('sorties.finish', { sortieId, reply });
        await this.host.note(sortieId, 'misato.waiting', { approvalIds: waiting.map((w) => w.approvalId) });
      } else if (proactive) {
        const summary =
          reply ??
          (lang() === 'it'
            ? 'Il controllo automatico non è terminato. Apri NERV per verificare lo stato.'
            : 'The automatic check did not finish. Open NERV to inspect its status.');
        const recorded = await this.host.nervous
          .call('watch.finish', { sortieId, status, reply: summary })
          .catch(() => false);
        if (!recorded)
          return { proactive: true, sortieId, error: 'Watch state changed; inspect its trace.', steps, waiting };
      } else {
        const closed = await this.host.nervous.call('sorties.finish', {
          sortieId,
          status,
          ...(reply ? { reply } : {}),
          ...(status === 'failed' && why ? { reason: cutText(why, 500) } : {}),
          // A reply the service wrote is no model round.
          ...(durationMs !== undefined && !said
            ? { durationMs, ...(stepModel ? { model: stepModel } : {}), ...roundTokens }
            : {}),
        });
        const late = closed === false ? await stopped() : undefined;
        if (late) return late;
      }
      const surfaceStep = [...steps]
        .reverse()
        .find((s) => s.outcome === 'grant' && s.result && typeof s.result === 'object' && 'surface' in s.result);
      const surface = surfaceStep ? (surfaceStep.result as { surface?: unknown }).surface : undefined;
      return {
        ...(proactive ? { proactive: true as const } : {}),
        sortieId,
        ...(reply ? { reply } : {}),
        ...(surface !== undefined ? { surface } : {}),
        ...(error ? { error } : {}),
        steps,
        waiting,
      };
    };
    const lang = () =>
      requestLanguage(
        message,
        context.map((t) => t.request),
        ownerLanguage(this.host.home),
      );
    // B-175: set by the first isolation refusal; the owner's reply then ends with it.
    let isolationNote: string | undefined;
    const withIsolationNote = (reply: string) =>
      isolationNote ? `${cutText(reply, MAX_REPLY_CHARS - isolationNote.length - 2)}\n\n${isolationNote}` : reply;
    const answered = () =>
      steps.filter((s) => s.tainted && s.outcome === 'grant' && !s.error && s.result !== undefined);
    const answeredReply = () => {
      const last = answered().at(-1)!;
      return withIsolationNote(readResultReply(lang(), last.tool!, last.result));
    };
    const ranSteps = () =>
      steps
        .filter((s) => s.outcome === 'grant' && !s.error && s.tool && s.tool !== TOOL_INDEX_READ)
        .map((s) => ({ tool: s.tool!, args: s.args ?? {} }));
    // B-497-T12: only what may have changed something is told as done; looks alone are told as looks.
    const finishRan = () => finish(...ranReply(lang(), ranSteps(), !!proactive));
    // B-598-T02: the model can only copy the mark that stands for a secret NERV no longer has.
    const needsSecret = (args: unknown) => followup?.secretGone === true && hasSecretMark(args);
    // F-087-T11: a message that only asks how the printer is gets the printer's own answer: no model writes it.
    if (!proactive && !steps.length && isPrinterStatusAsk(message)) {
      const r: Partial<ActReply> = await this.host
        .gate(sortieId, { request: message, tool: 'printer.status', args: {} })
        .catch((e: unknown) => ({ error: e instanceof Error ? e.message : 'The printer could not be read.' }));
      const line = (r.result as { line?: string } | undefined)?.line;
      const { outcome = 'invalid', reason, error, result } = r;
      await record(sortieId, steps, { tool: 'printer.status', args: {}, outcome, reason, error, result }, r.actionId);
      if (line) return finish('done', line);
    }
    // B-497-T09: NERV's own question about a plate that is ready: no model writes it, or takes the yes or no.
    const plateReady = () => (proactive || alone ? undefined : readyPlate(steps, (s) => s.reason === GATE_UNKNOWN));
    const askStart = async (why: 'refused' | 'no-answer' | 'offline'): Promise<ChatReply | undefined> => {
      const plate = plateReady();
      if (!plate) return undefined;
      const news = await printNews();
      const text = startQuestion(lang(), plate, why, news);
      byNerv();
      const question = (await this.host.nervous
        .call('misato.ask', { sortieId, text, conversation: followup?.conversation ?? 'cli' })
        .catch(() => undefined)) as { text: string; expires: string } | undefined;
      // Another question already waits in this conversation: the owner still learns that the plate is ready.
      if (!question) return finish('done', startReply(lang(), plate, 'closed', news));
      return { sortieId, reply: question.text, question, steps, waiting };
    };
    const asked = followup?.answering ? plateReady() : undefined;
    const choice = asked && askedStart(followup?.asked, asked) ? startChoice(message) : undefined;
    if (asked && choice === 'no') return finish('done', startReply(lang(), asked, 'no'));
    if (asked && choice === 'yes') {
      const { tool, args, base } = asked;
      if (base) {
        const offers = await this.host.remoteOffers().catch(() => [] as RemoteOffer[]);
        if (!offers.some((o) => o.base === base && o.tools.includes('printer.start')))
          return (await askStart('offline'))!;
      }
      // The same gate as ever: the judges see the question and the yes, and the owner's card decides.
      const r: ActReply | { outcome: 'invalid'; reason: string } = await this.host
        .gate(sortieId, { request: message, tool, args, ownWords, earlier: context.slice(-3) })
        .catch((e: unknown) => ({ outcome: 'invalid' as const, reason: gateFailure(e, false) }));
      const { outcome, reason } = r;
      const said = outcome === 'approval' ? `Waiting for the owner's approval; NOT done yet. ${reason}`.trim() : reason;
      const error = 'error' in r ? r.error : undefined;
      const result = 'result' in r ? r.result : undefined;
      await record(
        sortieId,
        steps,
        {
          tool,
          args,
          outcome,
          ...(said ? { reason: said } : {}),
          ...(result !== undefined ? { result } : {}),
          ...(error ? { error } : {}),
        },
        'actionId' in r ? r.actionId : undefined,
      );
      if ('approvalId' in r && r.approvalId) {
        waiting.push(...(r.approvalIds ?? [r.approvalId]).map((approvalId) => ({ approvalId, tool, reason })));
        return finish('done', waitingReply(lang(), tool, args));
      }
      if (outcome === 'reject') return finish('done', startReply(lang(), asked, 'again'));
      if (reason === GATE_UNKNOWN) return finish('done', unknownReply(lang(), tool, args));
      if (outcome === 'invalid') return finish('done', startReply(lang(), asked, 'closed'));
      return finishRan();
    }
    // F-087-T16: "riprendi la stampa": the state first, then the owner's card (as printer.start), then the printer's
    // own answer: no model proposes the action or writes the reply.
    if (!proactive && printerCommand(message) === 'resume') {
      const words = printerControlWords(lang());
      const config = this.host.home ? readConfig(this.host.home) : undefined;
      const at = { now: new Date(), timeZone: config?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone };
      const name = printerName(config);
      const decided = steps.findLast(
        (s) => s.outcome !== 'approval' && (s.tool === 'printer.resume' || s.args?.tool === 'printer.resume'),
      );
      if (decided) {
        const how = ownerDeclined(decided);
        if (how) return finish('done', declinedReply(lang() === 'it', 'printer.resume', how));
        const said = decided.result as { line?: string; to?: string } | undefined;
        const reply = said?.line ?? (said?.to ? words.approved(said.to) : undefined);
        // Approved, and it failed: the command may have gone out.
        return finish('done', `${name}${reply && !decided.error ? reply : words.unknown.resume}`);
      }
      const asked = await this.host.resumePrinter(sortieId).catch(() => undefined);
      if (!asked) return finish('failed', undefined, 'The printer could not be asked.');
      const { reading, card, notOffered } = asked;
      if (notOffered) return finish('done', `${name}${words.notOffered(notOffered)}`);
      if (!card || !reading?.print) {
        const read = reading ?? { state: 'REFUSED' };
        const why = asked.refused ?? (commandRefused('resume', read) ? undefined : 'unnamed');
        const control = { ...read, ...(why ? { refused: why } : {}), sent: false, confirmed: false };
        return finish('done', `${name}${printerControlText('resume', control, lang(), at)}`);
      }
      const { outcome, reason = '', approvalId, actionId } = card;
      const tool = config?.prints?.printer ? 'printer.resume' : 'kaji.run';
      const print = { print: reading.print.name };
      const args = tool === 'kaji.run' ? { base: config?.prints?.slicer, tool: 'printer.resume', args: print } : print;
      await record(sortieId, steps, { tool, args, outcome, reason }, actionId);
      if (outcome !== 'approval' || !approvalId) return finish('failed', undefined, reason);
      waiting.push({ approvalId, tool, reason });
      return finish('done', `${name}${printerStatusText(reading, lang(), at)} ${words.card(reading.print.name)}`);
    }
    // F-025: a consultant's advice, once per request before the first step (not again on a resume); no vote, no action.
    // F-042: the consultant is not asked for questions about the agency itself; pilots, consultant, and Misato get enrolled base names as data (B-012).
    // F-045: the specialist pilot whose keywords fit the request advises; none fits, the generic pilot (roles.consultant).
    const named = await this.host.baseNames();
    const noRoute = routeProblem(chosen);
    if (noRoute) return finish('failed', undefined, noRoute);
    const consult = (followup?.consult ?? steps.length === 0) && !isAgencyQuestion(message, named);
    const roster = consult ? this.host.pilots() : [];
    const ranked = !consult
      ? []
      : (() => {
          try {
            return rankPilots(message, roster);
          } catch {
            return [];
          }
        })();
    const advisers = !consult ? [] : chooseAdvisers(message, roster, { askBoth: followup?.askBoth });
    // B-024: the consultant is told what Misato can do, so it never advises against a tool she has.
    const scrolls = (() => {
      try {
        return this.host.home ? readScrolls(this.host.home).policy : defaultPolicy;
      } catch {
        return defaultPolicy;
      }
    })();
    const rawOffered = !consult
      ? []
      : [...toolDocs, ...(await this.host.externalTools()).docs].map((t) => ({
          name: t.name,
          about: t.about.slice(0, 200),
        }));
    const localFiltered = filterConsultantInput(
      { request: fromPage, previousAdvice: followup?.advice, context: context.slice(-3), tools: rawOffered },
      scrolls,
      false,
    );
    const offered = adviserTools(fromPage, localFiltered.tools);
    let unmatched: string | undefined;
    const sortieTainted = context.some((t) => t.tainted) || memory.some((m) => m.tainted);
    const askAdviser = async (pilot: Chosen | undefined): Promise<string | undefined> => {
      const fullPilot = pilot ? this.host.pilots().find((p) => p.id === pilot.id) : undefined;
      const t0 = performance.now();
      let tokens: StepTokens = {};
      return this.host
        .modelCall(
          'consultant.advise',
          {
            sortieId,
            ...(chosen ? { route: chosen } : {}),
            request: localFiltered.request,
            ...(localFiltered.previousAdvice ? { previousAdvice: localFiltered.previousAdvice } : {}),
            ...(localFiltered.context.length ? { context: localFiltered.context } : {}),
            ...(pilot
              ? {
                  pilot: {
                    id: pilot.id,
                    name: pilot.name,
                    domain: pilot.domain,
                    model: pilot.model,
                    ...(fullPilot?.route ? { route: fullPilot.route } : {}),
                    ...(fullPilot?.provider ? { provider: fullPilot.provider } : {}),
                    ...(fullPilot?.stage ? { stage: fullPilot.stage } : {}),
                  },
                  ...(fullPilot?.route === 'cloud' || fullPilot?.provider
                    ? { tainted: sortieTainted, privacy: sortieTainted ? 'local-only' : 'any' }
                    : {}),
                }
              : // F-154-T02: a tainted sortie never reaches a cloud consultant; the brain refuses it before any call.
                sortieTainted
                ? { tainted: true }
                : {}),
            ...(named.length ? { bases: named } : {}),
            ...(offered.length ? { tools: offered } : {}),
          },
          MODEL_TIMEOUT_MS,
          (o) => (tokens = stepTokens(o)),
        )
        .then(
          (r) => r as { advice: string | null; model?: string; domain?: string; error?: string; keptLocal?: true },
          (e: unknown) => ({
            advice: null,
            model: undefined,
            domain: undefined,
            keptLocal: undefined,
            error: e instanceof Error ? e.message : 'the call failed',
          }),
        )
        .then(async (r) => {
          // B-621: Misato answers without the advice, but a failure that repeats must be seen somewhere.
          if (r.error)
            console.error(
              `NERV: the adviser ${pilot?.name ?? 'Generic pilot'} gave no advice: ${hideParts(
                hideSecrets(r.error),
                followup?.asked && asksForSecret(followup.asked, message) ? secretParts(message) : [],
              ).slice(0, 200)}`,
            );
          const durationMs = Math.max(0, Math.round(performance.now() - t0));
          if (!pilot && r.domain) {
            unmatched = r.domain;
            await this.host.note(sortieId, 'pilot.unmatched', { domain: r.domain, durationMs });
          }
          if (r.keptLocal) keptLocal = true;
          if (!r.advice) return undefined;
          await this.host.note(sortieId, 'misato.consult', {
            advice: r.advice,
            model: r.model ?? '',
            ...(pilot ? { pilot: { id: pilot.id, name: pilot.name, why: pilot.why } } : {}),
            durationMs,
            ...tokens,
          });
          return r.advice;
        });
    };
    let advice = !consult
      ? followup?.advice
      : followup?.askBoth && advisers.length > 1
        ? (await Promise.all(advisers.map((p) => askAdviser(p)))).filter(Boolean).join('\n\n') || undefined
        : ((await askAdviser(advisers[0])) ?? (ranked[1] ? await askAdviser(ranked[1]) : undefined));
    if (consult && !advice) {
      const read = { request: fromPage, tainted: sortieTainted, context: context.slice(-3), bases: named };
      const other = await otherAdvice(this.host.getRemoteConsultant(), chosen, read, rawOffered, scrolls);
      if (other.keptHere) keptLocal = true;
      if (other.said) {
        advice = other.said.advice;
        await this.host.note(sortieId, 'misato.consult', other.said);
      }
    }
    // F-045: enough requests in one domain without a specialist → a pilot is proposed (a card), in the background.
    if (unmatched && !alone)
      void this.host.proposePilot(unmatched, sortieId).catch(() => {
        /* best effort */
      });
    // F-146-T03: an owner-promoted skill whose trigger the request contains (an answer or a resume is matched on the
    // sortie's original request, and records the skill again); chat only, never a watch. Its tools must be offered now
    // and be reads, else it is refused.
    if (!proactive && this.host.home) {
      const home = this.host.home;
      const ext = await this.host.externalTools();
      const offeredNow = [
        ...builtinPackRegistry.filterToolDocs(toolDocs, readConfig(home).packs),
        ...ext.docs.filter((t) => ext.byName.get(t.name)?.eva !== '03'),
      ];
      const choice = (() => {
        try {
          return chooseActiveSkill(home, followup?.skillRequest || message, offeredNow);
        } catch {
          return undefined; // An unreadable skills store never blocks chat: the request is planned without a skill.
        }
      })();
      if (choice && 'applied' in choice) {
        skill = choice.applied;
        const { id, version, title, tools } = skill;
        await this.host.note(sortieId, 'skill.applied', { id, version, title, tools });
      } else if (choice) await this.host.note(sortieId, 'skill.refused', choice.refused);
    }
    // F-155-T03: Misato's optional cloud fallback, off by default. Only a measurable local failure re-asks one step
    // on the cloud route, once per step chain: two consecutive unparsable plans (invalid-after-repair), a call that
    // gave up before any answer (timeout), the gate refusing the action's shape (schema-rejected), a failed
    // request-type check (pack-check-failed). Never a judgement of quality, never watch work, never Casper. The
    // brain re-checks everything on the cloud ask: the F-156 categories, the monthly limit, and it never returns
    // to the local route on a refusal.
    let pendingCloud = false;
    let fallbackUsed = false;
    const cloudFallback = async (failure: LocalFailure): Promise<boolean> => {
      const home = this.host.home;
      if (!home || proactive || fallbackUsed || chosen) return false;
      let enabled: boolean;
      let cloud: CloudRoute | undefined;
      try {
        const models = readConfig(home).models;
        enabled = models.roles?.misato?.fallback === true && models.roles.misato.route !== 'subscription';
        cloud = models.cloud;
      } catch {
        return false;
      }
      if (!enabled) return false;
      // Local-only input: the planner forces the local route for fleet data, and F-156 refuses a cloud ask that
      // would need a denied category — both mean this input never leaves the machine.
      let localOnly = steps.some((s) => s.tool === 'fleet.chat' || s.tool === 'fleet.print');
      if (!localOnly) {
        const probe = { history: steps.slice(-12), memory: memory.slice(0, 10), context };
        try {
          cloudStepInput(probe, cloud);
        } catch {
          localOnly = true;
        }
      }
      let spend: CloudSpend | undefined;
      try {
        spend = (await this.host.nervous.call('usage.cloudSpend', { since: monthStart(new Date()) })) as CloudSpend;
      } catch {
        spend = undefined;
      }
      let prices: Price[];
      try {
        prices = parsePrices(JSON.parse(readFileSync(join(home, 'model-prices.json'), 'utf8')) as unknown);
      } catch {
        prices = [];
      }
      const decision = misatoCloudFallback({
        enabled,
        failure,
        cloudModel: cloud?.enabled ? cloud.model : undefined,
        categoryAllowed: cloudAllows(cloud, 'question'),
        budgetRoom: !!cloud && !cloudBudgetRefusal(cloud, spend, prices),
        localOnly,
      });
      if (!decision.fallback) return false;
      pendingCloud = true;
      fallbackUsed = true;
      return true;
    };
    // F-113-T02: reading a subject's tool docs costs no action step, up to MAX_FREE_SUBJECT_READS per request.
    for (let turn = 0; turn < MAX_STEPS + freeReadTurns(steps); turn++) {
      const before = await stopped();
      if (before) return before;
      if (proactive && !(await this.host.nervous.call('watch.plan', { sortieId }).catch(() => false))) break;
      const remote = proactive?.readOnly || skill ? [] : await this.host.remoteOffers();
      const ext = proactive?.readOnly
        ? { docs: [], byName: new Map(), suspended: [] }
        : await this.host.externalTools();
      const stepT0 = performance.now();
      roundTokens = {};
      const out = (await this.host
        .modelCall(
          'misato.step',
          {
            sortieId,
            ...(followup?.conversation?.startsWith('kaji:') ? { peer: true } : {}),
            ...(chosen ? { route: chosen } : pendingCloud ? { fallbackRoute: 'cloud' } : {}),
            ...(proactive
              ? { watch: { readOnly: proactive.readOnly, ...(proactive.model ? { model: proactive.model } : {}) } }
              : {}),
            ...(followup?.answering && turn === 0 ? { clarification: true } : {}),
            request: fromPage,
            requestedAt,
            history: steps.slice(-12),
            ...(named.length ? { bases: named } : {}),
            ...(remote.length ? { remote } : {}),
            ...(ext.docs.length ? { external: ext.docs } : {}),
            ...(advice ? { advice } : {}),
            language: lang(),
            ...(skill ? { skill } : {}),
            ...(context.length ? { context } : {}),
            ...(memory.length ? { memory: memory.slice(0, 10) } : {}),
            ...(matchedReminders.length ? { reminders: matchedReminders } : {}),
          },
          MODEL_TIMEOUT_MS,
          (o) => (roundTokens = heardFrom(followup?.stop, o)),
        )
        .catch(() => ({ error: 'Brain unavailable.' }))) as {
        plan?: Plan;
        invalid?: boolean;
        error?: string;
        model?: string;
      };
      const late = await stopped();
      if (late) return late;
      pendingCloud = false;
      const stepDurationMs = Math.max(0, Math.round(performance.now() - stepT0));
      stepModel = typeof out.model === 'string' ? out.model : undefined;
      // B-175: after an isolation refusal only a reply is taken; anything else ends with the result itself.
      if (isolationNote && (out.error || !out.plan || !('reply' in out.plan))) return finish('done', answeredReply());
      if (out.error) {
        // B-497-T09: the slice is done: the owner is asked, instead of losing it with the model's answer.
        const plate = await askStart('no-answer');
        if (plate) return plate;
        // F-155-T03: a call that gave up before any answer is the measurable timeout: re-ask this step once on cloud.
        if ((out.error === 'Brain unavailable.' || /timed out/i.test(out.error)) && (await cloudFallback('timeout')))
          continue;
        return finish('failed', undefined, out.error, stepDurationMs);
      }
      if (!out.plan) {
        await record(sortieId, steps, { outcome: 'invalid', error: PLAN_UNPARSEABLE }, undefined, stepDurationMs);
        // F-155-T03: the retry above was the one repair: an identical failure now is invalid-after-repair.
        const prior = steps.at(-2);
        if (prior?.outcome === 'invalid' && prior.error === PLAN_UNPARSEABLE)
          await cloudFallback('invalid-after-repair');
        continue;
      }
      if ('newRequest' in out.plan) {
        if (!followup?.answering || turn !== 0) {
          await record(
            sortieId,
            steps,
            {
              outcome: 'invalid',
              error: 'Topic changes are allowed only for the first response to a pending question.',
            },
            undefined,
            stepDurationMs,
          );
          continue;
        }
        await this.host.spear(sortieId, 'Owner changed topic; the pending clarification is cancelled.');
        // F-011-T20: the owner wrote it to a Local question, so without a route of its own it stays here too.
        return this.host.chatOnce(message, followup.conversation, undefined, stillLocal(chosen, followup.stop));
      }
      // F-256-T74: what the owner cannot follow goes back to Misato; the names the owner used are known.
      const known = [fromPage, queryText, ...ownWords].join(' ');
      if ('ask' in out.plan) out.plan.ask = askedAgain(out.plan.ask, known, steps);
      const unclear = 'ask' in out.plan ? questionRefusal(out.plan.ask, known) : null;
      if (unclear) {
        await record(sortieId, steps, { outcome: 'invalid', error: unclear }, undefined, stepDurationMs);
        continue;
      }
      if ('ask' in out.plan && proactive) {
        const prefix =
          lang() === 'it'
            ? 'Il controllo automatico richiede altri dettagli. Aggiorna la richiesta: '
            : 'This automatic check needs more detail. Update its request: ';
        return finish(
          'failed',
          prefix + cutText(out.plan.ask, MAX_REPLY_CHARS - prefix.length),
          undefined,
          stepDurationMs,
        );
      }
      if ('ask' in out.plan) {
        const question = (await this.host.nervous.call('misato.ask', {
          sortieId,
          text: out.plan.ask,
          conversation: followup?.conversation ?? 'cli',
          durationMs: stepDurationMs,
          ...roundTokens,
        })) as { text: string; expires: string };
        const reply = alone ? `${aloneLine(lang(), alone)}\n\n${question.text}` : question.text;
        return { sortieId, reply, question, steps, waiting };
      }
      if ('reply' in out.plan) {
        const ungroundedFleet = !proactive ? validateFleetChatReply(out.plan.reply, steps) : undefined;
        if (ungroundedFleet) {
          const alreadyRejected = steps.some(
            (s) =>
              s.outcome === 'invalid' &&
              typeof s.error === 'string' &&
              s.error.startsWith('Your reply ignored the granted fleet.chat result'),
          );
          await record(
            sortieId,
            steps,
            { outcome: 'invalid', error: ungroundedFleet.error },
            undefined,
            stepDurationMs,
          );
          if (alreadyRejected) {
            const fallback = formatFleetChatReply(lang(), ungroundedFleet.result);
            if (fallback) byNerv();
            if (fallback) return finish('done', withIsolationNote(fallback), undefined, stepDurationMs);
          }
          continue;
        }
        const told = keptLocal && !advice ? `\n\n${withoutAdviser(lang())}` : '';
        return finish(
          'done',
          withIsolationNote(cutText(out.plan.reply, MAX_REPLY_CHARS - told.length) + told),
          undefined,
          stepDurationMs,
        );
      }
      if ('script' in out.plan) {
        try {
          const pendingGateReplies = new Map<string, ActReply>();
          const waitingApprovals: Array<{ approvalId: string; tool: string; reason?: string }> = [];
          const loadAllowedReadTools = async () => {
            const packs = this.host.home ? readConfig(this.host.home).packs : undefined;
            const ext = await this.host.externalTools();
            return [...builtinPackRegistry.filterToolDocs(toolDocs, packs), ...ext.docs]
              .filter((t) => ext.byName.get(t.name)?.eva !== '03')
              .filter((t) => !skill || skill.tools.includes(t.name))
              .filter((t) => !alone || t.effect === 'read')
              .map((t) => ({
                name: t.name,
                effect: t.effect,
                fingerprint: `${t.name}:${t.effect}:${t.version ?? '1'}`,
              }));
          };
          const scriptRes = await runScriptPlanInEva03({
            jobId: `${sortieId}-script-${steps.length}`,
            source: out.plan.script,
            tools: loadAllowedReadTools,
            gate: async (t, a) => {
              if (needsSecret(a)) return { outcome: 'reject', reason: secretGoneText(lang()) };
              const g = await this.host
                .gate(sortieId, {
                  request: fromPage,
                  tool: t,
                  args: a,
                  ownWords,
                  ...(context.length ? { earlier: context.slice(-3) } : {}),
                })
                .catch(() => ({ outcome: 'reject' as const, reason: 'Gate error' }));
              if (g.outcome === 'grant') {
                const gid = g.actionId ?? `${sortieId}-${pendingGateReplies.size + 1}`;
                pendingGateReplies.set(gid, g);
                return { outcome: 'grant', grantId: gid };
              }
              if (g.outcome === 'approval') {
                if ('approvalId' in g && g.approvalId) {
                  waitingApprovals.push({ approvalId: g.approvalId, tool: t, reason: g.reason });
                }
                return { outcome: 'approval', reason: g.reason ?? 'Approval required' };
              }
              return { outcome: 'reject', reason: g.reason };
            },
            execute: async (t, a, grantId) => {
              const g = grantId ? pendingGateReplies.get(grantId) : undefined;
              if (grantId) pendingGateReplies.delete(grantId);
              const ext = await this.host.externalTools();
              const granted = ext.byName.get(t);
              if (granted && g && 'external' in g && g.external) {
                const outExt = await callGrantedMcp({
                  nervous: this.host.nervous,
                  toolsProcess: () => this.host.toolsProcess(),
                  sortieId,
                  actionId: g.actionId,
                  tool: t,
                  granted,
                  args: a,
                });
                if (outExt.error) throw new Error(outExt.error);
                return outExt.text ?? '';
              }
              return g && 'result' in g ? g.result : undefined;
            },
          });
          for (const rec of scriptRes.receipts) {
            await record(sortieId, steps, {
              tool: rec.tool,
              args: { digest: rec.argsDigest },
              outcome: rec.outcome === 'grant' ? 'grant' : rec.outcome === 'approval' ? 'approval' : 'invalid',
              ...(rec.reason ? { error: rec.reason } : {}),
            });
          }
          await record(
            sortieId,
            steps,
            await readHere({
              tool: 'script.plan',
              args: { calls: scriptRes.calls },
              outcome: scriptRes.status === 'completed' ? 'grant' : 'invalid',
              ...(scriptRes.status === 'completed'
                ? { result: scriptRes.result, tainted: true }
                : { error: scriptRes.reason ?? 'Script plan terminated' }),
            }),
            undefined,
            stepDurationMs,
          );
          if (waitingApprovals.length) {
            for (const w of waitingApprovals) {
              waiting.push({ approvalId: w.approvalId, tool: w.tool, reason: w.reason ?? 'Approval required' });
            }
            byNerv();
            const msg = waitingReply(lang(), waitingApprovals[0]!.tool, {});
            await this.host.nervous.call('sorties.finish', { sortieId, reply: msg });
            await this.host.note(sortieId, 'misato.waiting', { approvalIds: waiting.map((w) => w.approvalId) });
            return { sortieId, reply: msg, steps, waiting };
          }
        } catch (err) {
          const msg =
            err instanceof EvaSandboxUnavailableError
              ? 'EVA-03 isolation unavailable; use individual read tool calls.'
              : err instanceof Error
                ? err.message
                : String(err);
          await record(sortieId, steps, { tool: 'script.plan', args: {}, outcome: 'invalid', error: msg });
        }
        continue;
      }
      const home = this.host.home;
      const routed = printRequestRoute(
        message,
        out.plan.action.tool,
        () => home !== undefined && blueprintPrintReady(readConfig(home).tools),
        { args: out.plan.action.args, first: !followup?.answering && !steps.some((s) => s.tool === 'fleet.print') },
      );
      if (routed) await this.host.note(sortieId, 'misato.print-route', { proposed: out.plan.action.tool });
      const action = routed ?? out.plan.action;
      const { tool } = action;
      if (needsSecret(action.args)) {
        const text = secretGoneText(lang());
        const step: Step = { tool, args: action.args, outcome: 'invalid', error: text };
        await record(sortieId, steps, step, undefined, stepDurationMs);
        if (proactive) return finish('failed', text);
        byNerv();
        const question = (await this.host.nervous
          .call('misato.ask', { sortieId, text, conversation: followup?.conversation ?? 'cli' })
          .catch(() => undefined)) as { text: string; expires: string } | undefined;
        // Another question already waits in this conversation: this request ends, and says why.
        if (!question) return finish('failed', text);
        const reply = alone ? `${aloneLine(lang(), alone)}\n\n${question.text}` : question.text;
        return { sortieId, reply, question, steps, waiting };
      }
      const shouldReconcile =
        tool === 'reminders.add' || (tool === 'reminders.update' && typeof action.args.due === 'string');
      const cfg = shouldReconcile && this.host.home ? readConfig(this.host.home) : undefined;
      let args = shouldReconcile
        ? reconcileReminderArgs(message, action.args, {
            now: new Date(requestedAt),
            timeZone: cfg?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
            briefAt: cfg?.brief?.at ?? '08:00',
          })
        : action.args;
      // F-146-T03: a tool outside the applied skill's list goes back to Misato, before the gate sees it.
      if (skill && !skill.tools.includes(tool)) {
        await record(
          sortieId,
          steps,
          {
            tool,
            args,
            outcome: 'invalid',
            error: `This request follows the skill "${skill.title}": it may use only ${skill.tools.join(', ') || 'no tools'}.`,
          },
          undefined,
          stepDurationMs,
        );
        continue;
      }
      // A tool Misato was not offered (often a misspelling) has no executor: it goes back to Misato, never to the owner as a card.
      // kaji.run (F-036 slice 3b): only to a base online now, for an action it offers; anything else goes back to Misato.
      if (tool === 'kaji.run') {
        const a = args as { base?: unknown; tool?: unknown; pilot?: unknown };
        const offer = remote.find((r) => r.base === a.base);
        if (!offer || typeof a.tool !== 'string' || !offer.tools.includes(a.tool)) {
          const opHint =
            !offer && typeof a.base === 'string' && a.base.trim()
              ? await this.host.resolveOperator(a.base, { excludeSelf: true }).catch(() => undefined)
              : undefined;
          const wanted = typeof a.base === 'string' ? a.base.trim().toLowerCase() : '';
          const revoked =
            !offer && wanted
              ? (await this.host.revokedBases().catch(() => [])).find(
                  (b) => b.id.toLowerCase() === wanted || b.name.toLowerCase() === wanted,
                )
              : undefined;
          await record(sortieId, steps, {
            tool,
            args,
            outcome: 'invalid',
            error: offer
              ? `${offer.name} does not offer "${String(a.tool)}". It offers: ${offer.tools.join(', ')}.`
              : revoked
                ? `${revoked.id} (${revoked.name}) is revoked: it is no longer one of your bases and runs nothing.`
                : opHint && (opHint.status === 'ambiguous' || opHint.status === 'stale')
                  ? opHint.message
                  : `No base by that id is online and offering actions. Online: ${remote.map((r) => r.base).join(', ') || 'none'}.`,
          });
          continue;
        }
        if (a.pilot !== undefined) {
          const remoteBase =
            typeof a.pilot === 'string'
              ? (await this.host.remotePilots()).find((b) => b.base === offer.base)
              : undefined;
          const offeredPilot = remoteBase?.pilots.find((p) => p.id === a.pilot);
          const grant = offeredPilot
            ? canRunRemotePilot({ id: offeredPilot.id, retired: false, tools: offeredPilot.tools }, offer.tools, a.tool)
            : { allowed: false, reason: `${offer.name} does not offer pilot "${String(a.pilot)}".` };
          if (!grant.allowed) {
            await record(sortieId, steps, { tool, args, outcome: 'invalid', error: grant.reason });
            continue;
          }
        }
      } else if (
        (!toolDocs.some((t) => t.name === tool) && !ext.byName.has(tool)) ||
        !builtinPackRegistry.isToolEnabled(tool, this.host.home ? readConfig(this.host.home).packs : undefined)
      ) {
        const packs = this.host.home ? readConfig(this.host.home).packs : undefined;
        const enabledDocs = builtinPackRegistry.filterToolDocs(toolDocs, packs);
        await record(sortieId, steps, {
          tool,
          args,
          outcome: 'invalid',
          error: `Unknown tool "${tool}". Use exactly one of: ${[...enabledDocs.map((t) => t.name), ...ext.byName.keys()].join(', ')}.`,
        });
        continue;
      }
      // F-021: a tool granted for EVA-03 (quarantine) needs a real sandbox, which does not exist yet (F-049): never run unprotected.
      else if (ext.byName.get(tool)?.eva === '03') {
        await record(sortieId, steps, {
          tool,
          args,
          outcome: 'invalid',
          error: `${tool} is granted for EVA-03 (quarantine), which needs a sandbox NERV does not have yet: it does not run.`,
        });
        continue;
      }
      const isRead = [...toolDocs, ...ext.docs].find((t) => t.name === tool)?.effect === 'read';
      // B-537: without the main base nothing is changed, proposed or sent; the owner is told at once, with no retry.
      if (alone && !isRead) {
        const error = aloneRefusal(lang(), alone, tool);
        await record(sortieId, steps, { tool, args, outcome: 'invalid', error }, undefined, stepDurationMs);
        return finish('done', error);
      }
      // B-049: reject missing, generic, or invented reminder titles back to Misato so she asks the owner instead.
      if (tool === 'reminders.add' && !proactive) {
        const titleError = validateReminderTitle(args.title, { request: message, context, memory, steps });
        if (titleError) {
          await record(
            sortieId,
            steps,
            { tool, args, outcome: 'invalid', error: titleError },
            undefined,
            stepDurationMs,
          );
          // F-155-T03: the reminders pack's own check on this request type failed: a measurable failure.
          await cloudFallback('pack-check-failed');
          continue;
        }
      }
      // F-113-T02: a subject read twice is not a finished job; its docs are already in the planner's instructions.
      if (
        tool === TOOL_INDEX_READ &&
        steps.some(
          (s) => s.tool === tool && s.outcome === 'grant' && !s.error && argsHash(s.args ?? {}) === argsHash(args),
        )
      ) {
        await record(sortieId, steps, {
          tool,
          args,
          outcome: 'invalid',
          error: 'You already read this subject: its tools are listed in full in your instructions. Use them now.',
        });
        continue;
      }
      // The same action already ran in this sortie: running it again is never the owner's wish (a small model loops here).
      const ran = steps.findLast((s) => repeats(s, tool, args, message));
      // B-176: a repeated read gets one last turn to answer from its result, then the owner gets the result itself.
      if (ran && isRead && ran.result !== undefined) {
        const answerNow = `You already ran ${tool} with these arguments: its result is in your steps. Reply to the owner from it now; do not run it again.`;
        const lastTurn = turn + 1 >= MAX_STEPS + freeReadTurns(steps);
        if (!lastTurn && !steps.some((s) => s.outcome === 'invalid' && s.error === answerNow)) {
          await record(
            sortieId,
            steps,
            { tool, args, outcome: 'invalid', error: answerNow },
            undefined,
            stepDurationMs,
          );
          continue;
        }
        // The service's reply, not the model's: no durationMs, like doneReply.
        return finish('done', readResultReply(lang(), tool, ran.result));
      }
      // B-497-T11: a plate that was sliced and never started is not done: NERV asks whether to print it.
      if (ran)
        return (await askStart('no-answer')) ?? (slicedReply(ran) ? finish('done', slicedReply(ran)) : finishRan());
      // B-069: the owner already declined this tool in this request, or let its card expire: it is never asked again.
      // The sortie closes with a reply instead of a new card after every expiry (a card every hour, all night).
      const declined = steps.find((s) => s.tool === tool && ownerDeclined(s));
      if (declined) return finish('done', declinedReply(lang() === 'it', tool, ownerDeclined(declined)!));
      // B-542: an action that may have run is never proposed again in this request, in other words either.
      const unsure = steps.find((s) => s.tool === tool && s.reason === GATE_UNKNOWN);
      if (unsure) return finish('done', unknownReply(lang(), tool, unsure.args ?? {}));
      const dupGuard = guardActionDuplicates(tool, args, memory, steps, pendingReminders);
      if ('error' in dupGuard) {
        await record(sortieId, steps, {
          tool,
          args,
          outcome: 'invalid',
          error: dupGuard.error,
        });
        continue;
      }
      args = dupGuard.args;
      // An action the ledger refuses outright (malformed, oversized) never reached a ballot: Misato sees it as invalid.
      let r: ActReply | { outcome: 'invalid'; reason: string } = await this.host
        .gate(sortieId, {
          request: fromPage,
          tool,
          args,
          ownWords,
          ...(context.length ? { earlier: context.slice(-3) } : {}),
        })
        .catch((e: unknown) => ({
          outcome: 'invalid' as const,
          reason: gateFailure(e, isRead),
        }));
      // F-021: granted and gated: the tools process makes the call; the result is recorded on the action like any other.
      const granted = ext.byName.get(tool);
      if (granted && 'external' in r && r.external) {
        const out = await callGrantedMcp({
          nervous: this.host.nervous,
          toolsProcess: () => this.host.toolsProcess(),
          sortieId,
          actionId: r.actionId,
          tool,
          granted,
          args,
        });
        r = out.error ? { ...r, error: out.error } : { ...r, result: { text: out.text ?? '' } };
      }
      // Spelled out for the planner when it resumes: an action waiting for the owner has not happened.
      const reason =
        r.outcome === 'approval'
          ? `Waiting for the owner's approval; NOT done yet. ${r.reason ?? ''}`.trim()
          : r.reason;
      await record(
        sortieId,
        steps,
        await readHere({
          tool,
          args,
          ...(granted ? { source: 'mcp:' + tool, tainted: true } : {}),
          outcome: r.outcome,
          ...(reason ? { reason } : {}),
          ...('result' in r && r.result !== undefined ? { result: r.result } : {}),
          ...('error' in r && r.error ? { error: r.error } : {}),
        }),
        'actionId' in r ? r.actionId : undefined,
        stepDurationMs,
      );
      // F-155-T03: the ledger refusing the action's shape is the schema-rejected failure; a step that reaches the
      // gate as grant, approval or a decision ends its chain, so a later failure may ask the cloud once again.
      if (r.outcome === 'invalid' && r.reason === GATE_MALFORMED) await cloudFallback('schema-rejected');
      else if (r.outcome !== 'invalid') fallbackUsed = false;
      // B-497-T09: a judge refused the start of a plate NERV sliced: NERV asks the owner itself, with the parts named.
      if (!('blocked' in r && r.blocked) && judgeRefused(steps.at(-1)!)) {
        const question = await askStart('refused');
        if (question) return question;
      }
      // B-175 (owner decision 2026-11-26): an isolation refusal does not depend on the arguments, so a retry never
      // runs; the service's reply says what happened and how to start a clean conversation.
      if (
        !proactive &&
        r.outcome === 'reject' &&
        'blocked' in r &&
        r.blocked === 'isolation' &&
        r.reason.endsWith(TAINTED_ISOLATION)
      ) {
        // Owner evidence 2026-11-26: a result this request already has is still the answer; the refusal is added.
        const sameRequest = answered().length > 0;
        isolationNote = isolationRefusalReply(lang(), tool, sameRequest);
        if (!sameRequest) return finish('done', isolationNote);
        if (turn + 1 >= MAX_STEPS + freeReadTurns(steps)) return finish('done', answeredReply());
        await record(sortieId, steps, {
          outcome: 'invalid',
          error: `${tool} cannot run in this request. Call no other tool: reply to the owner now from the results already in your steps.`,
        });
        continue;
      }
      // A card ends the turn: the reply is the service's, and Misato carries on after the owner decides (F-033 resume),
      // so the model is never asked to describe an action that is only waiting.
      if ('approvalId' in r && r.approvalId) {
        const approvalIds = 'approvalIds' in r && Array.isArray(r.approvalIds) ? r.approvalIds : [r.approvalId];
        waiting.push(...approvalIds.map((approvalId) => ({ approvalId, tool, reason: r.reason })));
        return finish(
          'done',
          waitingReply(
            requestLanguage(
              message,
              context.map((t) => t.request),
              ownerLanguage(this.host.home),
            ),
            tool,
            args,
          ),
        );
      }
    }
    const plate = await askStart('no-answer');
    if (plate) return plate;
    // At the step limit, what changed something is reported as done rather than "could not finish".
    if (changes(ranSteps()).length) return finishRan();
    const unsure = steps.find((s) => s.reason === GATE_UNKNOWN);
    if (unsure) return finish('done', unknownReply(lang(), unsure.tool!, unsure.args ?? {}));
    if (ranSteps().length) return finishRan();
    return finish('failed', undefined, `Step limit (${MAX_STEPS}) reached.`);
  }
}
