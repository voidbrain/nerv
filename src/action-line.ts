import type { DatabaseSync } from 'node:sqlite';
import type { ActionLine } from './late-action.ts';
import type { Ledger } from './ledger.ts';
import type { Store } from './store.ts';

/** B-436-T12: another process of NERV started the action meanwhile, and records what it comes to: here nothing is. */
export class StartedElsewhere extends Error {
  constructor(tool: string) {
    super(`${tool}: another process of NERV started it, and its result is in its request. Nothing was sent from here.`);
  }
}

/** B-436-T03: how an approved action that waits before it starts uses its approval (`ActionLine`). */
export function actionLine(
  { db, ledger, store }: { readonly db: DatabaseSync; readonly ledger: Ledger; readonly store: Store },
  action: { sortieId: string; actionId: string; tool: string; approvalId?: string },
  late: ActionLine['late'],
): ActionLine {
  const { sortieId, actionId, tool, approvalId } = action;
  const allowed = () => !store.stopping() && store.queueGrantHolds(approvalId);
  return {
    wait: (ms) => ledger.waitInLine(actionId, ms),
    leave() {
      if (!allowed()) return false;
      if (ledger.leaveLine(actionId)) return true;
      if (db.prepare('SELECT 1 FROM grants WHERE action_id=? AND used IS NOT NULL').get(actionId))
        throw new StartedElsewhere(tool);
      return false;
    },
    holds: () => allowed() && !db.prepare("SELECT 1 FROM sorties WHERE id=? AND status='revoked'").get(sortieId),
    late,
  };
}
