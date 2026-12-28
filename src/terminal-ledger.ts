/**
 * F-174-T02: the ledger's side of a terminal (docs/decisions/web-terminals.md, section 3). Opening one is the owner
 * action `terminal.open`: the signed-in owner's click is the approval, so its card is approved here and never sent. The
 * tool is in no list a model, pilot or job can read or propose from (`Ledger.knows` refuses it); this is the only way
 * to make one. Neither record holds what was typed or shown.
 * F-174-T72: `recordTerminalUnknown` notes an unknown terminal found on the host at join.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Ledger } from './ledger.ts';
import { transaction } from './sqlite-transaction.ts';
import { OWNER_SOURCE } from './store.ts';
import { endOpenTerminal } from './terminal-layout.ts';

export interface TerminalOpening {
  folder: string;
  label: string;
  device: string;
  /** F-174-T73: opened without the guard. */
  unguarded?: true;
}
export interface TerminalEnd {
  id: string;
  sortieId: string;
  folder: string;
  device: string;
  started: string;
  ended: string;
  /** null when the terminal host went away, so nobody read the shell's exit code. */
  exitCode: number | null;
  /** null when the terminal was lost with the host or the Mac, so nobody read its byte counts. */
  bytesIn: number | null;
  bytesOut: number | null;
  /** F-174-T29: primary checkouts whose `main` moved while it was open, to a commit `origin/main` does not have. */
  mainMoved?: string[];
}

/** F-174-T41: what the ledger keeps of two connected agent windows, on the sortie that opened window `id`. */
export interface TalkRecord {
  sortieId: string;
  what: 'connected' | 'more' | 'ended';
  id: string;
  other: string;
  at: string;
  messages: number;
  /** The signed-in page that pressed; missing for an end nobody pressed. */
  device?: string;
  /** `owner`: End was pressed; `closed`: one of the windows ended; `service`: NERV stopped. */
  why?: 'owner' | 'closed' | 'service';
}

/** F-174-T38: selected code pasted at an agent's prompt, on the sortie that opened window `window`; never its text. */
export interface SelectionRecord {
  sortieId: string;
  window: string;
  file: string;
  firstLine: number;
  lastLine: number;
  from: 'file' | 'changes' | 'compare';
  device: string;
}

/** Puts the opening through the gate and uses its grant; throws when the owner's rules refuse it. */
export function recordTerminalOpen(ledger: Ledger, { folder, label, device, unguarded }: TerminalOpening): string {
  const sortieId = ledger.openSortie(
    OWNER_SOURCE,
    `Terminal${unguarded ? ' without the guard' : ''}: ${label}`.slice(0, 200),
    'trusted',
  );
  const tool = 'terminal.open';
  const args = { folder, device, ...(unguarded && { unguarded }) };
  try {
    const { actionId, ballot, approvalId, grantId } = ledger.propose(sortieId, { tool, args, stage: 'production' });
    const grant = approvalId ? ledger.decide(approvalId, 'approve', 'owner-click').grantId : grantId;
    if (ballot.outcome === 'reject' || !grant) throw new Error(`The terminal was refused: ${ballot.reason}`);
    ledger.authorize(grant, tool, args);
    ledger.finished(sortieId, actionId, tool, { result: args });
    ledger.close(sortieId, 'done');
    return sortieId;
  } catch (e) {
    ledger.close(sortieId, 'failed');
    throw e;
  }
}

/** Adds the end to the sortie that opened the terminal, and marks it as ended in the same step (F-174-T72). */
export function recordTerminalClosed(
  store: { db: DatabaseSync; ledger: Ledger },
  { id, sortieId, ...end }: TerminalEnd,
): void {
  transaction(store.db, () => {
    store.ledger.note(sortieId, 'terminal.closed', end);
    endOpenTerminal(store.db, id);
  });
}

/** F-174-T72: records that the host held a terminal not opened by this base. */
export function recordTerminalUnknown(ledger: Ledger, info: { id: string; seenAt: string }): void {
  const sortieId = ledger.openSortie(OWNER_SOURCE, `Terminal: unknown (${info.id.slice(0, 8)})`, 'trusted');
  ledger.note(sortieId, 'terminal.unknown', info);
  ledger.close(sortieId, 'done');
}

/** The records that belong to no opening or end of a terminal. */
export function recordTerminalNote(
  ledger: Ledger,
  method: 'terminal.unknown' | 'terminal.talk' | 'terminal.selection',
  params: object,
): object {
  if (method === 'terminal.unknown') recordTerminalUnknown(ledger, params as { id: string; seenAt: string });
  else {
    const { sortieId, ...note } = params as TalkRecord | SelectionRecord;
    ledger.note(sortieId, method, note as Omit<TalkRecord, 'sortieId'> & Omit<SelectionRecord, 'sortieId'>);
  }
  return {};
}
