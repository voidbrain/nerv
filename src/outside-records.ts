/** B-585: what the database says of where a recalled summary or a saved document comes from. Ledger.outsideText follows it. */
import type { DatabaseSync } from 'node:sqlite';
import { NOT_TAKEN_BACK } from './ledger-approvals.ts';

export function requestsBetween(db: DatabaseSync, since: string, until: string, limit = 200) {
  return db
    .prepare(
      `SELECT sortie_id,payload FROM events WHERE kind='misato.request' AND sortie_id NOT IN (SELECT id FROM sorties WHERE source='hyuga') AND created>=? AND created<? AND ${NOT_TAKEN_BACK} ORDER BY sequence LIMIT ?`,
    )
    .all(since, until, limit) as { sortie_id: string; payload: string }[];
}

/**
 * B-585-T05: a recalled summary and the requests it was written from; undefined for a fact. One stored without them (an
 * older version) goes by the requests of its period; when some are gone, by one nobody can find, which counts as outside.
 */
export function summarized(db: DatabaseSync, id: string): { until?: string; requests: string[] } | undefined {
  const e = db.prepare('SELECT since,until,exchanges,requests FROM episodes WHERE id=?').get(id) as
    { since: string; until: string; exchanges: number; requests: string | null } | undefined;
  // Until B-585-T07 the prune deleted old summaries, never a fact: what is neither was one, and nobody can say of what.
  if (!e) return db.prepare('SELECT 1 FROM facts WHERE id=?').get(id) ? undefined : { requests: [''] };
  const requests = e.requests
    ? (JSON.parse(e.requests) as string[])
    : requestsBetween(db, e.since, e.until).map((r) => r.sortie_id);
  return { until: e.until, requests: requests.length === e.exchanges ? requests : [...requests, ''] };
}

/**
 * A saved document and every request that wrote into it: the untrusted one it is marked with, and each whose edit was
 * let through (its grant was used), so that no later edit can hide an earlier source. `unknown`: marked with none.
 */
export function savedDocument(db: DatabaseSync, id: string) {
  const d = db.prepare('SELECT title,tainted,sortie_id FROM saved_documents WHERE id=?').get(id) as
    { title: string; tainted: number; sortie_id: string | null } | undefined;
  if (!d) return undefined;
  const edits = db
    .prepare(
      "SELECT DISTINCT a.sortie_id FROM actions a JOIN grants g ON g.action_id=a.id WHERE a.tool='docs.edit' AND g.used IS NOT NULL AND json_extract(a.args,'$.id')=?",
    )
    .all(id) as { sortie_id: string }[];
  const requests = edits.map((e) => e.sortie_id);
  if (d.tainted && d.sortie_id) requests.push(d.sortie_id);
  return { title: d.title, tainted: d.tainted === 1, requests, unknown: d.tainted === 1 && !d.sortie_id };
}
