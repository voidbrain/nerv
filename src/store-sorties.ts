import { markKept } from './kept-requests.ts';
import { keptOf } from './ledger-approvals.ts';
import { keepWith, keptHere } from './kept-here.ts';
import { leftPrint, printEnded, type DecideOptions } from './approved-print.ts';
import { firstOf, oneLine } from './outside-text.ts';
import { checkActionAgain, checkSendAgain, sendableAgain } from './sortie-retry.ts';
import { ownPlateMaterial, readBasePrinter } from './printer-lan.ts';
import { parseSpool } from './printer-spools.ts';
import { PRINTER_START_ARGS } from './printer-start-args.ts';
import { checkedReading, type PausedPrint, type PrinterReading } from './printer-status.ts';
import { MAY_HAVE_RUN, REFUSED_BEFORE_GATE, RpcFault } from './rpc.ts';
import {
  commandRefused,
  printerCommand,
  RESUME_CARD_MS,
  resumeCardReason,
  type RefusedCode,
} from './printer-control.ts';
import { isPendingPrinterStatus } from './printer-status.ts';
import { randomUUID } from 'node:crypto';
import { sortieRef } from './brief.ts';
import { actionLine, StartedElsewhere } from './action-line.ts';
import { GrantDenied } from './ledger-approvals.ts';
import type { DatabaseSync } from 'node:sqlite';
import { readConfig } from './config.ts';
import { activeDrain, EvaDrainingError, stoppingForUpdate } from './eva-jobs.ts';
import { pressFailure } from './action-failure.ts';
import type { JobPress, JobPressed } from './job-press.ts';
import {
  OutcomeUnknown,
  builtinTools,
  CONTENT_TRUST,
  ERROR_FROM_GITHUB,
  execute,
  hasExecutor,
  lateExecutorMs,
  type AgencyBaseSnapshot,
  type AgencySnapshot,
} from './executors.ts';
import type { InstrumentalityRuns } from './instrumentality-runs.ts';
import { Registry } from './kaji.ts';
import { OFFER_NAME } from './mcp.ts';
import type { Card, Decision, Ledger, Proposal } from './ledger.ts';
import { peerApprovalRefusal, type PeerApproval } from './peer-approval.ts';
import { suggestSpellingFix } from './memory.ts';
import {
  finishPrintPart,
  isPendingRemotePrint,
  MAX_PLATE_PARTS,
  type NamedPart,
  type PrintPartReply,
} from './print-job.ts';
import { isPendingBlueprintPrint } from './blueprint-print.ts';
import { redactOutput } from './coding-job-output.ts';
import { transaction } from './sqlite-transaction.ts';
import {
  MISATO_SOURCE,
  OWNER_SOURCE,
  STEP_NOTE,
  type ActResult,
  type DecideResult,
  type RunOutcome,
  type Store,
} from './store.ts';
import { mayApproveQueue, mayAskQueue, QUEUE_CHANGE } from './queue-approval.ts';
import { asAsked } from './queue-ask.ts';
import type { Watch } from './watch.ts';
import type { WorkerJobs, WorkerLease } from './worker-jobs.ts';
import { plantedInstruction } from './attack-alerts.ts';
import { sortieStory } from './sortie-story.ts';

export interface StoreSortiesHost {
  readonly store: Store;
  readonly db: DatabaseSync;
  readonly home?: string;
  readonly ledger: Ledger;
  readonly watch: Watch;
  readonly workerJobs: WorkerJobs;
  readonly instrumentality: InstrumentalityRuns;
  syncWatch(now?: Date): unknown;
  watchIsQuiet(now?: Date): boolean;
  /** F-172-T03: outside content carrying an instruction for the agent raises an owner alert. */
  readonly planted?: (detail: string) => void;
}

/** F-172-T03: the tools whose result is outside content the agent reads (a page, a screen, mail). */
const OUTSIDE_READS = new Set(['browser.click', 'desktop.replay', 'gmail.search', 'gmail.read']);
/** B-163-T04: a tool the registry marks as an outside reader; its result taints its sortie. Read at call time (the
 * modules import each other, so the registry is not there yet when this one loads). */
const outsideReader = (tool: string): boolean => builtinTools.some((t) => t.name === tool && t.outside);
/**
 * F-223-T09, B-462: the owner's tap in Telegram, on this base or relayed by the main base (`peer:<base id>`): the Kaji
 * line takes /kaji/decide only from the main base, and its only caller there is Aoba's remote.decide, the owner's tap
 * on a relayed card. The admin API, the dashboard and the CLI decide with their own fixed sources.
 */
const ownerTap = (source: string): boolean => source === 'telegram' || /^peer:[A-Za-z0-9._-]{1,64}$/.test(source);

/** F-087-T16: the owner's words, where he wrote them or the base that passes them on, and the name of his request. */
export interface PauseAsk {
  words: string;
  conversation?: string;
  from?: string;
  id?: string;
}

/** F-087-T16: what a pause on the owner's words came to; `result` is a PrinterControl, or names the base to ask. */
export interface PausedPrinter {
  sortieId: string;
  actionId: string;
  outcome: 'grant' | 'reject';
  reason: string;
  result?: unknown;
  error?: string;
  /** NERV itself refused, before anything was sent. */
  refused?: RefusedCode;
}

/** F-087-T16: what came of the owner's "riprendi": his card, or why there is none; `askBase`: the printer is there. */
export interface ResumeAsked {
  reading?: PrinterReading;
  card?: ActResult;
  refused?: RefusedCode;
  askBase?: string;
}

/** The action a proposal names, here or inside kaji.run, whatever its case or spaces: another spelling is no way round a rule. */
const actsAs = ({ tool, args }: Proposal): string => {
  const plain = (name: unknown) => String(name).trim().toLowerCase();
  return plain(tool) === 'kaji.run' ? plain(args.tool) : plain(tool);
};
/** F-216-T11: what the owner's own press may do without a card, and the source of its sortie. */
const OWNER_PRESS = new Set(['coding.start_job', 'coding.followup_job']);
export const PRESS_SOURCE = 'owner-press';
const OWNER_WORDS_ONLY = new Set(['printer.pause', 'printer.resume']);
/**
 * F-087-T16: whether an action pauses or resumes a print, here or on another base. Nothing may propose one: its card
 * would carry the proposer's words. Only `pausePrinter` and `resumePrinter` make them, from the owner's own message.
 */
const ownerWordsOnly = (proposal: Proposal): boolean => OWNER_WORDS_ONLY.has(actsAs(proposal));

/** B-552: what the owner reads when an action ran and its result was lost. It counts as failed and nothing repeats it. */
const effectUnknown = (tool: string, language: 'it' | 'en'): string =>
  language === 'it'
    ? `NERV non sa se ${tool} ha avuto effetto: controlla prima di chiederlo di nuovo.`
    : `NERV does not know whether ${tool} took effect: check before you ask for it again.`;

/**
 * `deferRemote`: only the gate's own call (actions.act) leaves a remote slice for the coordinator to send.
 * `ownerApproved`: the grant comes from the owner approving this action's card.
 */
interface RunOptions extends DecideOptions {
  agency?: AgencySnapshot;
  agenda?: unknown;
  deferRemote?: boolean;
  ownerApproved?: boolean;
  approvalId?: string;
}

/** B-552: a decided card, and what its approval still has to run once that decision is committed. */
interface Decided {
  result: DecideResult;
  run?: { tool: string; go: () => DecideResult };
}

/** F-257-T01: the action a failed sortie ended on. */
interface FailedAction {
  title: string;
  trust: 'trusted' | 'tainted';
  tool: string;
  args: Record<string, unknown>;
  attempt: number;
  repeat: boolean;
}

/** F-257-T01: what sending a failed sortie again came to: a card, or the gate's refusal in `reason`. */
export interface RetriedSortie extends Pick<ActResult, 'sortieId' | 'outcome' | 'reason' | 'approvalId'> {
  attempt: number;
  repeat: boolean;
}

/** F-257-T01: a recorded action's arguments without what Store.prepareProposal added, which it adds again. */
function asProposed(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if (tool === 'browser.click') return { control: args.control };
  if (tool === 'desktop.replay') return { id: args.id };
  if (tool === QUEUE_CHANGE) return asAsked(args);
  if (tool === 'coding.start_job' && typeof args.prompt === 'string')
    return { ...args, prompt: args.prompt.split(STEP_NOTE)[0] };
  return args;
}

/**
 * Approval delivery, action gating/execution, worker lease fencing, expiry, and sortie/event queries
 * extracted from Store (F-095-T04).
 */
/** F-226: the tools whose approval starts a coding job, held pending while NERV drains. */
export const STARTS_CODING_JOB = new Set(['coding.start_job', 'coding.followup_job', 'coding.install_package']);

/** B-542-T03: the caller is told that the action may have run, never why: the reason can hold private text. */
const mayHaveRun = (tool: string) =>
  new RpcFault(MAY_HAVE_RUN, `${tool} was started and its result could not be recorded: it may have run.`);

export class StoreSorties {
  private readonly host: StoreSortiesHost;
  private settledOnce = false;
  /** B-552: the worker jobs whose approved action runs in this process now. */
  private readonly runningLeases = new Set<string>();
  /** B-436-T03: the approved actions that run, or wait to, in this process now. */
  private readonly runningActions = new Set<string>();

  constructor(host: StoreSortiesHost) {
    this.host = host;
  }

  deliverApproval(approvalId: string, now = new Date()): void {
    const origin = this.host.db
      .prepare('SELECT x.sortie_id AS id FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=?')
      .get(approvalId) as { id: string } | undefined;
    if (origin && this.host.watch.get(origin.id) && this.host.watchIsQuiet(now)) return;
    if (this.host.db.prepare('SELECT 1 FROM approval_deliveries WHERE approval_id=?').get(approvalId)) return;
    const row = this.host.db
      .prepare('SELECT x.created FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=?')
      .get(approvalId) as { created: string };
    const id = randomUUID();
    // No tool arguments, recipients, fact text or grant handles belong in OS notification bodies.
    this.host.db
      .prepare("INSERT INTO deliveries(id,kind,message,created) VALUES(?,'approval',?,?)")
      .run(id, 'Approval needs review. Open NERV to check its current status.', row.created);
    this.host.db.prepare('INSERT INTO approval_deliveries VALUES(?,?)').run(approvalId, id);
  }

  agencyStatus(target?: string, live?: AgencySnapshot) {
    const pendingReminders = (
      this.host.db
        .prepare('SELECT count(*) AS count FROM reminders WHERE delivered IS NULL AND cancelled IS NULL')
        .get() as { count: number }
    ).count;
    const instrumentality = this.host.instrumentality.latest();
    const health = {
      state: live?.health.state ?? ('online' as const),
      reasons: live?.health.reasons ?? [],
      pendingReminders,
      ...(live?.routes ? { routes: live.routes } : {}),
      ...(instrumentality ? { instrumentality } : {}),
    };
    const cfg = (() => {
      try {
        return this.host.home ? readConfig(this.host.home) : undefined;
      } catch {
        return undefined;
      }
    })();
    let bases: AgencyBaseSnapshot[] = live?.bases ? [...live.bases] : [];
    if (!bases.length) {
      const reg = new Registry(this.host.db, cfg?.kaji?.root);
      const enrolled = reg.bases();
      if (enrolled.length) {
        const seen = reg.lastSeen();
        const main = reg.main();
        const now = Date.now();
        bases = enrolled.map((b) => {
          const self = cfg?.base.id ? b.baseId === cfg.base.id : false;
          const online =
            b.status === 'enrolled' && (self || (!!seen[b.baseId] && now - Date.parse(seen[b.baseId]!) < 90_000));
          return {
            baseId: b.baseId,
            name: b.name,
            status: b.status,
            self,
            main: b.baseId === main,
            online,
            lastSeen: seen[b.baseId] ?? null,
            health: self ? { state: health.state, reasons: health.reasons } : null,
            channel: null,
          };
        });
      } else {
        const base = cfg?.base ?? { id: 'LOCAL', name: 'This base' };
        bases = [
          {
            baseId: base.id,
            name: base.name,
            status: 'enrolled',
            self: true,
            main: true,
            online: true,
            lastSeen: null,
            health: { state: health.state, reasons: health.reasons },
            channel: null,
          },
        ];
      }
    }
    const filtered = target
      ? bases.filter(
          (b) => b.baseId.toLowerCase() === target.toLowerCase() || b.name.toLowerCase() === target.toLowerCase(),
        )
      : bases;
    return { health, bases: filtered, ...(target && !filtered.length ? { notFound: target } : {}) };
  }

  keptHere(ids: string[], to?: 'telegram') {
    return keptHere(this.host.db, ids, to);
  }
  pendingApprovalIds(ids: string[]) {
    return this.host.ledger.pendingApprovalIds(ids);
  }

  expiredApprovals(since: string) {
    return this.host.ledger.expiredSince(since);
  }

  assertWorkerAuthority(owner: string, key: string, ownerKey: string): void {
    if (!this.host.home) throw new Error('Worker identity unavailable.');
    const config = readConfig(this.host.home),
      registry = new Registry(this.host.db, config.kaji?.root);
    if (
      registry.main() !== owner ||
      !registry.bases().some((b) => b.baseId === owner && b.status === 'enrolled' && b.publicKey === ownerKey) ||
      !registry.bases().some((b) => b.baseId === config.base.id && b.status === 'enrolled' && b.publicKey === key)
    )
      throw new Error('Worker authority or destination enrollment changed.');
  }

  releaseWorker(id: string, reason: string, confirmedStopped: boolean): void {
    transaction(this.host.db, () => {
      if (!confirmedStopped) throw new Error('Explicit owner confirmation required.');
      for (const pending of this.host.workerJobs.waitingApprovals())
        if (pending.lease.id === id && !pending.decision) {
          if (pending.hasApproval) this.decideCore(pending.id, 'reject', 'worker-release');
          this.host.workerJobs.persistApprovalDecision(pending.id, 'reject');
        }
      this.host.workerJobs.release(id, reason, confirmedStopped);
    });
  }

  private assertWorker(lease: WorkerLease) {
    this.assertWorkerAuthority(lease.owner, lease.key, lease.ownerKey);
    this.host.workerJobs.assertLease(lease);
  }

  decide(id: string, decision: Decision, source = 'api', options?: DecideOptions): DecideResult {
    if (decision === 'approve') this.refuseWhileDraining(id);
    const lease = this.host.workerJobs.approval(id);
    if (!lease) return this.decideCore(id, decision, source, options);
    // Another base's card: its worker job takes the result here, and no coordinator finishes a print of it.
    const { result, run } = this.decideLeased(lease, id, decision, source, { ...options, leavePrint: false });
    return run ? run.go() : result;
  }

  /**
   * A card bound to a worker job. The fence, the approval and its used grant are one transaction; the action runs after
   * it (B-552), so nothing that goes wrong later opens the card again.
   */
  private decideLeased(
    lease: WorkerLease,
    id: string,
    decision: Decision,
    source: string,
    options?: DecideOptions,
  ): Decided {
    return transaction(this.host.db, () => {
      const row = this.host.db.prepare('SELECT decision FROM approvals WHERE id=?').get(id) as
        { decision: string | null } | undefined;
      if (row?.decision) return this.decideCard(id, decision, source, options);
      if (decision === 'approve')
        try {
          this.assertWorker(lease);
        } catch {
          const rejected = this.decideCore(id, 'reject', 'worker-fence');
          this.host.workerJobs.finish(lease, {
            outcome: 'reject',
            error: 'Worker lease or authority changed before approval; nothing ran.',
          });
          return { result: { ...rejected, error: 'Worker lease or authority changed; nothing ran.' } };
        }
      const { result, run } = this.decideCard(id, decision, source, options);
      if (!run) {
        this.host.workerJobs.finish(lease, { outcome: result.decision === 'approve' ? 'grant' : 'reject', ...result });
        return { result };
      }
      return {
        result,
        run: {
          tool: run.tool,
          go: () => {
            this.runningLeases.add(lease.id);
            const { pending, ...done } = run.go();
            if (!pending) {
              this.finishLeased(lease, run.tool, done);
              return done;
            }
            // F-089-T06: an executor that answers later finishes the worker job when it settles.
            return {
              ...done,
              pending: pending.then((o) => {
                this.finishLeased(lease, run.tool, { ...done, ...o });
                return o;
              }),
            };
          },
        },
      };
    });
  }

  /** The worker job's receipt of an action that ran: whatever happens to it, the action's own outcome stands. */
  private finishLeased(lease: WorkerLease, tool: string, done: DecideResult): void {
    this.runningLeases.delete(lease.id);
    try {
      this.host.workerJobs.finish(lease, {
        outcome: done.unknown ? 'uncertain' : done.error ? 'reject' : 'grant',
        ...done,
      });
    } catch (e) {
      // A released or re-leased job no longer takes a result; any other failure is logged, never hidden.
      const message = e instanceof Error ? e.message : String(e);
      if (/^Worker lease (was released|does not own this request)\./.test(message)) return;
      console.error(`Worker job ${lease.id}: its result was not recorded: ${message}`);
      try {
        this.host.workerJobs.finish(lease, {
          outcome: 'uncertain',
          decision: done.decision,
          error: effectUnknown(tool, this.language()),
        });
      } catch (again) {
        console.error(`Worker job ${lease.id}: still open: ${again instanceof Error ? again.message : String(again)}`);
      }
    }
  }

  /** Never throws: it words what went wrong after an action ran. */
  private language(): 'it' | 'en' {
    try {
      return this.host.home ? readConfig(this.host.home).language : 'en';
    } catch {
      return 'en';
    }
  }

  /** B-576: a refusal in the owner's language; only an `RpcFault`'s words reach him through the processes. */
  private refused(en: string, it: string): RpcFault {
    return new RpcFault(REFUSED_BEFORE_GATE, this.language() === 'it' ? it : en);
  }

  /**
   * B-576: the owner said yes, but the approval cannot be used. Never "nothing ran": a queue's push resumed under a new
   * approval, or a database copy taken before the approval was used, says otherwise.
   */
  private notUsed(tool: string, sortieId: string, reason: string): RpcFault {
    const ref = sortieRef(sortieId);
    if (reason === 'already used')
      return this.refused(
        `NERV did nothing with this answer: it had already used your approval of ${tool}, and the action may still be running. Its request ${ref}shows it.`,
        `NERV non ha fatto nulla con questa risposta: aveva già usato la tua approvazione di ${tool}, e l’azione può essere ancora in corso. La sua richiesta ${ref}la mostra.`,
      );
    const [en, it] =
      reason === 'expired'
        ? ['had expired', 'era scaduta']
        : reason === 'revoked'
          ? ['had been withdrawn', 'era stata ritirata']
          : ['is not for the action as it is now', 'non vale per l’azione com’è adesso'];
    // A restored copy shows no run either, so only the result tells; a queue's push that went on is a newer request.
    const [doneEn, doneIt] =
      tool === 'coding.push_pr'
        ? ['', '']
        : [', and check whether it is already done', ', e controlla se è già stato fatto'];
    return this.refused(
      `NERV did nothing with this answer: your approval of ${tool} ${en}. Before you ask for it again, look at its request ${ref}and at newer ones for the same work${doneEn}.`,
      `NERV non ha fatto nulla con questa risposta: la tua approvazione di ${tool} ${it}. Prima di chiederlo di nuovo, guarda la sua richiesta ${ref}e quelle più nuove per lo stesso lavoro${doneIt}.`,
    );
  }

  /** B-576: an answer on a base that is not the active main base; the card may have closed before that. */
  refusedHere(id: string): RpcFault {
    const card = this.host.db
      .prepare(
        'SELECT a.decision, a.expires, x.sortie_id AS sortieId FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=?',
      )
      .get(id) as { decision: string | null; expires: string; sortieId: string } | undefined;
    if (!card) return this.unknownCard();
    if (card.decision || card.expires <= new Date().toISOString())
      return this.refused(
        `NERV did nothing with this answer: the card is already closed. Its request ${sortieRef(card.sortieId)}shows what happened.`,
        `NERV non ha fatto nulla con questa risposta: la card è già chiusa. La sua richiesta ${sortieRef(card.sortieId)}mostra che cosa è successo.`,
      );
    return this.refused(
      'NERV did nothing with this answer: this base is not the active main base now, and the card still waits. Decide on the main base; if this is the main base, try again in a minute.',
      'NERV non ha fatto nulla con questa risposta: questa base ora non è la base principale attiva, e la card aspetta ancora. Decidi sulla base principale; se è questa, riprova tra un minuto.',
    );
  }

  private unknownCard(): RpcFault {
    return this.refused(
      'NERV did nothing with this answer: it has no card with that ID here. Before you ask for it again, look at the cards that wait now and check whether it is already done.',
      'NERV non ha fatto nulla con questa risposta: qui non ha una card con questo ID. Prima di chiederlo di nuovo, guarda le card che aspettano ora e controlla se è già stato fatto.',
    );
  }

  /**
   * F-226: approving a card that starts a coding job while NERV drains for an update decides nothing: the card stays
   * pending (never refused) and can be approved once the update is done.
   */
  private refuseWhileDraining(id: string): void {
    const row = this.host.db
      .prepare(
        'SELECT x.tool AS tool FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=? AND a.decision IS NULL AND a.expires>?',
      )
      .get(id, new Date().toISOString()) as { tool: string } | undefined;
    // Right before the stop no action starts at all, and the gate says so itself (F-249-T05).
    if (!row || !STARTS_CODING_JOB.has(row.tool) || stoppingForUpdate(this.host.db)) return;
    const drain = activeDrain(this.host.db);
    if (drain) throw new EvaDrainingError(drain, this.language());
  }

  /**
   * F-021-T04: a worker-bound approval for an MCP tool another base asked for: rejected here, and the worker job ends with
   * the same refusal the main base hears (also on a resend). Nothing would make the call after an approval.
   */
  refuseWorkerApproval(id: string, reason: string): { refused: string } {
    return transaction(this.host.db, () => {
      const lease = this.host.workerJobs.approval(id);
      this.decideCore(id, 'reject', 'kaji-mcp');
      const refused = { refused: reason.slice(0, 500) };
      if (lease) this.host.workerJobs.finish(lease, refused);
      return refused;
    });
  }

  decideCore(id: string, decision: Decision, source = 'api', options?: DecideOptions): DecideResult {
    const { result, run } = this.decideCard(id, decision, source, options);
    return run ? run.go() : result;
  }

  /** Decides the card and uses the grant of an approval; `run` then runs its action, once. */
  private decideCard(id: string, decision: Decision, source: string, options?: DecideOptions): Decided {
    if (!this.host.db.prepare('SELECT 1 FROM approvals WHERE id=?').get(id)) throw this.unknownCard();
    const proactive = this.host.db
      .prepare(
        'SELECT x.sortie_id AS id FROM approvals a JOIN actions x ON x.id=a.action_id JOIN watch_runs w ON w.sortie_id=x.sortie_id WHERE a.id=?',
      )
      .get(id) as { id: string } | undefined;
    if (proactive) this.host.syncWatch();
    // F-223-T09 (owner, 2026-12-14, "a for now, Telegram"): a lane turns on only by a tap in Telegram. A shell with the
    // admin token can mint a dashboard session, so the dashboard, the CLI and the admin API may reject, never approve.
    const laneCard = this.host.db
      .prepare(
        "SELECT x.args FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=? AND x.tool='lane.approve'",
      )
      .get(id) as { args: string } | undefined;
    if (laneCard && decision !== 'reject' && !ownerTap(source))
      throw this.refused(
        'A lane turns on only by a tap in Telegram; here it can only be rejected.',
        'Una lane si attiva solo con un tocco in Telegram; qui si può solo rifiutare.',
      );
    const settingCard = this.host.db
      .prepare(
        'SELECT x.id, x.tool, x.args, a.decision, a.expires FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=?',
      )
      .get(id) as { id: string; tool: string; args: string; decision: string | null; expires: string };
    const names = actsAs({ tool: settingCard.tool, args: JSON.parse(settingCard.args) } as Proposal);
    if (decision !== 'reject' && !mayApproveQueue(names, source))
      throw this.refused(
        'A queue is approved only on the page or the phone; here it can only be rejected.',
        'Una coda si approva solo sulla pagina o sul telefono; qui si può solo rifiutare.',
      );
    if (
      decision === 'approve' &&
      !settingCard.decision &&
      settingCard.expires > new Date().toISOString() &&
      this.host.ledger.secretLost(settingCard.id)
    )
      throw this.refused(
        'Nothing was started: this card hides a secret, which NERV never saves, and NERV restarted since. Reject the card and ask for it again.',
        'Non è partito nulla: questa card nasconde un segreto, che NERV non salva mai, e NERV nel frattempo è ripartito. Rifiuta la card e chiedilo di nuovo.',
      );
    // One transaction: an approval that is refused (F-249-T05) leaves the card's words as they were.
    let applied = transaction(this.host.db, () => {
      if (decision === 'approve' && options?.useSuggestedFix) {
        const row = this.host.db
          .prepare(
            'SELECT a.decision, x.id AS action_id, x.tool, x.args FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=?',
          )
          .get(id) as { decision: string | null; action_id: string; tool: string; args: string } | undefined;
        if (row && !row.decision && row.tool === 'memory.remember') {
          const parsed = this.host.ledger.argsOf(row.action_id, row.args) as {
            text?: unknown;
            suggestedText?: unknown;
          };
          if (
            typeof parsed.suggestedText === 'string' &&
            parsed.suggestedText.trim() &&
            parsed.suggestedText !== parsed.text
          ) {
            this.host.ledger.replaceArgs(row.action_id, {
              text: parsed.suggestedText.trim(),
              originalText: parsed.text,
            });
          }
        }
      }
      return this.host.ledger.decide(id, decision, source);
    });
    const action = applied.grantId ? this.host.ledger.grantAction(applied.grantId) : undefined;
    // B-536: an approval can be recorded and its action not run yet: NERV stopped in between, or the resumed request has
    // not made an outside tool's call. Any answer but Approve then withdraws it, so nothing runs now or later.
    if (decision !== 'approve' && action && !action.used && this.host.ledger.withdraw(id, decision, source))
      applied = { decision };
    const unrun = action && !action.used && hasExecutor(action.tool) ? action : undefined;
    if (laneCard && applied.decision === 'reject')
      this.host.store.lanes.reject(String((JSON.parse(laneCard.args) as { laneId?: unknown }).laneId ?? ''));
    if (decision === 'approve' && applied.decision === 'approve' && applied.grantId && unrun) {
      const { sortieId, actionId, tool, args } = unrun;
      const { decision } = applied;
      try {
        this.host.ledger.authorize(applied.grantId, tool, args);
      } catch (e) {
        throw e instanceof GrantDenied ? this.notUsed(tool, sortieId, e.reason) : e;
      }
      return {
        result: { decision },
        run: {
          tool,
          go: () => {
            const run = { ...options, ownerApproved: true, approvalId: id };
            const outcome = this.runOnce(sortieId, actionId, tool, args, run);
            return outcome instanceof Promise ? { decision, pending: outcome } : { decision, ...outcome };
          },
        },
      };
    }
    const sortie = this.host.db
      .prepare('SELECT x.sortie_id AS id FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=?')
      .get(id) as { id: string } | undefined;
    if (sortie && applied.decision !== 'approve') this.settle(sortie.id, 'failed');
    return { result: { decision: applied.decision } };
  }

  /**
   * B-552: runs an action whose used grant is committed, and closes its sortie. It never throws: when its result cannot
   * be recorded, the action counts as failed with its effect unknown (F-257-T01 sends nothing again by itself).
   */
  private runOnce(
    sortieId: string,
    actionId: string,
    tool: string,
    args: Record<string, unknown>,
    options: RunOptions,
  ): RunOutcome | Promise<RunOutcome> {
    const log = (what: string, e: unknown) =>
      console.error(`${tool} in ${sortieId}: ${what}: ${e instanceof Error ? e.message : String(e)}`);
    this.runningActions.add(actionId);
    const settled = (outcome: RunOutcome): RunOutcome => {
      if (!('result' in outcome && leftPrint(outcome.result))) this.runningActions.delete(actionId); // B-585-T09: sliced now
      if ('elsewhere' in outcome || this.host.store.leftToNextStart(actionId)) return outcome;
      try {
        this.settleRun(sortieId, tool, outcome);
      } catch (e) {
        log('its sortie was not closed', e);
      }
      return outcome;
    };
    const lost = (e: unknown): RunOutcome => {
      log('its result was not recorded', e);
      const outcome = { error: effectUnknown(tool, this.language()), unknown: true as const };
      try {
        this.host.ledger.finished(sortieId, actionId, tool, outcome);
      } catch (again) {
        log('nor was its failure', again);
      }
      return outcome;
    };
    try {
      const outcome = this.run(sortieId, actionId, tool, args, options);
      return outcome instanceof Promise ? outcome.catch(lost).then(settled) : settled(outcome);
    } catch (e) {
      return settled(lost(e));
    }
  }

  /** One owner action through the gate (F-017): ballot, then on a grant the executor runs at once; otherwise it waits for the owner or stops. */
  runAction(
    sortieId: string,
    proposal: Proposal,
    worker?: WorkerLease,
    agency?: AgencySnapshot,
    agenda?: unknown,
    peerApproval?: PeerApproval,
  ): ActResult {
    // B-497-T07: a name NERV does not have runs nothing, but its card would look real. Another base's own tools are not
    // known here, so inside kaji.run only the shape of an offered name is held; that base refuses what it does not offer.
    if (
      !this.host.ledger.knows(proposal.tool) ||
      (proposal.tool === 'kaji.run' && !(typeof proposal.args.tool === 'string' && OFFER_NAME.test(proposal.args.tool)))
    )
      throw new RpcFault(REFUSED_BEFORE_GATE, 'NERV has no tool by that name: nothing was proposed.');
    if (!mayAskQueue(actsAs(proposal), !worker && proposal.tool !== 'kaji.run'))
      throw new RpcFault(REFUSED_BEFORE_GATE, 'Only the owner sets a queue, on the page or the phone.');
    if (this.host.watch.get(sortieId)) this.host.syncWatch();
    // A resume from the main base runs only on the approval of the card made there: never on a card of its own here.
    const onlyCovered = ownerWordsOnly(proposal);
    const refuse = () => {
      throw new RpcFault(
        REFUSED_BEFORE_GATE,
        "NERV pauses or resumes a print only from the owner's own words in chat.",
      );
    };
    if (onlyCovered && !worker) refuse();
    if (!worker) return this.runActionCore(sortieId, this.checkedStart(proposal), undefined, agency, agenda);
    // B-552: as an owner's card (decideLeased): what is decided is committed before anything runs.
    const { result, run } = transaction(this.host.db, (): { result: ActResult; run?: () => ActResult } => {
      this.assertWorker(worker);
      const covered = peerApproval !== undefined && this.peerApprovalCovers(worker.owner, proposal, peerApproval);
      if (onlyCovered && !covered) refuse();
      // Covered: the owner read these arguments on the sending base's card, and no card is shown here.
      const checked = covered ? proposal : this.checkedStart(proposal, true);
      const { result, grantId } = this.gate(sortieId, checked, worker.expires, covered);
      if (grantId) {
        this.host.ledger.authorize(grantId, checked.tool, checked.args);
        return { result, run: () => this.runGranted(result, checked, agency, agenda, true) };
      }
      if (result.approvalId) this.host.workerJobs.bindApproval(worker, result.approvalId, result);
      if (!covered || !result.approvalId || result.approvalIds) {
        // Covered only a single card: any card it does not approve reaches the owner as usual.
        if (covered) for (const id of result.approvalIds ?? [result.approvalId]) if (id) this.deliverApproval(id);
        return { result };
      }
      // F-121-T09: the owner approved this exact action on the sending base: used once, logged as that base's approval.
      this.host.db
        .prepare('INSERT INTO peer_approvals_used VALUES(?,?,?,?)')
        .run(peerApproval.token, worker.owner, result.approvalId, new Date().toISOString());
      const decided = this.decideLeased(worker, result.approvalId, 'approve', `kaji:${worker.owner}`);
      return {
        result: { ...result, outcome: 'grant', ...decided.result },
        run: decided.run && (() => ({ ...result, outcome: 'grant', ...decided.run!.go() })),
      };
    });
    return run ? run() : result;
  }

  /**
   * B-497-T03: a proposed printer.start, here or through kaji.run, whose card shows only what NERV itself knows: the
   * arguments fleet.print wrote for that file, or a file of this base's own prints-out with its material. Anything else
   * is refused. Another base's request keeps its card here, without the labels this base cannot check.
   */
  private checkedStart(proposal: Proposal, fromPeer = false): Proposal {
    const { tool, args } = proposal;
    if (actsAs(proposal) !== 'printer.start') return proposal;
    const slice = this.sliceNamed(tool, args);
    if (slice) return { ...proposal, args: slice.args, votesOnly: true };
    const remote = tool !== 'printer.start';
    const given = (remote ? args.args : args) as Record<string, unknown> | undefined;
    const { gcode3mfPath: path, material, spool, ...labels } = given ?? {};
    // F-087-T21: another base names the spool its owner approved; the start checks it against the printer's report.
    const from = fromPeer && parseSpool(spool) ? { spool } : {};
    const shown =
      (spool === undefined || 'spool' in from) &&
      Object.keys(labels).every((key) => fromPeer && PRINTER_START_ARGS.includes(key));
    const home = this.host.home;
    if (!remote && shown && home && typeof path === 'string' && typeof material === 'string')
      if (ownPlateMaterial(home, path) === material)
        return { ...proposal, args: { gcode3mfPath: path, material, ...from }, votesOnly: true };
    throw new RpcFault(
      REFUSED_BEFORE_GATE,
      'These printer.start arguments are not what NERV sliced: use the lanPrint arguments of the fleet.print result unchanged, on the base that sliced it.',
    );
  }

  /**
   * B-497-T08: what fleet.print knows of a proposed print start: its parts, one by one, for the judges, and the whole
   * arguments it wrote, for the judges and the owner's card (B-613).
   */
  slicedStart(tool: string, args: Record<string, unknown>): { plate: NamedPart[]; start?: Record<string, unknown> } {
    const slice = this.sliceNamed(tool, args);
    if (!slice) return { plate: [] };
    const plate = Array.isArray(slice.reply.plate) ? slice.reply.plate.slice(0, MAX_PLATE_PARTS) : [];
    // All or nothing: a list with a part missing would tell the judge less than the text it replaces.
    const whole = plate.every((p) => p && [p.name, p.file, p.said].every((t) => typeof t === 'string') && p.count > 0);
    return {
      start: slice.args,
      plate: whole
        ? plate.map(({ name, file, count, said }) => ({
            name: name.slice(0, 200),
            file: file.slice(0, 200),
            count,
            said: said.slice(0, 200),
          }))
        : [],
    };
  }

  /**
   * The latest slice of the file a print start names, here or through kaji.run, when it names the material and nothing
   * differs from what fleet.print wrote. What a model left out is no difference: `args` holds the whole arguments.
   */
  private sliceNamed(
    tool: string,
    args: Record<string, unknown>,
  ): { reply: PrintPartReply; args: Record<string, unknown> } | undefined {
    const remote = tool === 'kaji.run' && args.tool === 'printer.start';
    if (!remote && tool !== 'printer.start') return undefined;
    if (remote && !Object.keys(args).every((k) => ['base', 'tool', 'args'].includes(k))) return undefined;
    const given = (remote ? args.args : args) as Record<string, unknown> | null | undefined;
    if (!given || given.material === undefined) return undefined;
    const reply = this.slicedReply(given.gcode3mfPath, remote ? args.base : undefined);
    const wrote = reply?.lanPrint as Record<string, unknown> | undefined;
    if (!reply || !wrote || !Object.entries(given).every(([k, v]) => wrote[k] === v)) return undefined;
    return { reply, args: remote ? { ...args, args: { ...wrote } } : { ...wrote } };
  }

  /** What the latest fleet.print here answered for this file, sliced on `base` (none: this base). */
  private slicedReply(path: unknown, base: unknown): PrintPartReply | undefined {
    const rows = this.host.db
      .prepare(
        "SELECT payload FROM events WHERE kind='action.done' AND json_extract(payload,'$.tool')='fleet.print' ORDER BY sequence DESC",
      )
      .iterate() as Iterable<{ payload: string }>;
    for (const { payload } of rows) {
      let result = (JSON.parse(payload) as { result?: unknown }).result as (PrintPartReply & { text?: string }) | null;
      try {
        // A slice made on another base ends in the log as text (finishedExternal).
        if (typeof result?.text === 'string') result = JSON.parse(result.text) as PrintPartReply;
      } catch {
        continue;
      }
      if (result?.lanPrint && result.lanPrint.gcode3mfPath === path && result.slicedOn === base) return result;
    }
    return undefined;
  }

  /**
   * F-121-T09: whether the approval the main base sent covers this action here, in place of this base's own card: see
   * src/peer-approval.ts, and not used here before. Otherwise the card is raised and delivered as before.
   */
  private peerApprovalCovers(sender: string, proposal: Proposal, approval: PeerApproval): boolean {
    const home = this.host.home;
    if (!home) return false;
    const config = readConfig(home);
    const refused = peerApprovalRefusal(approval, {
      self: config.base.id,
      sender,
      accept: config.prints?.accept ?? [],
      tool: proposal.tool,
      args: proposal.args,
    });
    return (
      refused === undefined &&
      !this.host.db.prepare('SELECT 1 FROM peer_approvals_used WHERE token=?').get(approval.token)
    );
  }

  private runActionCore(
    sortieId: string,
    proposal: Proposal,
    approvalUntil?: number,
    agency?: AgencySnapshot,
    agenda?: unknown,
  ): ActResult {
    const { result, grantId } = this.gate(sortieId, proposal, approvalUntil);
    if (!grantId) return result;
    // F-193-T13: outside the try: a throw here comes before the action, so nothing ran.
    proposal.beforeRun?.();
    // B-542-T03: an error here is told as "may have run", also the rare one before it (the grant is refused): the safe side.
    try {
      this.host.ledger.authorize(grantId, proposal.tool, proposal.args);
      return this.runGranted(result, proposal, agency, agenda);
    } catch {
      throw mayHaveRun(proposal.tool);
    }
  }

  /** The gate's answer to an action; with `grantId`, it is granted and an executor here still has to run it. */
  private gate(
    sortieId: string,
    proposal: Proposal,
    approvalUntil?: number,
    /** F-121-T09: the card is approved at once by the sending base's approval, so it is not delivered to the owner. */
    covered = false,
  ): { result: ActResult; grantId?: string } {
    if (proposal.tool === 'memory.remember' && Array.isArray(proposal.args.texts)) {
      const texts = proposal.args.texts;
      const suggestedTexts = Array.isArray(proposal.args.suggestedTexts) ? proposal.args.suggestedTexts : [];
      if (
        texts.length < 2 ||
        texts.length > 10 ||
        texts.some((text) => typeof text !== 'string' || !text.trim() || text.length > 500)
      )
        throw new Error('texts must contain 2 to 10 facts of up to 500 characters each.');
      const unique = new Set(texts.map((text) => text.trim()));
      if (unique.size !== texts.length) throw new Error('Each proposed fact must be distinct.');
      const proposed = transaction(this.host.db, () =>
        texts.map((text, index) => {
          const cleanText = text.trim();
          const explicitFix = typeof suggestedTexts[index] === 'string' ? suggestedTexts[index].trim() : null;
          const suggested = explicitFix && explicitFix !== cleanText ? explicitFix : suggestSpellingFix(cleanText);
          const item = this.host.ledger.propose(
            sortieId,
            {
              ...proposal,
              args: { text: cleanText, ...(suggested && suggested !== cleanText ? { suggestedText: suggested } : {}) },
            },
            new Date(),
            approvalUntil,
          );
          if (!item.approvalId) throw new Error('Every memory fact must reach owner approval.');
          this.deliverApproval(item.approvalId);
          return item;
        }),
      );
      const first = proposed[0]!;
      const approvalIds = proposed.map((item) => item.approvalId!);
      const result: ActResult = {
        sortieId,
        actionId: first.actionId,
        outcome: first.ballot.outcome,
        pattern: first.ballot.pattern,
        reason: first.ballot.reason,
        sync: first.ballot.sync,
        approvalId: approvalIds[0],
        approvalIds,
      };
      return { result };
    }
    const normalizedProposal =
      proposal.tool === 'memory.remember' && typeof proposal.args.text === 'string'
        ? (() => {
            const cleanText = proposal.args.text.trim();
            const explicitFix =
              typeof proposal.args.suggestedText === 'string' ? proposal.args.suggestedText.trim() : null;
            const suggested = explicitFix && explicitFix !== cleanText ? explicitFix : suggestSpellingFix(cleanText);
            return suggested && suggested !== cleanText
              ? { ...proposal, args: { ...proposal.args, text: cleanText, suggestedText: suggested } }
              : proposal;
          })()
        : proposal;
    const waits = this.waitingStop(sortieId, proposal);
    if (waits) {
      this.settle(sortieId, 'done');
      return { result: waits };
    }
    const about = this.namedByID(proposal);
    const p = transaction(this.host.db, () => {
      const proposed = this.host.ledger.propose(
        sortieId,
        about && !proposal.askReason ? { ...normalizedProposal, askReason: about } : normalizedProposal,
        new Date(),
        approvalUntil,
      );
      if (proposed.approvalId && !covered) this.deliverApproval(proposed.approvalId);
      return proposed;
    });
    const base: ActResult = {
      sortieId,
      actionId: p.actionId,
      outcome: p.ballot.outcome,
      pattern: p.ballot.pattern,
      reason: p.ballot.reason,
      sync: p.ballot.sync,
      ...(p.ballot.blocked ? { blocked: p.ballot.blocked } : {}),
      ...(p.approvalId ? { approvalId: p.approvalId } : {}),
    };
    if (p.grantId && hasExecutor(proposal.tool)) return { result: base, grantId: p.grantId };
    // F-021: a granted MCP tool: the single-use grant is used here, the call is made by the tools process.
    if (p.grantId && this.host.ledger.isExternal(proposal.tool)) {
      this.host.ledger.authorize(p.grantId, proposal.tool, proposal.args);
      this.host.ledger.intake(sortieId, 'mcp:' + proposal.tool, 'tainted');
      return { result: { ...base, external: true } };
    }
    if (p.ballot.outcome === 'reject') this.settle(sortieId, 'failed');
    return { result: base };
  }

  /** B-607: the owner's Stop pressed again, from any page or the phone: the card that already waits for that run. */
  private waitingStop(sortieId: string, { tool, args }: Proposal): ActResult | undefined {
    if (tool !== 'coding.stop_job') return undefined;
    const card = this.host.db
      .prepare(
        `SELECT p.id AS approvalId, p.card FROM approvals p JOIN actions a ON a.id=p.action_id JOIN sorties s ON s.id=a.sortie_id
         WHERE p.decision IS NULL AND p.expires>? AND a.tool=? AND s.source=? AND s.source=(SELECT source FROM sorties WHERE id=?)
         AND json_extract(a.args,'$.jobId') IS ? AND json_extract(a.args,'$.runId') IS ?`,
      )
      .get(
        new Date().toISOString(),
        tool,
        OWNER_SOURCE,
        sortieId,
        String(args.jobId),
        typeof args.runId === 'string' ? args.runId : null,
      ) as { approvalId: string; card: string } | undefined;
    if (!card) return undefined;
    const {
      sortieId: first,
      actionId,
      pattern,
      reason,
      sync,
    } = JSON.parse(card.card) as Card & Pick<ActResult, 'pattern'>;
    return { sortieId: first, actionId, outcome: 'approval', pattern, reason, sync, approvalId: card.approvalId };
  }

  /** B-585: what a change that names only IDs is about, for its card; undefined for any other action. */
  private namedByID({ tool, args }: Proposal): string | undefined {
    const ids = (Array.isArray(args.ids) ? args.ids : [args.id]).filter((id) => typeof id === 'string').slice(0, 20);
    const named = ids.flatMap((id) => {
      if (/^reminders\.(update|cancel|restore)$/.test(tool)) {
        const r = this.host.db.prepare('SELECT title,due FROM reminders WHERE id=?').get(id) as
          { title: string; due: string } | undefined;
        return r ? [`"${oneLine(r.title, 60)}" (${r.due})`] : [];
      }
      if (tool === 'memory.forget') {
        const f = this.host.db.prepare('SELECT text FROM facts WHERE id=?').get(id) as { text: string } | undefined;
        return f ? [`"${oneLine(f.text, 200)}"`] : [];
      }
      if (tool === 'docs.forget') {
        const d = this.host.db.prepare('SELECT title FROM saved_documents WHERE id=?').get(id) as
          { title: string } | undefined;
        return d ? [`"${oneLine(d.title)}"`] : [];
      }
      return [];
    });
    return named.length ? `About ${firstOf(named, 10, ', ')}.` : undefined;
  }

  /** Runs an action its ballot granted, its grant already used, and closes its sortie. `once`: another base's (B-552). */
  private runGranted(
    base: ActResult,
    { tool, args }: Proposal,
    agency?: AgencySnapshot,
    agenda?: unknown,
    once = false,
  ): ActResult {
    const { sortieId, actionId } = base;
    const options = { agency, agenda, deferRemote: true };
    if (once) {
      const outcome = this.runOnce(sortieId, actionId, tool, args, options);
      return outcome instanceof Promise ? { ...base, pending: outcome } : { ...base, ...outcome };
    }
    const outcome = this.run(sortieId, actionId, tool, args, options);
    if (outcome instanceof Promise)
      return {
        ...base,
        pending: outcome
          .then((o) => this.settleRun(sortieId, tool, o))
          .catch(() => {
            throw mayHaveRun(tool);
          }),
      };
    return { ...base, ...this.settleRun(sortieId, tool, outcome) };
  }

  /** Closes the sortie of an action that ran, unless the coordinator finishes it on another base (actions.finished). */
  private settleRun(sortieId: string, tool: string, outcome: RunOutcome): RunOutcome {
    if ('result' in outcome) {
      // F-121-T04: a part sent to the slicing base finishes in the coordinator (actions.finished), like an MCP call.
      // F-121-T05: the coordinator reads FPVBuddy and Blueprints next: outside data, as any MCP read.
      if (tool === 'fleet.print' && isPendingBlueprintPrint(outcome.result)) {
        this.host.ledger.intake(sortieId, 'mcp:fleet.print', 'tainted');
        return outcome;
      }
      if (tool === 'fleet.print' && isPendingRemotePrint(outcome.result)) return outcome;
      // F-087-T11: the coordinator asks the base with the printer, then finishes the action the same way.
      if (isPendingPrinterStatus(outcome.result)) return outcome;
    }
    this.settle(sortieId, 'error' in outcome ? 'failed' : 'done');
    return outcome;
  }

  /**
   * F-087-T16: the one physical action without an approval card (owner, 2026-12-22: "yes, pause without card, resume
   * with card"). It takes the owner's words, never a tool or arguments: they must say to pause the print and nothing
   * more, typed in this base's own chat or CLI (RuntimeChat.chat), or passed on by the main base in `prints.accept`
   * (`from`, over the authenticated Kaji line). It opens its own sortie, so nothing NERV read is in it. The gate still
   * votes and may refuse; its card is approved by those words (source owner-words) and is never sent to the owner.
   */
  async pausePrinter(ask: PauseAsk): Promise<PausedPrinter> {
    const { words, conversation, from, id } = ask;
    const refuse = (refused: RefusedCode): PausedPrinter => ({
      sortieId: '',
      actionId: '',
      outcome: 'reject',
      reason: `Nothing was sent (${refused}).`,
      refused,
    });
    if (printerCommand(words) !== 'pause') return refuse('words');
    if (from !== undefined ? !this.mayPassOnPause(from) : conversation?.startsWith('kaji:')) return refuse('peer');
    const { ledger } = this.host;
    const title = from ? `From ${from}: ${words}` : words;
    const sortieId = ledger.openSortie(MISATO_SOURCE, title, 'trusted');
    ledger.note(sortieId, 'misato.request', { text: words, ...(conversation ? { conversation } : {}) });
    const tool = 'printer.pause';
    const args = id ? { id } : {};
    const { actionId, ballot, approvalId } = ledger.propose(sortieId, { tool, args, stage: 'production' });
    const { grantId } = approvalId ? ledger.decide(approvalId, 'approve', 'owner-words') : { grantId: undefined };
    let ran: RunOutcome | undefined;
    if (ballot.outcome !== 'reject' && grantId) {
      ledger.authorize(grantId, tool, args);
      ran = await this.run(sortieId, actionId, tool, args, { deferRemote: true, ownerApproved: true });
    }
    // Its own chat finishes the sortie with the reply; one asked by the main base ends here.
    if (from) ledger.close(sortieId, ran && 'result' in ran ? 'done' : 'failed');
    return {
      sortieId,
      actionId,
      outcome: ran ? 'grant' : 'reject',
      reason: ballot.reason,
      ...(ran ?? { refused: 'rules' }),
    };
  }

  /**
   * F-087-T16: the one place a resume card is made. It takes no words and no arguments from its caller but the sortie:
   * the request recorded there must be the owner's own, whole "riprendi la stampa", typed on this base. The card's words
   * are NERV's fixed ones and the print's cleaned name; it lasts ten minutes. `remote`: the paused print as the base with
   * the printer reads it, which that base compares again before it resumes.
   */
  async resumePrinter(ask: { sortieId: string; remote?: { base: string; print: PausedPrint } }): Promise<ResumeAsked> {
    const { sortieId, remote } = ask;
    const { ledger, home, db } = this.host;
    const sortie = db.prepare('SELECT source,trust FROM sorties WHERE id=?').get(sortieId) as
      { source: string; trust: string } | undefined;
    const requests = ledger.events(sortieId).filter((e) => e.kind === 'misato.request');
    const own = requests.length === 1 ? (requests[0]!.payload as { text: string; conversation?: string }) : undefined;
    if (!own || printerCommand(own.text) !== 'resume') return { refused: 'words' };
    if (sortie?.source !== MISATO_SOURCE || sortie.trust !== 'trusted' || own.conversation?.startsWith('kaji:'))
      return { refused: 'peer' };
    const config = home ? readConfig(home) : undefined;
    const slicer = config?.prints?.printer ? undefined : config?.prints?.slicer;
    if (slicer && !remote) return { askBase: slicer };
    if (remote && remote.base !== slicer) return { refused: 'peer' };
    const reading = remote
      ? checkedReading({ state: 'PAUSE', print: remote.print })
      : home
        ? await readBasePrinter(home, this.host.store.printerConnect)
        : { state: 'NONE' };
    if (!reading?.print || (!remote && commandRefused('resume', reading))) return reading ? { reading } : {};
    const { name, id } = reading.print;
    const args = { print: name, id };
    const card = this.runActionCore(sortieId, {
      ...(remote
        ? { tool: 'kaji.run', args: { base: remote.base, tool: 'printer.resume', args } }
        : { tool: 'printer.resume', args }),
      stage: 'production',
      approvalTtlMs: RESUME_CARD_MS,
      askReason: resumeCardReason(name),
    });
    return { reading, card };
  }

  /**
   * F-216-T11: a coding job without an approval card (owner, 2026-12-23), on the owner's own press on the page or a
   * paired phone: only the server's /api/coding/press reaches it. It opens its own sortie, which nothing
   * NERV read has touched; the words of a job tried again may be Misato's or a queue's, so its page shows all of them
   * beside the press. The gate still votes and may refuse, and the job keeps every limit; its card is approved by the press (source
   * owner-press) and is never sent. The same press again answers with the run it started.
   */
  async pressJob(proposal: Proposal, press: string, from: JobPress['from']): Promise<JobPressed> {
    const { ledger, db } = this.host;
    if (!OWNER_PRESS.has(proposal.tool)) throw new Error('A press only starts a coding job.');
    const { tool, args } = proposal;
    const drain = activeDrain(db);
    const refused = drain ? new EvaDrainingError(drain).message : this.host.store.codingJobs?.refusal(args);
    // The press and its approval are written at once: a stop never leaves one without the other, and one approved but not
    // yet run is taken back at the next start (closeUnrunApprovals).
    const opened = transaction(db, () => {
      const before = db
        .prepare(
          "SELECT s.id FROM sorties s JOIN events e ON e.sortie_id=s.id WHERE s.source=? AND e.kind='owner.press' AND json_extract(e.payload,'$.press')=?",
        )
        .get(PRESS_SOURCE, press) as { id: string } | undefined;
      if (before) return { answer: this.pressed(before.id) };
      const what = String(args.stepId ?? args.jobId ?? 'a task in words');
      const sortieId = ledger.openSortie(PRESS_SOURCE, `${tool} ${what}`.slice(0, 500), 'trusted');
      ledger.note(sortieId, 'owner.press', { press, from });
      if (refused) return { answer: this.unstarted(sortieId, refused) };
      try {
        return transaction(db, () => {
          const { actionId, ballot, approvalId } = ledger.propose(sortieId, proposal);
          const { grantId } = approvalId ? ledger.decide(approvalId, 'approve', PRESS_SOURCE) : { grantId: undefined };
          if (ballot.outcome === 'reject' || !grantId) return { answer: this.unstarted(sortieId, ballot.reason) };
          return { sortieId, actionId, approvalId, grantId };
        });
      } catch (e) {
        // The ledger refused it (too long, or NERV is about to stop): the sortie does not stay open.
        return { answer: this.unstarted(sortieId, e instanceof Error ? e.message : String(e)) };
      }
    });
    if (opened.answer) return opened.answer;
    const { sortieId, actionId, approvalId, grantId } = opened;
    let ran: RunOutcome;
    try {
      ledger.authorize(grantId, tool, args);
      ran = await this.run(sortieId, actionId, tool, args, { ownerApproved: true, approvalId });
    } catch (e) {
      ran = { error: e instanceof Error ? e.message : String(e) };
    }
    if ('error' in ran) return this.unstarted(sortieId, ran.error);
    ledger.close(sortieId, 'done');
    return this.pressed(sortieId);
  }

  /** Ends a press that started nothing, and keeps why. */
  private unstarted(sortieId: string, reason: string): JobPressed {
    this.host.ledger.note(sortieId, 'owner.press_refused', { reason: redactOutput(reason) });
    this.host.ledger.close(sortieId, 'failed');
    return this.pressed(sortieId);
  }

  /** What a press came to, from the ledger. */
  private pressed(sortieId: string): JobPressed {
    const events = this.host.ledger.events(sortieId);
    const done = events.find((e) => e.kind === 'action.done')?.payload as
      { result?: { runId?: string; jobId?: string } } | undefined;
    const started = done?.result?.runId ?? done?.result?.jobId;
    if (started) return { sortieId, started };
    const refused = events.find((e) => e.kind === 'owner.press_refused')?.payload as { reason?: string } | undefined;
    return { sortieId, failure: pressFailure(refused?.reason ?? '') };
  }

  /** Only the main base, enrolled and named in this base's `prints.accept`, passes on the owner's pause. */
  private mayPassOnPause(from: string): boolean {
    const config = this.host.home ? readConfig(this.host.home) : undefined;
    if (!config?.prints?.accept?.includes(from)) return false;
    const registry = new Registry(this.host.db, config.kaji?.root);
    return registry.main() === from && registry.bases().some((b) => b.baseId === from && b.status === 'enrolled');
  }

  /** Executes an action; the caller has used its grant (ledger.authorize). */
  private run(
    sortieId: string,
    actionId: string,
    tool: string,
    args: Record<string, unknown>,
    options: RunOptions,
  ): RunOutcome | Promise<RunOutcome> {
    const { agency, agenda, ownerApproved = false, approvalId } = options;
    const deferRemote = options.deferRemote ?? (options.leavePrint === true && tool === 'fleet.print');
    const execT0 = performance.now();
    const failed = (e: unknown): RunOutcome => ({
      error: e instanceof Error ? e.message : 'Executor failed.',
      ...(e instanceof OutcomeUnknown ? { unknown: true } : {}),
      ...(e instanceof StartedElsewhere ? { elsewhere: true } : {}),
    });
    let raw: unknown;
    try {
      raw = execute(this.host.store, tool, args, {
        sortieId,
        tainted: this.host.ledger.trust(sortieId) === 'tainted',
        ...(agency ? { agency } : {}),
        ...(agenda ? { agenda } : {}),
        ...(ownerApproved ? { ownerApproved } : {}),
        ...(approvalId ? { approvalId } : {}),
        line: actionLine(this.host, { sortieId, actionId, tool, approvalId }, (outcome) => {
          try {
            this.ran(sortieId, actionId, tool, outcome, execT0, deferRemote);
          } catch (e) {
            console.error(`${tool} in ${sortieId}: its late result was not recorded: ${String(e)}`);
          }
        }),
      });
      const read: string[] = [];
      raw = markKept(tool, raw, (id) => keptOf(this.host.db, id, read));
      keepWith(this.host.ledger, sortieId, read);
    } catch (e) {
      return this.ran(sortieId, actionId, tool, failed(e), execT0, deferRemote);
    }
    // F-089-T06: an executor that answers later (the browser driver) is recorded in the ledger when it settles.
    // B-132: one that never answers ends as action.failed after its bound, so no sortie hangs on it.
    if (raw instanceof Promise) {
      const bound = this.host.store.executorTimeoutMs ?? lateExecutorMs(tool);
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, fail) => {
        timer = setTimeout(() => {
          fail(
            new OutcomeUnknown(
              `${tool} did not answer within ${Math.round(bound / 1000)} s: outcome unknown — it may still finish; check before retrying.`,
            ),
          );
        }, bound);
      });
      return Promise.race([raw, late])
        .then(
          (result: unknown) => this.ran(sortieId, actionId, tool, { result }, execT0, deferRemote),
          (e: unknown) => this.ran(sortieId, actionId, tool, failed(e), execT0, deferRemote),
        )
        .finally(() => clearTimeout(timer));
    }
    return this.ran(sortieId, actionId, tool, { result: raw }, execT0, deferRemote);
  }

  /** Records what an executor came to: trust intake for what it read, then the ledger's finished event. */
  private ran(
    sortieId: string,
    actionId: string,
    tool: string,
    ranOutcome: RunOutcome,
    execT0: number,
    deferRemote: boolean,
  ): RunOutcome {
    if (this.host.store.leftToNextStart(actionId)) return ranOutcome;
    if (this.host.ledger.waits(actionId)) this.host.ledger.dropFromLine(actionId);
    if ('elsewhere' in ranOutcome) return ranOutcome;
    let outcome = ranOutcome;
    const durationMs = Math.max(0, Math.round(performance.now() - execT0));
    // Review of F-172-T03: an alert that fails (the inbox write) never breaks the action it was raised in.
    try {
      if ('result' in outcome && OUTSIDE_READS.has(tool) && plantedInstruction(outcome.result))
        this.host.planted?.(`${tool} in ${sortieId}`);
    } catch (e) {
      console.error(`Attack alert failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    // B-163-T04: a tool the registry marks `outside` returns data from outside (a page, F-089-T06; screen text,
    // F-092-T05; mail and a sent message's read-back, F-086-T05): the sortie is tainted from here on.
    // B-413-T02: and so does its error (a server message, the page's control names, a window title).
    if (outsideReader(tool)) this.host.ledger.intake(sortieId, 'tool:' + tool, 'tainted');
    // Review of #1749: an error reaches the planner too, and one from GitHub can carry its text (gh's stderr, a branch).
    // B-436-T03: its sortie may have closed meanwhile (stopped, or its time was over).
    if ('error' in outcome && ERROR_FROM_GITHUB.has(tool)) this.host.ledger.taintLate(sortieId, 'tool:' + tool);
    // B-413-T01: one list (CONTENT_TRUST, src/executors.ts) for these rules and another base's answers.
    const judge = CONTENT_TRUST[tool];
    if ('result' in outcome && judge) {
      const { ledger } = this.host;
      const trust = judge(outcome.result, {
        sortie: (id) => ledger.trust(id),
        document: (id) => (ledger.documentText(id) === 'trusted' ? 'trusted' : 'tainted'),
      });
      // B-585: a result tainted only by the owner's own data is his own data here too.
      const outside = judge(outcome.result, {
        sortie: (id) => (ledger.outsideText(id).length ? 'tainted' : 'trusted'),
        document: (id) => (ledger.documentText(id) === 'outside' ? 'tainted' : 'trusted'),
      });
      this.host.ledger.intake(sortieId, (trust === outside ? 'tool:' : 'own:') + tool, trust);
    }
    if ('result' in outcome && tool === 'agency.status') this.host.ledger.intake(sortieId, 'tool:' + tool, 'trusted');
    if (tool === 'fleet.print' && 'result' in outcome && isPendingBlueprintPrint(outcome.result)) {
      if (deferRemote) return outcome;
      // F-121-T05: approved outside the coordinator, which alone reads FPVBuddy and Blueprints: nothing is sliced.
      outcome = {
        result: {
          handled: true,
          sliced: false,
          reply:
            'Approved after the request: nothing was printed. Start a new conversation and ask for the print there.',
        },
      };
    }
    if (tool === 'fleet.print' && 'result' in outcome && isPendingRemotePrint(outcome.result)) {
      if (deferRemote) return outcome;
      // Approved outside the coordinator, which alone sends the part: nothing is sent or half done.
      const { base, prepared } = outcome.result.remote;
      outcome = {
        result: finishPrintPart(
          prepared,
          new Error(
            `approved after the request; start a new conversation and ask for the print there to send it to ${base}.`,
          ),
        ),
      };
    }
    if ('result' in outcome && isPendingPrinterStatus(outcome.result)) {
      if (deferRemote) return outcome;
      // F-087-T16: a pause approved on a card has no coordinator waiting to ask the other base.
      outcome = { error: 'The printer is on another base: ask for the pause in chat. Nothing was sent.' };
    }
    this.host.ledger.finished(sortieId, actionId, tool, outcome, new Date(), durationMs);
    return outcome;
  }

  /**
   * F-257-T01: the action the failed sortie ended on, as it was proposed, or why it cannot be sent again; null for an
   * unknown sortie. `repeat`: true unless the action only reads. An executor's error never proves that nothing happened
   * (a mail can go before the connection breaks), so no error text clears it.
   */
  failedAction(sortieId: string): FailedAction | null {
    const { db } = this.host;
    const sortie = db.prepare('SELECT source,title,trust,status FROM sorties WHERE id=?').get(sortieId) as
      { source: string; title: string; trust: 'trusted' | 'tainted'; status: string } | undefined;
    if (!sortie) return null;
    checkSendAgain(sortie, [OWNER_SOURCE, MISATO_SOURCE]);
    const last = db
      .prepare(
        `SELECT e.kind,x.id,x.tool,x.args,(SELECT source FROM approvals WHERE action_id=x.id) AS source FROM events e JOIN actions x ON x.id=e.action_id
         WHERE e.sortie_id=? AND e.kind IN ('action.done','action.failed') ORDER BY e.sequence DESC LIMIT 1`,
      )
      .get(sortieId) as { kind: string; id: string; tool: string; args: string; source: string | null } | undefined;
    if (last?.kind !== 'action.failed') throw new Error('This sortie did not end on a failed action.');
    checkActionAgain(last.source, !mayAskQueue(last.tool, true));
    if (this.host.ledger.hidesSecret(last.id))
      throw new Error('This action held a secret, which NERV does not keep: ask for it again.');
    // The coordinator makes these calls itself: nothing would run after the new card's approval.
    if (!hasExecutor(last.tool)) throw new Error(`${last.tool} runs outside NERV: ask for it again in chat.`);
    // A retry counts while it waits, once it ran, and while its approval can still run it (NERV stopped in between);
    // one that was refused, rejected or expired never did anything.
    const newer = db
      .prepare(
        `SELECT 1 FROM events e JOIN sorties s ON s.id=e.sortie_id
         WHERE e.kind='sortie.retried' AND json_extract(e.payload,'$.of')=? AND (s.status='open' OR EXISTS(
           SELECT 1 FROM grants g JOIN actions x ON x.id=g.action_id WHERE x.sortie_id=s.id
           AND (g.used IS NOT NULL OR (g.revoked IS NULL AND g.expires>?))))`,
      )
      .get(sortieId, new Date().toISOString());
    if (newer) throw new Error('This sortie was already sent again: look at the newer attempt.');
    const link = db.prepare("SELECT payload FROM events WHERE sortie_id=? AND kind='sortie.retried'").get(sortieId) as
      { payload: string } | undefined;
    return {
      title: sortie.title,
      trust: sortie.trust,
      tool: last.tool,
      args: asProposed(last.tool, JSON.parse(last.args) as Record<string, unknown>),
      attempt: (link ? (JSON.parse(link.payload) as { attempt: number }).attempt : 1) + 1,
      repeat: builtinTools.find((t) => t.name === last.tool)?.effect !== 'read',
    };
  }

  /**
   * F-257-T01: sends `proposal` (the failed action after Store.prepareProposal) as a new sortie linked to `sortieId`,
   * in one transaction: a retry that cannot be proposed leaves nothing behind. It always waits on its own card, which
   * says that it is a repeat. The new sortie is the owner's, whoever planned the first, so it closes with its card.
   */
  retry(sortieId: string, proposal: Proposal): RetriedSortie {
    return transaction(this.host.db, () => {
      // Read again: another call may have sent it while this one was prepared.
      const { title, trust, tool, attempt, repeat } = this.failedAction(sortieId)!;
      const id = this.host.ledger.openSortie(OWNER_SOURCE, title, trust);
      this.host.ledger.retried(id, { of: sortieId, attempt, repeat });
      keepWith(this.host.ledger, id, [sortieId]);
      const known = repeat
        ? `NERV does not know whether ${tool} took effect the first time: check before you approve.`
        : `${tool} only reads, so the first try changed nothing.`;
      const { outcome, reason, approvalId } = this.runAction(id, {
        ...proposal,
        alwaysAsk: true,
        askReason: `Repeat: attempt ${attempt} of S-${sortieId.slice(0, 4).toUpperCase()}, which failed. ${known}`,
      });
      return { sortieId: id, attempt, repeat, outcome, reason, ...(approvalId ? { approvalId } : {}) };
    });
  }

  private settle(sortieId: string, status: 'done' | 'failed') {
    const sortie = this.host.db.prepare('SELECT source FROM sorties WHERE id=?').get(sortieId) as
      { source: string } | undefined;
    if (sortie?.source === OWNER_SOURCE) this.host.ledger.close(sortieId, status);
    // Proposals (Instrumentality; Marduk Institute pilots, B-026): the sortie is done once the owner has decided every
    // card, whatever the decisions: nothing resumes after them.
    if (
      (sortie?.source === 'instrumentality' || sortie?.source === 'marduk') &&
      !this.host.db
        .prepare(
          'SELECT 1 FROM approvals a JOIN actions x ON x.id=a.action_id WHERE x.sortie_id=? AND a.decision IS NULL',
        )
        .get(sortieId)
    )
      this.host.ledger.close(sortieId, 'done');
  }

  /**
   * Scheduler tick: stands down approvals past their TTL, then closes the sorties nothing will finish any more (B-026):
   * an owner action or a proposal whose every card is decided (an expired card included). Misato's sorties resume
   * instead. The first tick also closes those left open by an earlier version.
   */
  expire(now = new Date()): number {
    const n = this.host.ledger.expire(now);
    for (const pending of this.host.workerJobs.waitingApprovals())
      transaction(this.host.db, () => {
        // An already issued grant without a terminal receipt is uncertain, never proof that nothing ran.
        if (pending.decision === 'approve') {
          if (!this.runningLeases.has(pending.lease.id)) this.host.workerJobs.approvalLost(pending.lease);
          return;
        }
        let invalid = !!pending.decision;
        try {
          this.assertWorkerAuthority(pending.lease.owner, pending.lease.key, pending.lease.ownerKey);
          this.host.workerJobs.assertLease(pending.lease, now.getTime());
        } catch {
          invalid = true;
        }
        if (invalid) {
          if (!pending.decision) {
            if (pending.hasApproval) this.decideCore(pending.id, 'reject', 'worker-fence');
            this.host.workerJobs.persistApprovalDecision(pending.id, 'reject');
          }
          this.host.workerJobs.finish(pending.lease, {
            outcome: 'reject',
            error: 'Worker approval expired or its lease/authority ended; nothing ran.',
          });
        }
      });
    if (!this.settledOnce)
      // B-436-T03: an action an earlier run of NERV started and never finished: nobody waits for it any more.
      for (const { sortieId, actionId, tool } of this.host.ledger.running())
        if (!this.runningActions.has(actionId))
          transaction(this.host.db, () => {
            this.host.ledger.finished(
              sortieId,
              actionId,
              tool,
              { error: effectUnknown(tool, this.language()), unknown: true },
              now,
            );
            this.host.store.tellCutOffGrantPush(actionId);
          });
    if (n || !this.settledOnce) {
      this.settledOnce = true;
      const busy = this.host.ledger.busySorties();
      const stuck = this.host.db
        .prepare(
          `SELECT s.id,s.source FROM sorties s WHERE s.status='open' AND s.source IN (?,'instrumentality','marduk')
     AND EXISTS (SELECT 1 FROM approvals a JOIN actions x ON x.id=a.action_id WHERE x.sortie_id=s.id)
     AND NOT EXISTS (SELECT 1 FROM approvals a JOIN actions x ON x.id=a.action_id WHERE x.sortie_id=s.id AND a.decision IS NULL)
     AND (? OR NOT EXISTS (SELECT 1 FROM approvals a JOIN actions x ON x.id=a.action_id JOIN grants g ON g.action_id=x.id
       WHERE x.sortie_id=s.id AND a.decision='approve' AND g.used IS NULL AND g.revoked IS NULL))`,
        )
        // B-536-T02: a request whose approved action has not run stays open until the owner is told, by the main base.
        .all(OWNER_SOURCE, this.host.store.unrunSettled() ? 1 : 0) as { id: string; source: string }[];
      for (const s of stuck) {
        if (busy.has(s.id)) continue;
        // An owner action whose card expired or was refused did not happen; a proposal is settled whatever was decided.
        const ran = this.host.db.prepare("SELECT 1 FROM events WHERE sortie_id=? AND kind='action.done'").get(s.id);
        this.host.ledger.close(s.id, s.source === OWNER_SOURCE && !ran ? 'failed' : 'done', now);
      }
    }
    return n;
  }

  events(sortieId: string, after = 0, limit = 50) {
    return this.host.ledger.events(sortieId, after, limit);
  }

  openEventCursors() {
    return this.host.ledger.openEventCursors();
  }

  sorties(limit = 20, before?: string, q?: string) {
    return this.host.ledger.sorties(limit, before, q);
  }

  sortie(id: string) {
    const found = this.host.ledger.sortie(id);
    const again = () => this.failedAction(id);
    return found ? { ...found, story: { ...sortieStory(this.host.db, id), ...sendableAgain(again) } } : null;
  }

  closedSince(since: string) {
    return this.host.ledger.closedSince(since);
  }

  timingSummary(since: string) {
    return this.host.ledger.timingSummary(since);
  }

  /**
   * F-123: an MCP action the owner approved on a card. Nothing ran when the card was decided (the tools process is the
   * coordinator's): the coordinator asks here, uses the single-use grant the approval issued, and then makes the call.
   * Any other state (rejected, already used, expired, a NERV tool) refuses, so an approval runs a call at most once.
   */
  authorizeApproved(sortieId: string, actionId: string): { tool: string; args: Record<string, unknown> } {
    const row = this.host.db
      .prepare(
        "SELECT g.id AS grant_id,x.tool,x.args FROM actions x JOIN approvals a ON a.action_id=x.id JOIN grants g ON g.action_id=x.id WHERE x.id=? AND x.sortie_id=? AND a.decision='approve'",
      )
      .get(actionId, sortieId) as { grant_id: string; tool: string; args: string } | undefined;
    if (!row || hasExecutor(row.tool)) throw new Error('No approved MCP action with that ID.');
    const args = this.host.ledger.argsOf(actionId, row.args);
    this.host.ledger.authorize(row.grant_id, row.tool, args);
    this.host.ledger.intake(sortieId, 'mcp:' + row.tool, 'tainted');
    return { tool: row.tool, args };
  }

  /** F-021: what an external tool returned, recorded on its action like a built-in tool's result. */
  finishedExternal(
    sortieId: string,
    actionId: string,
    tool: string,
    outcome: { text: string } | { error: string; unknown?: true },
    durationMs?: number,
  ) {
    if (tool === 'fleet.print' && printEnded(this.host.db, sortieId, actionId)) return true;
    this.host.ledger.finished(
      sortieId,
      actionId,
      tool,
      'error' in outcome ? outcome : { result: { text: outcome.text } },
      new Date(),
      durationMs,
    );
    // F-121-T04 (review of #722): a part sliced on another base finishes here, so its owner action closes here too.
    if (tool === 'fleet.print' || tool === 'printer.status')
      this.settle(sortieId, 'error' in outcome ? 'failed' : 'done');
    return true;
  }

  unmatched(domain: string, since: string) {
    return this.host.ledger.unmatched(domain, since);
  }

  shadowVote(
    sortieId: string,
    actionId: string,
    vote: { seat: string; vote: 'approve' | 'reject' | 'abstain'; reason: string; confidence?: number },
  ) {
    this.host.ledger.shadowVote(sortieId, actionId, vote);
    return true;
  }

  explain(ref: string) {
    return this.host.ledger.explain(ref);
  }
}
