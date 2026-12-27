/** F-130-T51: what a request that was stopped before its answer leaves for the conversation: only what it had done. */
import { NOT_TAKEN_BACK } from './ledger-approvals.ts';

/** Stands where the owner's words would be: he took them back, or they were misheard. */
const STOPPED_REQUEST =
  '(The owner stopped this request before an answer. His words are not kept; the actions had already run.)';

/**
 * For a query over `events`: requests that were answered or still go on, and stopped ones with an action that ran and
 * changed something. Its one parameter is the JSON list of the tools that only read.
 */
export const KEPT = `(${NOT_TAKEN_BACK} OR EXISTS (SELECT 1 FROM events d WHERE d.sortie_id=events.sortie_id AND d.kind='action.done'
  AND json_extract(d.payload,'$.tool') NOT IN (SELECT value FROM json_each(?))))`;

/** A request of `KEPT`'s query; `kept` is 0 for a stopped one. */
export type Asked = Record<'sortie_id' | 'payload', string> & Record<'kept', number>;

/** Whether a secret is hidden in a request, its reply or what it did. */
export const HIDDEN_WORDS =
  "SELECT 1 FROM events WHERE sortie_id=? AND kind IN ('misato.request','misato.reply','action.done') AND json_extract(payload,'$.hidden')=1 LIMIT 1";

/** Of a stopped request: its actions that changed something, each `<tool> → <what it returned>`, and no word of his. */
export function onlyWhatRan<T extends { source?: string; tainted?: boolean; actions?: string[] }>(
  exchange: T,
  reads: readonly string[],
): { request: string; source?: string; tainted?: boolean; actions?: string[] } {
  const { source, tainted, actions = [] } = exchange;
  return {
    ...(source !== undefined ? { source } : {}),
    ...(tainted !== undefined ? { tainted } : {}),
    request: STOPPED_REQUEST,
    actions: actions.filter((action) => !reads.includes(action.split(' → ', 1)[0]!)),
  };
}
