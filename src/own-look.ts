/**
 * F-185-T53: a step that waits for "a look" does not wait for a person when NERV's own data already answers it. The look
 * names a role of the table or a duty of the Roles page (`looksIn`, src/queue-sweep.ts); NERV reads what it last left
 * (src/role-times.ts) and says what it saw and when. Only a run of a service that has the step's change counts. What the
 * data do not answer stays open, with what to look at. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { buildInfo } from './build.ts';
import { formatDate, type DateLanguage } from './dates.ts';
import { inClone, INDEX_CLONES } from './keeper-clones.ts';
import { DUTIES, ROLES } from './keeper-duties.ts';
import type { QueueBatch, QueueStore } from './queue-store.ts';
import { readSweepEvidence, type Look, type StepEvidence, type SweepItem } from './queue-sweep.ts';
import type { RoleTimes } from './role-times.ts';
import { whyFailed } from './why-failed.ts';

/** What the roles and duties last left, and since when the service runs the step's change. */
export interface LookData {
  times: RoleTimes;
  since: Date;
}

/** Why there are no data: the step is another project's, what the service runs is not known, or it is older. */
type NoData = 'other' | 'commit' | 'clone' | 'behind';

/** Now, and the owner's time zone: what he reads has his clock. */
interface Clock {
  now: Date;
  timeZone?: string;
}

type OwnLook =
  /** `saw`: what NERV saw and when, to write on the step. */
  | { answered: true; saw: string }
  /** `lookAt`: what a person has to look at, with why NERV could not; `never`: no later run can answer it. */
  | { answered: false; lookAt: string; never?: true };

/** A look that the data did not answer this long after the merge is the owner's: a nightly role has run by then. */
const WAIT_MS = 3 * 24 * 3_600_000;
/** How the reason of a step that a look settled begins, in both languages: no other verdict's does. */
export const LOOKED = 'NERV: ';

const WORDS = {
  en: {
    role: 'role',
    duty: 'duty',
    done: 'done',
    found: 'done, with findings',
    saw: (what: string, result: string, at: string, now: string) =>
      `${what} ran on ${at}: ${result}; seen by NERV on ${now}`,
    unknown: (what: string) => `${what}: NERV has none of that name`,
    look: (what: string, does: string, why: string) => `look at the ${what} (${does}): ${why}`,
    old: 'no run yet since the service has the change',
    state: (state: string) => `its last run is "${state}"`,
    other: 'the runs NERV keeps show nothing of a change in another project',
    commit: 'NERV does not know which commit it runs, so not whether it has the change',
    clone: 'NERV could not read its copy of the code, so it does not know whether it runs the change',
    behind: 'the running NERV does not have the change yet',
  },
  it: {
    role: 'ruolo',
    duty: 'compito',
    done: 'fatto',
    found: 'fatto, con rilievi',
    saw: (what: string, result: string, at: string, now: string) =>
      `${what} ha girato il ${at}: ${result}; visto da NERV il ${now}`,
    unknown: (what: string) => `${what}: NERV non ne ha con questo nome`,
    look: (what: string, does: string, why: string) => `guarda il ${what} (${does}): ${why}`,
    old: 'nessun giro da quando il servizio ha la modifica',
    state: (state: string) => `il suo ultimo giro è "${state}"`,
    other: 'i giri che NERV conserva non mostrano nulla di una modifica in un altro progetto',
    commit: 'NERV non sa quale commit è in esecuzione, quindi nemmeno se ha la modifica',
    clone: 'NERV non è riuscito a leggere la sua copia del codice, quindi non sa se la modifica è in esecuzione',
    behind: 'il NERV in esecuzione non ha ancora la modifica',
  },
};

/**
 * A run counts by its own result and age, and says nothing of the role's open steps (`roleState` in src/role-times.ts
 * does, for the page). `data` null: the service does not run the step's change yet.
 */
export function ownLook(look: Look, data: LookData | NoData | null, clock: Clock, language: DateLanguage): OwnLook {
  const { now } = clock;
  const when = (at: string) => {
    const { short, time } = formatDate(at, language, clock);
    return `${short} ${time}`;
  };
  const w = WORDS[language];
  const what = `${w[look.kind]} ${look.id}`;
  const role = look.kind === 'role' ? ROLES.find((r) => r.id === look.id) : undefined;
  const duty = look.kind === 'duty' ? DUTIES.find((d) => d.id === look.id && d.look) : undefined;
  const does = role?.does[language] ?? duty?.what[language];
  if (does === undefined) return { answered: false, lookAt: w.unknown(what), never: true };
  const open = (why: string) => ({ answered: false as const, lookAt: w.look(what, does, why) });
  if (data === 'other') return { ...open(w.other), never: true };
  if (data === null || typeof data === 'string') return open(w[data ?? 'behind']);
  const last = role ? data.times.roles[look.id] : data.times.duties[look.id];
  if (!last?.at || Date.parse(last.at) < data.since.getTime()) return open(w.old);
  const within = role?.seen?.within;
  const late = !!within && now.getTime() - Date.parse(last.at) > within * 3_600_000;
  if (!late && (last.result === 'done' || last.result === 'found'))
    return { answered: true, saw: w.saw(what, w[last.result], when(last.at), when(now.toISOString())) };
  return open(w.state(late ? 'late' : (last.result ?? 'unknown')));
}

/** What a late sweep says of a step whose only open point is its looks. */
function settleLooks(
  looks: readonly Look[],
  data: LookData | NoData | null,
  mergedAt: string | null | undefined,
  clock: Clock,
  language: DateLanguage,
): { verdict: 'close' | 'owner' | 'wait'; reason: string } {
  const made = looks.map((l) => ownLook(l, data, clock, language));
  const open = made.flatMap((m) => (m.answered ? [] : [m]));
  if (!open.length)
    return { verdict: 'close', reason: LOOKED + made.flatMap((m) => (m.answered ? [m.saw] : [])).join('; ') };
  const late = !!mergedAt && clock.now.getTime() - Date.parse(mergedAt) > WAIT_MS;
  return {
    verdict: late || open.some((m) => m.never) ? 'owner' : 'wait',
    reason: open.map((m) => m.lookAt).join('; '),
  };
}

/** What NERV saw is on the done step itself, after its note; when it was done stays as it is. */
function markLooked(db: DatabaseSync, step: string, saw: string): void {
  db.prepare(
    "UPDATE queue_steps SET note = substr(COALESCE(note || ' · ', '') || ?, 1, 500) WHERE step = ? AND state = 'done'",
  ).run(saw, step);
}

/** The swept steps that only a look keeps: each gets its verdict; one that cannot be looked at is named and waits. */
export async function settleSwept(
  items: readonly SweepItem[],
  evidence: ReadonlyMap<string, StepEvidence>,
  deps: {
    db: DatabaseSync;
    lookData?(repo: string, commit: string): Promise<LookData | NoData | null>;
    language(): DateLanguage;
  },
  store: Pick<QueueStore, 'recordLate'>,
  clock: Clock,
): Promise<void> {
  for (const i of items) {
    const main = evidence.get(i.step)?.pr;
    if (!i.looks || !deps.lookData || !main || typeof main === 'string') continue;
    try {
      const data = await deps.lookData(i.step.slice(0, i.step.indexOf(':')), main.mergeCommit!);
      const made = settleLooks(i.looks, data, main.mergedAt, clock, deps.language());
      store.recordLate([{ step: i.step, pr: i.pr, ...made }], clock.now);
      if (made.verdict === 'close') markLooked(deps.db, i.step, made.reason);
    } catch (e) {
      console.error(`The look of ${i.step} failed: ${whyFailed(e)}; tried again later.`);
    }
  }
}

/** Where the look finds NERV's own code, and which commit of it runs. */
const HERE = { clones: INDEX_CLONES, running: () => buildInfo().commit };

/** What the running service, started at `since`, gives the supervisor's sweeps: the evidence, and the data for a look. */
export const sweepReads = (since: Date, times: () => Promise<RoleTimes>, here: typeof HERE = HERE) => ({
  sweepEvidence: (batch: QueueBatch) => readSweepEvidence(batch),
  lookData: async (repo: string, commit: string): Promise<LookData | NoData> => {
    // The roles and duties are NERV's own: they prove nothing of another project's change.
    if (repo !== 'nerv') return 'other';
    const running = here.running();
    if (!running) return 'commit';
    // Git ends with 1 only for "not in it"; every other failure is a clone it could not read.
    const no = await inClone(here.clones, repo, 'merge-base', '--is-ancestor', commit, running).then(
      () => null,
      (e: { code?: unknown }) => (e.code === 1 ? 'behind' : 'clone'),
    );
    return no ?? { times: await times(), since };
  },
});
