/**
 * B-640-T01: what a queue's step waits for once its job ended and the step is still open. A job that asked for an npm
 * package did not forget its step: its package waits for the owner's card, NERV is installing it, the job goes on with
 * it, or NERV could not add it and nothing the owner presses on the queue would help. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { repoJobs } from './job-neighbours.ts';
import type { InstallOutcome } from './package-install.ts';
import type { PackageRequest } from './package-request.ts';
import type { QueueJob } from './queue-grants.ts';
import { toVerify } from './step-state.ts';
import type { QueueCause } from './queue-idle.ts';

/** An approved card with no result yet installs for this long at most; then nobody knows (npm's own limit is 10 min). */
const INSTALL_MS = 30 * 60_000;
/** The approval came after NERV restarted: the request was kept in memory only (`CodingJobs.approvePackage`). */
const REQUEST_GONE = 'Nothing is waiting for ';

/** NERV opens a job's pull request some seconds after its end: for this long each pass looks for it again. */
const PR_LATE_MS = 10 * 60_000;
export const justEnded = (ended: string | null, now: Date): boolean =>
  ended !== null && now.getTime() - Date.parse(ended) < PR_LATE_MS;

/** The job's pull request that counts: the index may not know a new one yet; what it does know (closed, merged) counts. */
export function livePr(
  own: readonly number[],
  known: readonly { number: number; state: string | null }[] | undefined,
): number | undefined {
  const state = new Map(known?.map((p) => [p.number, p.state]));
  const live = own.filter((n) => ['open', 'merged'].includes(state.get(n) ?? 'open'));
  return live.find((n) => state.get(n) === 'merged') ?? live[0];
}

/**
 * B-666: a job that ended without its step and whose pull request did not come in time: `again` when the step was opened
 * again since, `over` when nothing happened to it; null while there is still time, or for any other job.
 */
export function lateEnd(
  last: { state: string; ended: string | null },
  updated: string | null,
  now: Date,
): 'again' | 'over' | null {
  if (last.state !== 'ended' || !last.ended || justEnded(last.ended, now)) return null;
  return last.ended < (updated ?? '') ? 'again' : 'over';
}

/** Whether such a step is left out: the graph knows it, and it does not wait for its look (F-185-T52). */
export function toLeave(step: string, nodes: readonly { id: string; state: string; status?: string }[]): boolean {
  const node = nodes.find((n) => n.id === step);
  return !!node && !toVerify(node);
}

/** The supervisor's own words for a job that did not report its step. */
export const endedWords = {
  en: {
    tried:
      'job ended, step still open: NERV waits 10 minutes for its pull request, then leaves the step out and goes on; no session is started for it',
    look: (steps: string) => `${steps} is implemented: needs a look at the running NERV`,
    unreported: (letter: string, step: string) =>
      `${letter}: the job on ${step} ended without reporting its step: it is still open. NERV waits 10 minutes for its pull request, then leaves the step out and goes on; no session is started for it.`,
    letGo: (job: string) =>
      `job ended, step still open. NERV leaves the step out and goes on; it comes back when its record or its pull request changes; nothing for you to press (coding/${job})`,
    fromPr: (letter: string, step: string, pr: number) =>
      `${letter}: the job on ${step} ended without reporting; marked done from its PR #${pr}.`,
  },
  it: {
    tried:
      'job finito, passo ancora aperto: NERV aspetta 10 minuti la sua pull request, poi lascia fuori il passo e va avanti; nessuna sessione parte per lui',
    look: (steps: string) => `${steps} è implementato: serve uno sguardo a NERV in esecuzione`,
    unreported: (letter: string, step: string) =>
      `${letter}: il job su ${step} è finito senza riportare il suo passo: è ancora aperto. NERV aspetta 10 minuti la sua pull request, poi lascia fuori il passo e va avanti; nessuna sessione parte per lui.`,
    letGo: (job: string) =>
      `job finito, passo ancora aperto. NERV lascia fuori il passo e va avanti; torna quando cambia il suo record o la sua pull request; tu non devi premere nulla (coding/${job})`,
    fromPr: (letter: string, step: string, pr: number) =>
      `${letter}: il job su ${step} è finito senza riportare; segnato fatto dalla sua PR #${pr}.`,
  },
};

const WORDS = {
  en: {
    missing: (what: string, job: string) =>
      `a package is missing: ${what}. NERV leaves the step out; a coding session outside the queue adds it; nothing for you to press (coding/${job})`,
    card: (step: string, id: string) => `${step} asks for ${id}: waits for your yes or no on its card`,
    refused: (step: string, id: string) => `you refused ${id} for ${step}: skip the step or start it again`,
    unanswered: (step: string, id: string) =>
      `${id} for ${step} got no answer in time: start the step again, and it asks again, or skip it`,
    installing: (step: string, id: string) => `NERV is installing ${id} for ${step}`,
    goesOn: (step: string) => `the job on ${step} started again and goes on`,
  },
  it: {
    missing: (what: string, job: string) =>
      `manca un pacchetto: ${what}. NERV lascia fuori il passo; lo aggiunge una sessione di lavoro fuori dalla coda; tu non devi premere nulla (coding/${job})`,
    card: (step: string, id: string) => `${step} chiede ${id}: aspetta il tuo sì o no sulla sua scheda`,
    refused: (step: string, id: string) => `hai rifiutato ${id} per ${step}: salta il passo o riavvialo`,
    unanswered: (step: string, id: string) =>
      `${id} per ${step} non ha avuto risposta in tempo: riavvia il passo, e lo chiede di nuovo, oppure saltalo`,
    installing: (step: string, id: string) => `NERV sta installando ${id} per ${step}`,
    goesOn: (step: string) => `il job su ${step} è ripartito e continua`,
  },
};

/** Why NERV did not add the package that a job asked for, for its queue row; null when it asked for none, or may go on. */
export function packageMissing(
  asked: PackageRequest | { error: string } | undefined,
  installed: InstallOutcome | undefined,
): string | null {
  if (asked && 'error' in asked) return `NERV cannot read the request: ${asked.error}`;
  if (!asked || !installed || installed.ok || installed.owner || installed.again) return null;
  return `${asked.name}@${asked.version}: ${installed.why}`;
}

/**
 * F-185-T52: what steps whose job ended wait for. An implemented step waits for a look at the running NERV (the
 * owner's); any other is left out when no pull request comes (B-666: never put on the owner).
 */
export function unsettled(
  steps: readonly string[],
  nodes: ReadonlyMap<string, { state: string; status?: string }>,
  w: { look: (steps: string) => string; tried: string },
): [string[], QueueCause[]] {
  const looks = steps.filter((s) => nodes.has(s) && toVerify(nodes.get(s)!));
  const waits: string[] = [];
  const causes: QueueCause[] = [];
  if (looks.length) {
    waits.push(w.look(looks.join(', ')));
    causes.push('look');
  }
  if (steps.length > looks.length) {
    waits.push(w.tried);
    causes.push('unfinished');
  }
  return [waits, causes];
}

/** What the step waits for; `leave`: the note it is left out with, since the owner cannot settle it on the queue. */
export type EndedJob = EndedWait | { leave: string };
export interface EndedWait {
  wait: string;
  cause: QueueCause;
  approval?: string;
}

/** The job's newest package card and how its install came out. */
function packageCard(db: DatabaseSync, jobId: string) {
  return db
    .prepare(
      `SELECT a.id, a.decision, a.expires, a.decided, json_extract(x.args,'$.name') || '@' || json_extract(x.args,'$.version') AS package,
        g.revoked, e.kind, json_extract(e.payload,'$.error') AS error, json_extract(e.payload,'$.unknown') AS unknown
       FROM actions x JOIN approvals a ON a.action_id = x.id LEFT JOIN grants g ON g.action_id = x.id
       LEFT JOIN events e ON e.sortie_id = x.sortie_id AND e.action_id = x.id AND e.kind IN ('action.done','action.failed')
       WHERE x.tool = 'coding.install_package' AND json_extract(x.args,'$.jobId') = ? ORDER BY x.rowid DESC LIMIT 1`,
    )
    .get(jobId) as
    | {
        id: string;
        decision: string | null;
        expires: string;
        decided: string | null;
        package: string;
        revoked: string | null;
        kind: string | null;
        error: string | null;
        unknown: number | null;
      }
    | undefined;
}

/** Null: the job only did not report its step (`tried`, `unreported`). */
export function endedJob(
  db: DatabaseSync,
  job: QueueJob,
  now: Date,
  language: 'en' | 'it',
  /** Whether this database keeps approvals (a test's may not). */
  approvals: boolean,
): EndedJob | null {
  const w = WORDS[language];
  const leave = (what: string) => ({
    leave: w.missing(what.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 250), job.jobId),
  });
  if (job.cause === 'package') return leave(job.reason ?? '');
  const repo = job.step.slice(0, job.step.indexOf(':'));
  if (repoJobs(db, repo).some((r) => r.job === job.jobId)) return { wait: w.goesOn(job.step), cause: 'repo-held' };
  const card = approvals ? packageCard(db, job.jobId) : undefined;
  if (!card) return null;
  const id = card.package;
  if (card.decision === null && card.expires > now.toISOString())
    return { wait: w.card(job.step, id), cause: 'card', approval: card.id };
  if (card.decision === 'reject') return { wait: w.refused(job.step, id), cause: 'owner' };
  if (card.decision !== 'approve') return { wait: w.unanswered(job.step, id), cause: 'owner' };
  if (card.kind === 'action.failed' && !card.unknown)
    return card.error?.startsWith(REQUEST_GONE)
      ? { wait: w.unanswered(job.step, id), cause: 'owner' }
      : leave(`${id}: ${card.error ?? ''}`);
  const installing = !card.kind && !card.revoked && Date.parse(card.decided ?? '') > now.getTime() - INSTALL_MS;
  return installing ? { wait: w.installing(job.step, id), cause: 'repo-held' } : null;
}
