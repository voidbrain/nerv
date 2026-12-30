/**
 * F-258-T10: when the estimator works and what it keeps. A schedule of NERV's own wakes it once a week; the work is
 * plain code in a program of its own (tools/estimate-weekly.mjs): it proposes new hours for the open steps and opens a
 * pull request where nothing is in doubt. Each run leaves a dated row; how it goes is read from it (src/estimate-state.ts).
 * Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { databasePath, ownerLanguage, readConfig } from './config.ts';
import { formatDate } from './dates.ts';
import { ESTIMATOR_SCHEDULE } from './estimate-state.ts';
import type { HoursDoubt } from './hours-doubts.ts';
import { ESTIMATOR_CHECK, Schedules } from './schedules.ts';
import { gitCommandEnv } from './tool-path.ts';

/** What one run did, as its program says it. */
export interface WeekRun {
  at: string;
  /** The check sum of the whole proposal, which is kept in a file. */
  digest: string;
  samples: number;
  /** The commit of each project it was made from. */
  commits: Record<string, string>;
  projects: {
    project: string;
    /** The hours left, and with the new ones. */
    before: number;
    after: number;
    /** Steps with other hours than now, and those with too few closed steps like them. */
    changed: number;
    few: number;
    doubt: HoursDoubt | null;
    why: string | null;
    pr: number | null;
  }[];
}

/** Monday, before the owner's day; a Mac that sleeps then does it when it wakes. */
const WHEN = { weekly: { days: [1], time: '05:40' } };

export class Estimator {
  private readonly db: DatabaseSync;
  private readonly schedules: Schedules;
  private readonly run: () => Promise<WeekRun>;
  private readonly timeZone: () => string;
  private readonly tell: (run: WeekRun) => Promise<void>;

  constructor(
    db: DatabaseSync,
    run: () => Promise<WeekRun>,
    timeZone: () => string,
    tell: (run: WeekRun) => Promise<void>,
  ) {
    this.db = db;
    this.schedules = new Schedules(db);
    this.run = run;
    this.timeZone = timeZone;
    this.tell = tell;
    db.exec('CREATE TABLE IF NOT EXISTS hour_proposals(at TEXT PRIMARY KEY,run TEXT,failed TEXT)');
  }

  /** Does the run that is due. Only the active main base calls it. */
  async tick(now = new Date()): Promise<void> {
    const job = { kind: 'check' as const, check: ESTIMATOR_CHECK };
    this.schedules.keepOwn(ESTIMATOR_SCHEDULE, { name: 'Estimator', job, when: WHEN, timeZone: this.timeZone() }, now);
    const due = this.schedules.runs().filter((r) => r.scheduleId === ESTIMATOR_SCHEDULE && r.state === 'pending');
    if (!due.length) return;
    const keep = (run: WeekRun | null, failed: string | null) =>
      this.db
        .prepare('INSERT OR REPLACE INTO hour_proposals VALUES(?,?,?)')
        .run(run?.at ?? now.toISOString(), run && JSON.stringify(run), failed);
    let run: WeekRun | null = null;
    try {
      run = await this.run();
      keep(run, null);
    } catch (e) {
      keep(null, (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200));
    }
    // Ended whatever happens: one left open would open its pull requests again.
    for (const r of due) this.schedules.finishRun(ESTIMATOR_SCHEDULE, r.slot, run ? 'done' : 'failed');
    if (run?.projects.some((p) => p.pr || p.doubt)) await this.tell(run);
  }
}

const WORDS = {
  en: {
    head: 'New hours for the open steps, {day}, from {n} closed steps',
    line: '{project}: {before} h left, {after} h with the new hours.',
    pr: 'In pull request #{pr}.',
    doubt: {
      index: 'Not written: the live index does not serve the hours before yet.',
      samples: 'Not written: too few closed steps with real hours.',
      first: 'Not written: the first time, a person starts it.',
      rise: 'Not written: a step would get more hours than it was planned with.',
      much: 'Not written: more than a quarter of its hours would change.',
      open: 'Not written: the last pull request is still open ({why}).',
      refused: 'Not written: the project’s own check refuses the hours.',
      failed: 'Not finished: {why}',
    },
  },
  it: {
    head: 'Ore nuove per i passi aperti, {day}, da {n} passi chiusi',
    line: '{project}: restano {before} h, {after} h con le ore nuove.',
    pr: 'Nella pull request #{pr}.',
    doubt: {
      index: 'Non scritte: l’indice non dà ancora le ore di prima.',
      samples: 'Non scritte: troppo pochi passi chiusi con le ore vere.',
      first: 'Non scritte: la prima volta la avvia una persona.',
      rise: 'Non scritte: un passo avrebbe più ore di quelle pianificate.',
      much: 'Non scritte: cambierebbe più di un quarto delle ore.',
      open: 'Non scritte: l’ultima pull request è ancora aperta ({why}).',
      refused: 'Non scritte: il controllo del progetto rifiuta le ore.',
      failed: 'Non finito: {why}',
    },
  },
} as const;

/** The run as the owner reads it in his inbox; a project where nothing changes is left out. */
export function weekText(run: WeekRun, language: 'en' | 'it'): string {
  const w = WORDS[language];
  const day = formatDate(run.at.slice(0, 10), language).short;
  const said = (p: WeekRun['projects'][number]) =>
    [
      w.line.replace('{project}', p.project).replace('{before}', String(p.before)).replace('{after}', String(p.after)),
      ...(p.pr ? [w.pr.replace('{pr}', String(p.pr))] : []),
      ...(p.doubt ? [w.doubt[p.doubt].replace('{why}', p.why ?? '')] : []),
    ].join(' ');
  return [
    w.head.replace('{day}', day).replace('{n}', String(run.samples)),
    ...run.projects.filter((p) => p.pr || p.doubt).map(said),
  ].join('\n');
}

const TOOL = fileURLToPath(new URL('../tools/estimate-weekly.mjs', import.meta.url));

/** The estimator of the running NERV. */
export function estimatorOf(
  db: DatabaseSync,
  nerv: {
    home?: string | undefined;
    scheduleSettings(): { timeZone: string };
    notice(message: string, way: { inboxOnly: true }): Promise<void>;
  },
  /** The projects NERV may work in. */
  allowed: () => string[],
): { tick(now?: Date): Promise<void> } {
  const { home } = nerv;
  if (!home) return { tick: async () => {} };
  const run = async (): Promise<WeekRun> => {
    const open = readConfig(home).autoEstimate === false ? [] : allowed();
    const save = join(home, 'estimates', 'new-hours.json');
    const args = [TOOL, '--save', save, '--open', open.join(','), '--db', databasePath(home)];
    const { stdout } = await promisify(execFile)(process.execPath, args, {
      encoding: 'utf8',
      env: gitCommandEnv(),
      // The keepers' next look waits for it.
      timeout: 15 * 60_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return JSON.parse(stdout) as WeekRun;
  };
  return new Estimator(
    db,
    run,
    () => nerv.scheduleSettings().timeZone,
    (w) => nerv.notice(weekText(w, ownerLanguage(home)), { inboxOnly: true }),
  );
}
