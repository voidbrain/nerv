/**
 * F-174-T02: the ledger's side of a terminal (docs/decisions/web-terminals.md, section 3). Opening one is the owner
 * action `terminal.open`: the signed-in owner's click is the approval, so its card is approved here and never sent. The
 * tool is in no list a model, pilot or job can read or propose from (`Ledger.knows` refuses it); this is the only way
 * to make one. Neither record holds what was typed or shown.
 */
import type { Ledger } from './ledger.ts';
import { OWNER_SOURCE } from './store.ts';

export interface TerminalOpening {
  folder: string;
  label: string;
  device: string;
}
export interface TerminalEnd {
  sortieId: string;
  folder: string;
  device: string;
  started: string;
  ended: string;
  /** null when the terminal host went away, so nobody read the shell's exit code. */
  exitCode: number | null;
  bytesIn: number;
  bytesOut: number;
  /** F-174-T29: primary checkouts whose `main` moved while it was open, to a commit `origin/main` does not have. */
  mainMoved?: string[];
}

/** Puts the opening through the gate and uses its grant; throws when the owner's rules refuse it. */
export function recordTerminalOpen(ledger: Ledger, { folder, label, device }: TerminalOpening): string {
  const sortieId = ledger.openSortie(OWNER_SOURCE, `Terminal: ${label}`.slice(0, 200), 'trusted');
  const tool = 'terminal.open';
  const args = { folder, device };
  try {
    const { actionId, ballot, approvalId, grantId } = ledger.propose(sortieId, { tool, args, stage: 'production' });
    const grant = approvalId ? ledger.decide(approvalId, 'approve', 'owner-click').grantId : grantId;
    if (ballot.outcome === 'reject' || !grant) throw new Error(`The terminal was refused: ${ballot.reason}`);
    ledger.authorize(grant, tool, args);
    ledger.finished(sortieId, actionId, tool, { result: { folder, device } });
    ledger.close(sortieId, 'done');
    return sortieId;
  } catch (e) {
    ledger.close(sortieId, 'failed');
    throw e;
  }
}

/** Adds the end to the sortie that opened the terminal. */
export function recordTerminalClosed(ledger: Ledger, { sortieId, ...end }: TerminalEnd): void {
  ledger.note(sortieId, 'terminal.closed', end);
}
