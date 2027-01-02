/**
 * B-585-T08: a print the owner approves on its card. The nervous process uses the approval once and leaves the print
 * open; the coordinator reads the part from FPVBuddy and Blueprints and slices it, here or on the slicing base, exactly
 * as for a granted one (RuntimeApprovals.finishPrint), and only then does the request go on. When NERV stops in between,
 * the next start closes the action as "NERV does not know" (StoreSorties.expire): nothing is sliced twice.
 */
import { RpcFault } from './rpc.ts';
import { lateAnswer } from './late-decision.ts';
import type { DatabaseSync } from 'node:sqlite';
import { isPendingBlueprintPrint, type PendingBlueprintPrint } from './blueprint-print.ts';
import { argsHash } from './ledger.ts';
import type { Step } from './misato.ts';
import { isPendingRemotePrint, type PendingRemotePrint } from './print-job.ts';

/** `leavePrint`: the coordinator decides this card, and finishes a print it approves. */
export interface DecideOptions {
  useSuggestedFix?: boolean;
  leavePrint?: boolean;
}

export type LeftPrint = { remote: PendingRemotePrint } | { blueprint: PendingBlueprintPrint };

/** What a fleet.print leaves for the coordinator to do. */
export function leftPrint(result: unknown): LeftPrint | undefined {
  if (isPendingRemotePrint(result)) return { remote: result.remote };
  return isPendingBlueprintPrint(result) ? { blueprint: result.blueprint } : undefined;
}

/** What a decision answers; `left` names the approved print that waits for the coordinator. */
export interface DecidedPrint {
  decision: string;
  result?: unknown;
  error?: string;
  left?: { sortieId: string; actionId: string };
}

/** In the nervous process: names the action of an approved print it left open. */
export function nameLeft(db: DatabaseSync, approvalId: string, decided: DecidedPrint): DecidedPrint {
  const left = db
    .prepare(
      "SELECT x.sortie_id AS sortieId,x.id AS actionId FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=? AND x.tool='fleet.print'",
    )
    .get(approvalId) as { sortieId: string; actionId: string } | undefined;
  return left && leftPrint(decided.result) ? { ...decided, left: { ...left } } : decided;
}

/** The end of this print is in the ledger: the coordinator writes it again when no answer came. */
export const printEnded = (db: DatabaseSync, sortieId: string, actionId: string): boolean =>
  !!db.prepare("SELECT 1 FROM events WHERE sortie_id=? AND action_id=? AND kind='action.done'").get(sortieId, actionId);

/**
 * In the coordinator: prepares the print and writes its end, whatever it is, so its request never waits for a print
 * that nobody makes. The write is tried again for a few seconds, as when the nervous process is starting again.
 */
export async function finishLeftPrint(
  nervous: { call(method: string, params: Record<string, unknown>): Promise<unknown> },
  { left, ...decided }: DecidedPrint,
  prepare: (print: LeftPrint) => Promise<unknown>,
  waitMs = 1000,
): Promise<Omit<DecidedPrint, 'left'>> {
  const print = left && leftPrint(decided.result);
  if (!left || !print) return decided;
  const t0 = performance.now();
  const result = await prepare(print).catch((e: unknown) => ({
    handled: true,
    sliced: false,
    reply: `Nothing was sliced: ${e instanceof Error ? e.message.slice(0, 300) : 'it failed'}`,
  }));
  const end = {
    ...left,
    tool: 'fleet.print',
    durationMs: Math.max(0, Math.round(performance.now() - t0)),
    text: JSON.stringify(result).slice(0, 8000),
  };
  for (let n = 1; ; n++)
    try {
      await nervous.call('actions.finished', end);
      break;
    } catch (e) {
      if (n === 4) {
        console.error(`The end of an approved print was not recorded: ${String(e)}`);
        break;
      }
      await new Promise((done) => setTimeout(done, waitMs * n * n));
    }
  return { ...decided, result };
}

/** The end of such a print as its request reads it: the ledger keeps the coordinator's answer as text. */
export function printEnd(tool: string, result: unknown): unknown {
  const text = tool === 'fleet.print' ? (result as { text?: unknown } | null | undefined)?.text : undefined;
  if (typeof text !== 'string') return result;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return result;
  }
}

/**
 * The proposal repeats a step that ran: the same arguments, or another print once the request's own words are sliced (in
 * the live request of 2026-12-28 Misato asked for a second card).
 */
export const repeats = (step: Step, tool: string, args: Record<string, unknown>, request: string): boolean =>
  step.tool === tool &&
  step.outcome === 'grant' &&
  !step.error &&
  (argsHash(step.args ?? {}) === argsHash(args) || (step.args?.phrase === request && slicedReply(step) !== undefined));

/** What a print that was sliced says of itself. */
export function slicedReply({ tool, result }: Step): string | undefined {
  const { sliced, reply } = (tool === 'fleet.print' && result ? result : {}) as { sliced?: unknown; reply?: unknown };
  return sliced === true && typeof reply === 'string' ? reply : undefined;
}

/** Finishes the print a decision left (B-585-T08), also when its answer comes late. */
export async function finishDecided(
  nervous: Parameters<typeof finishLeftPrint>[0],
  decided: Promise<unknown>,
  print: Parameters<typeof finishLeftPrint>[2],
) {
  const finish = (v: unknown) => finishLeftPrint(nervous, v as DecidedPrint, print);
  const answer = await decided.catch((e: unknown) => {
    const late = lateAnswer(e)?.then(finish);
    if (!late) throw e;
    // Whoever waits for `late` hears its error; this only keeps it from ending the process when nobody does.
    late.catch(() => {});
    throw new RpcFault((e as RpcFault).code, (e as RpcFault).message, late);
  });
  return finish(answer);
}
