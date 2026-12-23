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
/** The cards that make the automatic update wait. F-249-T03: not one held for the morning. */
export const approvalsInTheWay = async (store: Pick<StoreApi, 'approvals'>, now = new Date()): Promise<number> =>
  (await allApprovals(store)).filter((a) => !(a.card.heldUntil && a.card.heldUntil > now.toISOString())).length;
/**
 * The runs that make the automatic update wait. F-249-T04: not an open one that only waits for held cards, and also a
 * closed one while an action of it may still run.
 */
export const runsInTheWay = async (store: Pick<StoreApi, 'sorties'>): Promise<number> =>
  (await store.sorties(50)).filter((s) => s.unsettled || (s.closed === null && !s.resting)).length;
