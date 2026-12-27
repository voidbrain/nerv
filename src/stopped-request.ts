/**
 * F-130-T51: what a request that was stopped before its answer had already done. The owner took its words back, or they
 * were misheard, so the next question reads only the tool, the kind and the ID of what was made: never a word of it.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Tool } from './policy.ts';
import { NOT_TAKEN_BACK } from './ledger-approvals.ts';

/** One `misato.request` of a conversation. */
type Asked = { sequence: number; sortie_id: string };
type EffectOf = (tool: string) => string | undefined;
type Result = Record<string, unknown>;
const each = (kind: string, list: unknown) =>
  Array.isArray(list) ? list.map((x) => [kind, typeof x === 'string' ? x : (x as Result | null)?.id]) : [];

/** Stands where the words would be, when no exchange is left. */
export const STOPPED = '(stopped)';

/** The most actions of stopped requests one exchange carries, the newest. */
const TOLD = 5;

/** Per tool, the kind and ID of each thing it changed; none when it changed nothing. */
const MADE: Readonly<Record<string, (result: Result) => unknown[][]>> = {
  'reminders.add': (r) => (r.existing ? [] : [['reminder', r.id]]),
  'reminders.update': (r) => [['reminder', r.id]],
  'reminders.cancel': (r) => each('reminder', r.cancelled),
  'reminders.restore': (r) => each('reminder', r.restored),
  'memory.remember': (r) => [['fact', r.id]],
  'memory.edit': (r) => [['fact', r.id]],
  'memory.forget': (r) => (r.forgotten ? [['fact', undefined]] : []),
  'memory.forget_episode': (r) => [['episode', r.id]],
  'memory.restore_episode': (r) => [['episode', r.id]],
  'docs.save': (r) => [['document', r.id]],
  'docs.edit': (r) => [['document', r.id]],
  'docs.forget': (r) => (r.forgotten ? [['document', undefined]] : []),
  'lists.add_items': (r) => each('list item', r.added),
  'lists.set_done': (r) => each('list item', [r.item]),
  'lists.remove_item': (r) => each('list item', [r.removed]),
  'batteries.chat': (r) => (r.status === 'registered' || r.status === 'updated' ? [['battery', undefined]] : []),
  // Only its text says whether it changed something.
  'fleet.chat': () => [],
  'fleet.print': (r) => (r.sliced === true ? [['print file', undefined]] : []),
  'gmail.draft': (r) => [['draft', r.id]],
  'gmail.send': (r) => [['message', r.id]],
  'coding.start_job': (r) => [['coding job', r.jobId]],
  'coding.stop_job': (r) =>
    (Array.isArray(r.stopping) && r.stopping.length) || r.goesOn === false ? [['coding job', r.jobId]] : [],
  'coding.followup_job': (r) => [['coding job', r.jobId]],
};
const NOTHING_CHANGED = ['handled', 'changed', 'stopped', 'ok'];

function made(tool: string, result: unknown): string[] {
  const r = (result && typeof result === 'object' ? result : {}) as Result;
  if (NOTHING_CHANGED.some((flag) => r[flag] === false)) return [];
  return (MADE[tool]?.(r) ?? [[tool, undefined]]).map(([kind, id]) => {
    const known = typeof id === 'string' && /^[\w:-]{1,80}$/.test(id);
    return `in a request the owner stopped: ${tool} → ${known ? `${String(kind)} ${id}` : 'ran, no ID known'}`;
  });
}

/** The newest stopped requests of a conversation that changed something, oldest first. */
function stoppedRequests(db: DatabaseSync, key: string, since: string, effect: EffectOf, limit = 3) {
  const rows = db
    .prepare(
      `SELECT sequence,sortie_id FROM events WHERE kind='misato.request' AND created>?
       AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.conversation') END=? AND NOT (${NOT_TAKEN_BACK}) ORDER BY sequence DESC LIMIT 20`,
    )
    .all(since, key) as Asked[];
  const done = db.prepare("SELECT payload FROM events WHERE sortie_id=? AND kind='action.done' ORDER BY sequence");
  const left: { sequence: number; source: string; actions: string[] }[] = [];
  for (const { sequence, sortie_id } of rows) {
    const actions = (done.all(sortie_id) as { payload: string }[])
      .map((e) => JSON.parse(e.payload) as { tool: string; result: unknown })
      .filter((e) => (effect(e.tool) ?? 'read') !== 'read')
      .flatMap((e) => made(e.tool, e.result));
    if (actions.length) left.push({ sequence, source: sortie_id, actions });
    if (left.length === limit) break;
  }
  return left.reverse();
}

/**
 * The exchanges of `asked` (oldest first), each with what the requests stopped after it had done (those before the first
 * go to the first), so that they take no exchange's place. With no exchange they are one of their own. `tools`: those
 * known now; one that is not known, or only reads, is left out. They come first: Misato reads the first ten actions of an
 * exchange (`fillLcl`), and `TOLD` leaves some of those to the exchange itself.
 */
export function withStopped<T extends { request: string; source?: string; actions?: string[] }, R extends Asked>(
  db: DatabaseSync,
  key: string,
  since: string,
  tools: readonly ReadonlyMap<string, Tool>[],
  asked: readonly R[],
  exchange: (row: R) => T,
): (T | { request: string; source: string; actions: string[] })[] {
  const stopped = stoppedRequests(db, key, since, (tool) => tools.find((known) => known.has(tool))?.get(tool)?.effect);
  const now = (actions: string[]) => actions.map((action) => `I${action.slice(1)}`);
  if (!asked.length && stopped.length) {
    const actions = now(stopped.flatMap((s) => s.actions)).slice(-TOLD);
    return [{ request: STOPPED, source: stopped.at(-1)!.source, actions }];
  }
  return asked.map((row, i) => {
    const out = exchange(row);
    const until = asked[i + 1]?.sequence ?? Infinity;
    const earlier = i ? [] : stopped.filter((s) => s.sequence < row.sequence).flatMap((s) => s.actions);
    const later = stopped.filter((s) => s.sequence > row.sequence && s.sequence < until).flatMap((s) => s.actions);
    const actions = [...now(earlier), ...later.map((action) => `Later, ${action}`)].slice(-TOLD);
    return actions.length ? { ...out, actions: [...actions, ...(out.actions ?? [])] } : out;
  });
}
