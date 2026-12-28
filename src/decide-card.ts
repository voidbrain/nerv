import { nameLeft } from './approved-print.ts';
import { settledOutcome, type Store } from './store.ts';

/** `approvals.decide` for the coordinator, which finishes the print it approves (B-585-T08). */
export async function decideCard(store: Store, params: Record<string, unknown>) {
  const id = params.id as string;
  const decided = store.decide(id, params.decision as 'approve' | 'reject' | 'edit', params.source as string, {
    leavePrint: true,
    ...(params.useSuggestedFix === true ? { useSuggestedFix: true } : {}),
    ...(typeof params.version === 'string' ? { version: params.version } : {}),
  });
  return nameLeft(store.db, id, await settledOutcome(decided));
}
