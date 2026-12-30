/**
 * F-258-T10: when the estimator works and what it keeps. A schedule of NERV's own wakes it once a week; the work is
 * plain code in a program of its own (tools/estimate-weekly.mjs): it proposes new hours for the open steps and opens a
 * pull request where nothing is in doubt. Each run leaves a dated row; how it goes is read from it (src/estimate-state.ts).
 * Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { databasePath, ownerLanguage, readConfig } from './config.ts';
import { formatDate } from './dates.ts';
import { ESTIMATOR_SCHEDULE } from './estimate-state.ts';
import { inLanguage } from './notice-italian.ts';
import { CUT_OFF, ESTIMATOR_CHECK, Schedules, type ScheduleRun } from './schedules.ts';
import { gitCommandEnv } from './tool-path.ts';
import { notRead, notWhole, oldestHours, type WeekRun } from './week-run.ts';

/** Monday, before the owner's day; a Mac that sleeps then does it when it wakes. */
const WHEN = { weekly: { days: [1], time: '05:40' } };

export class Estimator {
  private readonly db: DatabaseSync;
  private readonly schedules: Schedules;
  private readonly run: () => Promise<WeekRun>;
  private readonly timeZone: () => string;
  private readonly tell: (run: WeekRun) => Promise<void>;
  private readonly left: (since: Date) => WeekRun | null;

  constructor(
    db: DatabaseSync,
    run: () => Promise<WeekRun>,
    timeZone: () => string,
    tell: (run: WeekRun) => Promise<void>,
    /** What a run begun since then left of itself when it was cut off. */
    left: (since: Date) => WeekRun | null,
  ) {
    this.db = db;
    this.schedules = new Schedules(db);
    this.run = run;
    this.timeZone = timeZone;
    this.tell = tell;
    this.left = left;
    db.exec('CREATE TABLE IF NOT EXISTS hour_proposals(at TEXT PRIMARY KEY,run TEXT,failed TEXT)');
  }

  /** Does the run that is due. Only the active main base calls it. */
  async tick(now = new Date()): Promise<void> {
    const job = { kind: 'check' as const, check: ESTIMATOR_CHECK };
    this.schedules.keepOwn(ESTIMATOR_SCHEDULE, { name: 'Estimator', job, when: WHEN, timeZone: this.timeZone() }, now);
    const { due, cut } = this.schedules.begin(ESTIMATOR_SCHEDULE);
    // One that a stop of NERV cut off is not done again, it may have opened pull requests: what it left is kept and told.
    for (const r of cut) await this.end([], new Date(r.created), async () => this.left(new Date(r.created)));
    if (due.length) await this.end(due, now, this.run);
  }

  /** Keeps how a run ended, and tells what the owner should read. */
  private async end(due: readonly ScheduleRun[], at: Date, work: () => Promise<WeekRun | null>): Promise<void> {
    const keep = (run: WeekRun | null, failed: string | null) =>
      this.db
        .prepare('INSERT OR REPLACE INTO hour_proposals VALUES(?,?,?)')
        .run(run?.at ?? at.toISOString(), run && JSON.stringify(run), failed);
    let run: WeekRun | null = null;
    try {
      run = await work();
      keep(run, run ? null : CUT_OFF);
    } catch (e) {
      keep(null, (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200));
    }
    // Ended whatever happens: one left open would open its pull requests again.
    const missing = run && notRead(run);
    const state = !run ? 'failed' : missing ? 'interrupted' : 'done';
    for (const r of due) this.schedules.finishRun(ESTIMATOR_SCHEDULE, r.slot, state);
    if (run && (missing || run.projects.some(toSay))) await this.tell(run);
  }
}

/** A project the owner reads of. */
const toSay = (p: WeekRun['projects'][number]) => Boolean(p.pr || p.doubt || p.taken || p.waiting?.length);

const WORDS = {
  en: {
    head: 'New hours for the open steps, {day}, from {n} closed steps',
    line: '{project}: {before} h left, {after} h with the new hours.',
    pr: 'In pull request #{pr}.',
    taken: [
      '1 step in work was left as it is; next week takes it.',
      '{n} steps in work were left as they are; next week takes them.',
    ],
    age: 'The copies of the projects it was made from were at most {n} h old.',
    waiting: 'More hours than planned, left out; they wait for you to say yes or no:',
    rise: '{id}: {from} h to {to} h',
    doubt: {
      index: 'Not written: the live index does not serve the hours before yet.',
      samples: 'Not written: too few closed steps with real hours.',
      first: 'Not written: the first time, a person starts it.',
      much: 'Not written: more than a quarter of its hours would change.',
      open: 'Not written: the last pull request is still open ({why}).',
      off: 'Not written: the new hours were switched off meanwhile.',
      refused: 'Not written: the project’s own check refuses the hours.',
      failed: 'Not finished: {why}',
    },
  },
  it: {
    head: 'Ore nuove per i passi aperti, {day}, da {n} passi chiusi',
    line: '{project}: restano {before} h, {after} h con le ore nuove.',
    pr: 'Nella pull request #{pr}.',
    taken: [
      '1 passo in corso è rimasto com’era; lo prende la prossima settimana.',
      '{n} passi in corso sono rimasti com’erano; li prende la prossima settimana.',
    ],
    age: 'Le copie dei progetti da cui è fatta avevano al massimo {n} h.',
    waiting: 'Più ore del previsto, lasciate fuori; attendono il tuo sì o no:',
    rise: '{id}: da {from} h a {to} h',
    doubt: {
      index: 'Non scritte: l’indice non dà ancora le ore di prima.',
      samples: 'Non scritte: troppo pochi passi chiusi con le ore vere.',
      first: 'Non scritte: la prima volta la avvia una persona.',
      much: 'Non scritte: cambierebbe più di un quarto delle ore.',
      open: 'Non scritte: l’ultima pull request è ancora aperta ({why}).',
      off: 'Non scritte: le ore nuove sono state spente nel frattempo.',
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
      ...(p.taken ? [w.taken[p.taken === 1 ? 0 : 1].replace('{n}', String(p.taken))] : []),
      ...(p.doubt ? [w.doubt[p.doubt].replace('{why}', p.why ?? '')] : []),
      ...(p.waiting?.length
        ? [
            w.waiting,
            p.waiting
              .map((r) => w.rise.replace('{id}', r.id).replace('{from}', String(r.from)).replace('{to}', String(r.to)))
              .join('; ') + '.',
          ]
        : []),
    ].join(' ');
  const whole = notWhole(run);
  const age = oldestHours(run);
  return [
    w.head.replace('{day}', day).replace('{n}', String(run.samples)),
    ...(whole ? [inLanguage(whole, language)] : []),
    ...run.projects.filter(toSay).map(said),
    ...(age === null ? [] : [w.age.replace('{n}', String(age))]),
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
  const report = join(home, 'estimates', 'last-run.json');
  const left = (since: Date): WeekRun | null => {
    if (!existsSync(report)) return null;
    const run = JSON.parse(readFileSync(report, 'utf8')) as WeekRun;
    return Date.parse(run.at) >= since.getTime() ? run : null;
  };
  const run = async (): Promise<WeekRun> => {
    const open = readConfig(home).autoEstimate === false ? [] : allowed();
    const save = join(home, 'estimates', 'new-hours.json');
    rmSync(report, { force: true });
    // The program asks the switch again before each project: it may be turned off while it works.
    const args = [
      TOOL,
      '--home',
      home,
      '--report',
      report,
      '--save',
      save,
      '--open',
      open.join(','),
      '--db',
      databasePath(home),
    ];
    const began = new Date();
    const program = promisify(execFile)(process.execPath, args, {
      encoding: 'utf8',
      env: gitCommandEnv(),
      // The keepers' next look waits for it.
      timeout: 15 * 60_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    try {
      return JSON.parse((await program).stdout) as WeekRun;
    } catch (e) {
      // Cut off at its limit: the numbers of its pull requests are in what it left.
      const some = left(began);
      if (!some) throw e;
      console.error(`Estimator: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200)}`);
      return some;
    }
  };
  return new Estimator(
    db,
    run,
    () => nerv.scheduleSettings().timeZone,
    (w) => nerv.notice(weekText(w, ownerLanguage(home)), { inboxOnly: true }),
    left,
  );
}
