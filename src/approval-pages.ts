import type { Approval } from './ledger.ts';
import type { StoreApi } from './runtime-api.ts';

/** Five of the largest cards fit one answer between NERV's processes (64 KB); a night can leave many. */
const PAGE = 5;
/** F-249-T03: every card that waits, read in small pages. */
export async function allApprovals(store: Pick<StoreApi, 'approvals'>): Promise<Approval[]> {
  const all = new Map<string, Approval>();
  for (let offset = 0; ; offset += PAGE) {
    const page = await store.approvals(PAGE, offset);
    for (const a of page) all.set(a.id, a);
    if (page.length < PAGE) return [...all.values()];
  }
}
/**
 * What makes the automatic update wait. F-249-T03: not a card held for the morning, nor a run that only waits for such
 * cards: nobody is asked before then, and both are the same after a restart.
 */
export const approvalsInTheWay = async (store: Pick<StoreApi, 'approvals'>, now = new Date()): Promise<number> =>
  (await allApprovals(store)).filter((a) => !(a.card.heldUntil && a.card.heldUntil > now.toISOString())).length;
export const runsInTheWay = async (store: Pick<StoreApi, 'sorties'>): Promise<number> =>
  (await store.sorties(50)).filter((s) => s.closed === null && !s.resting).length;
