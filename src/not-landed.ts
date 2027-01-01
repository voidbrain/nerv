/**
 * F-191-T30: the pull requests NERV does not try to land again on the same head, and who has each now. The batch that
 * made one may be closed, so the River shows them on their repository's lander card. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';

export interface NotLanded {
  repo: string;
  pr: number;
  /** The project keeper repairs it, its author has a day for it, or the keeper asked the owner. */
  who: 'keeper' | 'author' | 'owner';
}

const has = (db: DatabaseSync, table: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);

/** From the repairs the lander keeps (src/landing-rounds.ts) and the keeper's answers; none before the tables. */
export function notLanded(db: DatabaseSync | null): NotLanded[] {
  if (!db || !has(db, 'landing_repairs')) return [];
  const asked = has(db, 'keeper_outcomes')
    ? "EXISTS(SELECT 1 FROM keeper_outcomes o WHERE o.project=r.repo AND o.kind='idle-prs' AND o.subject='#'||r.pr AND o.outcome='owner' AND o.cleared IS NULL)"
    : '0';
  const rows = db
    .prepare(
      `SELECT repo, pr, owner, ${asked} AS asked FROM landing_repairs r WHERE why LIKE 'did not land%' ORDER BY repo, pr`,
    )
    .all() as { repo: string; pr: number; owner: string | null; asked: number }[];
  return rows.map(({ repo, pr, owner, asked }) => ({ repo, pr, who: asked ? 'owner' : owner ? 'keeper' : 'author' }));
}

/** The address of the step that opened a pull request, on the page the owner's phone opens; null when either is unknown. */
export function stepPage(db: DatabaseSync, phone: string | undefined, repo: string, pr: number): string | null {
  if (!phone || !has(db, 'queue_steps')) return null;
  const row = db
    .prepare("SELECT step FROM queue_steps WHERE pr=? AND substr(step, 1, length(?) + 1)=?||':' ORDER BY updated DESC")
    .get(pr, repo, repo) as { step: string } | undefined;
  return row ? `${phone}/workshop?step=${encodeURIComponent(row.step)}` : null;
}

/** What the owner is told when automatic landing stops asking for a head. `tries` null: one landing sent it back. */
export function gaveUpWords(
  { repo, pr }: { repo: string; pr: number },
  tries: number | null,
  why: string,
  page: string | null,
  language: 'en' | 'it',
): string {
  const it = language === 'it';
  const at = page ? `: ${page}` : '.';
  const see = page ? (it ? ` Il suo passo: ${page}` : ` Its step: ${page}`) : '';
  if (tries === null)
    return it
      ? `${repo}#${pr} non è entrata: ${why} durante l'integrazione. Torna a essere riparata, e NERV la riprova quando cambia. Per ora non devi fare niente.${see}`
      : `${repo}#${pr} did not land: ${why} in its landing. It goes back to be repaired, and NERV tries it again once it changes. Nothing for you to do now.${see}`;
  return it
    ? `NERV smette di provare a integrare ${repo}#${pr}: ${tries} tentativi non riusciti (${why}). Per riprovare, premi Integra nel suo passo${at}`
    : `NERV stops trying to land ${repo}#${pr}: ${tries} tries did not land it (${why}). To try again, press Land in its step${at}`;
}
