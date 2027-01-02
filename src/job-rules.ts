/**
 * F-239-T02 (docs/decisions/lane-approval.md, "Per-repository job limit"): when a coding job may start beside the ones
 * that run in its repository: fewer than the limit run, and none changes a file the new one is expected to change. Two
 * steps of one record or area also wait for each other, unless both name their files (owner 2026-12-30, F-239-T08).
 * Pure; src/job-neighbours.ts reads what is compared. Plain TypeScript.
 */
import type { AtWork } from './at-work.ts';
import type { LookDay, RepairDay } from './repair-day.ts';
import type { PrWait } from './queues.ts';
import type { DateLanguage } from './dates.ts';

/** Owner 2026-12-18: this many coding jobs at once in one repository (config `codingJobsPerRepo`). */
export const DEFAULT_JOBS_PER_REPO = 3;
/** Owner 2026-12-23 (F-239-T06): at most this many coding jobs at once over all repositories, readers of pull requests included. */
export const MAX_CODING_JOBS = 5;
/**
 * Files that are only added to, which usually merge on their own (config `codingAddOnlyFiles`; `/**` at the end: the
 * folder). A step's own files in docs/work/ are kept apart by its record already.
 */
export const ADD_ONLY_FILES: readonly string[] = ['web/src/i18n.ts', 'docs/BACKLOG.md', 'docs/work/**'];
/** Why a job does not start beside the ones that run in its repository. `on`: the running step, or its job. */
export type JobWait =
  /** F-256-T13: a keeper's repair waits for who has its pull request, or works in its project (src/at-work.ts). */
  | { cause: 'at-work'; repo: string; by: AtWork }
  /** F-256-T13: the repairs of the last 24 hours reached their limit, or only the late looks among them (F-256-T78). */
  | { cause: 'repair-day'; repo: string; day: RepairDay; looks?: LookDay }
  /** F-256-T13: the repairs are switched off, or the keepers' look is paused. */
  | { cause: 'repair-off'; repo: string }
  /** F-256-T13: somebody has what the repair is for in hand, or it waits for the owner. */
  | { cause: 'repair-held'; repo: string }
  /** F-239-T06: as many coding jobs run over all repositories as the rule allows. */
  | { cause: 'jobs-all'; repo: string; running: number; limit: number }
  | { cause: 'repo-held'; repo: string; running: number; limit: number }
  /** The files could not be compared (yet): as strict as one job per repository. */
  | { cause: 'repo-held'; repo: string; unread: true }
  /** The owner has not said yet which shared Git settings stay after a stop (src/git-settings.ts). */
  | { cause: 'git-settings'; repo: string }
  | { cause: 'same-record'; repo: string; on: string }
  | { cause: 'same-area'; repo: string; on: string; area: string }
  | { cause: 'file-overlap'; repo: string; on: string; file: string }
  /** It has changed too many files to compare: any of them may be one the new job changes. */
  | { cause: 'file-overlap'; repo: string; on: string; many: true };

export interface JobFacts {
  /** The job's name, that of its worktree: its later runs have the same. */
  job: string;
  /** STEP-ID; null for a job of no step. */
  step: string | null;
  areas: readonly string[];
  /** The files it changes or is expected to change; absent: not read; `many`: a running job's, too many to compare. */
  files?: readonly string[] | 'many';
  /** Its step names its files (`resources` in the task file), so `files` is not a guess from earlier pull requests. */
  named?: boolean;
}

/** A step's record. */
export const recordOf = (step: string) => step.replace(/-T\d+$/, '');

/** Whether a step's `resources` hold a file that is compared: not only AGENTS.md, a contract, what is made by a tool, or added to. */
export const namesFiles = (resources: readonly string[], addOnlyFiles: readonly string[]): boolean =>
  resources.some(
    (f) => f !== 'AGENTS.md' && !f.startsWith('generated:') && !f.startsWith('contract:') && !addOnly(f, addOnlyFiles),
  );

const addOnly = (file: string, list: readonly string[]) =>
  list.some((p) => (p.endsWith('/**') ? file.startsWith(p.slice(0, -2)) : file === p));

/** The area two jobs share, true for one record; null when they are not related, or only their files count. */
export function relation(me: JobFacts, other: JobFacts): string | true | null {
  if (me.named && other.named && other.files !== 'many') return null;
  if (me.step && other.step && recordOf(me.step) === recordOf(other.step)) return true;
  return me.areas.find((a) => other.areas.includes(a)) ?? null;
}

/** Whether two names of `resources` can be one file: `folder/**` is every file in it. */
const meet = (a: string, b: string): boolean =>
  a === b || (a.endsWith('/**') && b.startsWith(a.slice(0, -2))) || (b.endsWith('/**') && a.startsWith(b.slice(0, -2)));

/** F-239-T11: the files a job changed that its step's `resources` do not name; add-only files are left out. */
export function strayFiles(
  changed: readonly string[],
  resources: readonly string[],
  addOnlyFiles: readonly string[],
): string[] {
  return namesFiles(resources, addOnlyFiles) ? beyond(changed, resources, addOnlyFiles) : [];
}

/** The same whatever the step names: with no file named, all but the add-only ones. */
export const beyond = (
  changed: readonly string[],
  resources: readonly string[],
  addOnlyFiles: readonly string[],
): string[] => changed.filter((f) => !addOnly(f, addOnlyFiles) && !resources.some((r) => meet(f, r)));

/** F-239-T11: a stray file that another running job names, so the pull request waits for that job; null for none. */
export function strayHeldBy(
  strays: readonly string[],
  others: readonly { on: string; resources: readonly string[] }[],
): { on: string; file: string } | null {
  for (const o of others) {
    const file = strays.find((f) => o.resources.some((r) => meet(f, r)));
    if (file) return { on: o.on, file };
  }
  return null;
}

/**
 * Why `me` does not start beside `running`, or null. With `me.files` every running job's files must be known too.
 * `later`: the steps' files are read at the start, so a shared record or area is not judged yet.
 */
export function jobWait(
  repo: string,
  me: JobFacts,
  running: readonly JobFacts[],
  {
    limit,
    addOnlyFiles,
    all,
    later = false,
  }: { limit: number; addOnlyFiles: readonly string[]; all?: number; later?: boolean },
): JobWait | null {
  if (all !== undefined && all >= MAX_CODING_JOBS)
    return { cause: 'jobs-all', repo, running: all, limit: MAX_CODING_JOBS };
  if (running.length >= limit) return { cause: 'repo-held', repo, running: running.length, limit };
  const name = (r: JobFacts) => (r.step ? `${repo}:${r.step}` : r.job);
  // Two runs of one job would share its worktree.
  const same = running.find((r) => r.job === me.job || (r.step && r.step === me.step));
  if (same) return { cause: 'same-record', repo, on: name(same) };
  if (later) return null;
  const related = running.map((r) => ({ on: name(r), by: relation(me, r) }));
  const record = related.find((r) => r.by === true);
  if (record) return { cause: 'same-record', repo, on: record.on };
  for (const { on, by } of related) if (typeof by === 'string') return { cause: 'same-area', repo, on, area: by };
  if (!me.files || me.files === 'many') return null;
  const mine = me.files.filter((f) => !addOnly(f, addOnlyFiles));
  for (const r of running) {
    if (!r.files) return { cause: 'repo-held', repo, unread: true };
    if (r.files === 'many') {
      if (mine.length) return { cause: 'file-overlap', repo, on: name(r), many: true };
      continue;
    }
    const theirs = r.files;
    const file = mine.find((f) => theirs.some((t) => meet(f, t)));
    if (file) return { cause: 'file-overlap', repo, on: name(r), file };
  }
  return null;
}

/** Tokens in millions, with one decimal at most. */
export const millions = (tokens: number, language: DateLanguage): string =>
  (tokens / 1e6).toLocaleString(language, { maximumFractionDigits: 1 });

const TEXT = {
  en: {
    all: (limit: number) => `all ${limit} places for coding jobs and reviews are taken, in every project`,
    by: ({ who, repo, pr }: AtWork) => {
      const one = pr === null ? repo : `${repo}#${pr}`;
      if (who === 'lander') return `waits for the lander, which works on ${one}`;
      return who === 'reviewer' ? `waits for the review of ${one}` : `waits for the update of ${repo}`;
    },
    day: (d: RepairDay) =>
      `waits for the next day: ${d.ran} of at most ${d.limit} repairs and ${millions(d.tokens, 'en')} of at most ${millions(d.tokenLimit, 'en')} million tokens in 24 hours`,
    looks: (d: LookDay) =>
      `waits for the next day: ${d.ran} of at most ${d.limit} late looks at built steps in 24 hours`,
    off: 'the repairs are switched off',
    held: 'somebody has it in hand, or it waits for the owner',
    busy: (repo: string) => `repository ${repo} busy`,
    full: (repo: string, n: number, limit: number) => `repository ${repo} runs ${n} of ${limit} jobs`,
    unread: (repo: string) => `repository ${repo}: the files its running jobs change are not read yet`,
    settings: (repo: string) => `waits for your answer about the Git settings of ${repo}`,
    record: (on: string) => `waits for ${on}, a step of the same record`,
    area: (on: string, area: string) => `waits for ${on}, a step of the same area (${area})`,
    file: (on: string, file: string) => `waits for ${on}, which changes ${file} too`,
    many: (on: string) => `waits for ${on}, which has changed more files than NERV compares`,
  },
  it: {
    all: (limit: number) => `tutti i ${limit} posti per job di codice e revisioni sono presi, in ogni progetto`,
    by: ({ who, repo, pr }: AtWork) => {
      const one = pr === null ? repo : `${repo}#${pr}`;
      if (who === 'lander') return `aspetta il lander, che lavora su ${one}`;
      return who === 'reviewer' ? `aspetta la revisione di ${one}` : `aspetta l’aggiornamento di ${repo}`;
    },
    day: (d: RepairDay) =>
      `aspetta il giorno dopo: ${d.ran} riparazioni su al massimo ${d.limit} e ${millions(d.tokens, 'it')} milioni di token su al massimo ${millions(d.tokenLimit, 'it')} in 24 ore`,
    looks: (d: LookDay) =>
      `aspetta il giorno dopo: ${d.ran} controlli in ritardo di passi costruiti su al massimo ${d.limit} in 24 ore`,
    off: 'le riparazioni sono spente',
    held: 'qualcuno ci sta lavorando, o aspetta il proprietario',
    busy: (repo: string) => `repository ${repo} occupato`,
    full: (repo: string, n: number, limit: number) => `repository ${repo}: ${n} job in corso su ${limit}`,
    unread: (repo: string) => `repository ${repo}: i file che i job in corso cambiano non sono ancora letti`,
    settings: (repo: string) => `aspetta la tua risposta sulle impostazioni Git di ${repo}`,
    record: (on: string) => `aspetta ${on}, un passo dello stesso record`,
    area: (on: string, area: string) => `aspetta ${on}, un passo della stessa area (${area})`,
    file: (on: string, file: string) => `aspetta ${on}, che cambia anche ${file}`,
    many: (on: string) => `aspetta ${on}, che ha cambiato più file di quanti NERV ne confronta`,
  },
};

/** The wait in the owner's words; with a limit of 1 as before it. */
export function jobWaitText(w: JobWait, language: DateLanguage): string {
  const t = TEXT[language];
  if (w.cause === 'git-settings') return t.settings(w.repo);
  if (w.cause === 'at-work') return t.by(w.by);
  if (w.cause === 'repair-day') return w.looks ? t.looks(w.looks) : t.day(w.day);
  if (w.cause === 'repair-off') return t.off;
  if (w.cause === 'repair-held') return t.held;
  if (w.cause === 'jobs-all') return t.all(w.limit);
  if (w.cause === 'same-record') return t.record(w.on);
  if (w.cause === 'same-area') return t.area(w.on, w.area);
  if (w.cause === 'file-overlap') return 'many' in w ? t.many(w.on) : t.file(w.on, w.file);
  if ('unread' in w) return t.unread(w.repo);
  return w.limit === 1 ? t.busy(w.repo) : t.full(w.repo, w.running, w.limit);
}

/** F-239-T06: the place in the line for a start that waits on the all-jobs limit (1 = next to start). */
export const linePlaceText = (place: number, language: DateLanguage): string =>
  language === 'it' ? `posto ${place} in coda` : `place ${place} in line`;

/** The queues that wait on the all-jobs limit say their place in line, in queue order. */
export function numberLine<T extends { wait: string | null; causes: readonly string[] }>(
  statuses: T[],
  language: DateLanguage,
): T[] {
  let place = 0;
  for (const st of statuses)
    if (st.wait && st.causes.includes('jobs-all')) st.wait = `${st.wait} (${linePlaceText(++place, language)})`;
  return statuses;
}

/** That a job holds the repository, whichever it is. */
export const busyText = (repo: string, language: DateLanguage): string => TEXT[language].busy(repo);

/** F-185-T48, F-185-T76: a pull request that cannot move by itself, and who has to act (src/still-drafts.ts). */
export interface StillDraft {
  pr: number;
  who: 'owner' | 'project-keeper';
}

/** More than this are counted, not named. */
const NAMED_DRAFTS = 5;

/** A pull request that cannot move, with who has to act. */
export const whoActs = ({ pr, who }: StillDraft, language: DateLanguage): string =>
  `#${pr} ${
    who === 'owner'
      ? language === 'it'
        ? 'tocca a te'
        : 'needs you'
      : language === 'it'
        ? 'tocca al custode del progetto'
        : 'needs the project keeper'
  }`;

/** F-185-T48: those that cannot move, each with who has to act, after the wait's own words; '' for none. */
export function stillText(w: PrWait, language: DateLanguage): string {
  if (!w.still?.length) return '';
  const it = language === 'it';
  const more = w.still.length - NAMED_DRAFTS;
  const named = w.still.slice(0, more > 0 ? NAMED_DRAFTS : undefined).map((s) => whoActs(s, language));
  const rest = more > 0 ? (it ? ` e altre ${more}` : ` and ${more} more`) : '';
  const place = w.all ? (it ? 'tra queste' : 'among them') : it ? 'fuori dal conto' : 'not counted';
  return `; ${place}: ${named.join(', ')}${rest}`;
}

/** The wait for open PRs to land or drafts to close, for the queue's line. */
export function prWaitText(w: PrWait, language: 'en' | 'it'): string {
  const it = language === 'it';
  if (w.open === null)
    return it ? `le PR aperte di ${w.repo} non si contano` : `the open PRs of ${w.repo} cannot be counted`;
  if (w.draftCap !== undefined)
    return it
      ? `${w.repo} ha ${w.drafts} PR in bozza (tetto ${w.draftCap}): sistemane o chiudine${stillText(w, language)}`
      : `${w.repo} has ${w.drafts} draft PRs (cap ${w.draftCap}): fix or close some${stillText(w, language)}`;
  const open = it
    ? `${w.repo} ha ${w.open} PR ${w.all ? 'aperte in tutto' : 'pronte'} (limite ${w.limit})`
    : `${w.repo} has ${w.open} ${w.all ? 'open PRs in all' : 'ready PRs'} (limit ${w.limit})`;
  return open + stillText(w, language);
}
