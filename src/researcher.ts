/**
 * F-256-T16: when the researcher works, and what it keeps. Off until the owner turns it on (`watch.research` in
 * config.json). On, a schedule of NERV's own wakes it once a day: the project whose last round is the oldest gets one,
 * when that is longer ago than the owner's rhythm, so one project a day at most and one question to a model. Each round
 * leaves a dated note. That it is off, late or failed is read from the same tables (src/research-state.ts). Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { formatDate } from './dates.ts';
import { CUT_OFF, RESEARCHER_CHECK, Schedules } from './schedules.ts';
import { whyOf as reason, type Find, type Note } from './research-round.ts';
import { OWN_SCHEDULE } from './research-state.ts';
import { rounds } from './watch-rounds.ts';

export interface ResearchSettings {
  on: boolean;
  /** What one round may use of the model, read and written. */
  tokensPerRound: number;
  /** Each project again after this many days. */
  everyDays: number;
}
export const RESEARCH_OFF: ResearchSettings = { on: false, tokensPerRound: 15_000, everyDays: 30 };

export function validateResearch(value: unknown): ResearchSettings {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : null) as Record<
    string,
    unknown
  > | null;
  const within = (n: unknown, low: number, high: number) =>
    n === undefined || (Number.isSafeInteger(n) && (n as number) >= low && (n as number) <= high);
  if (
    !v ||
    Object.keys(v).some((k) => !Object.hasOwn(RESEARCH_OFF, k)) ||
    typeof v.on !== 'boolean' ||
    !within(v.tokensPerRound, 6_000, 60_000) ||
    !within(v.everyDays, 7, 90)
  )
    throw Error(
      'Invalid watch.research: on (true or false), tokensPerRound (6000 to 60000) and everyDays (7 to 90), the last two optional.',
    );
  return { ...RESEARCH_OFF, ...(v as Partial<ResearchSettings>) };
}

/** Before the owner's day; a Mac that sleeps then does it when it wakes, the same day. */
const AT = '05:10';
const DAY_MS = 86_400_000;

export class ResearchStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS research_rounds(project TEXT NOT NULL,at TEXT NOT NULL,note TEXT,failed TEXT,every INTEGER,PRIMARY KEY(project,at))',
    );
    db.exec('CREATE TABLE IF NOT EXISTS research_switch(one INTEGER PRIMARY KEY CHECK(one=1))');
  }
  keep(project: string, at: Date, note: Note | null, failed: string | null): void {
    this.db
      .prepare('INSERT OR REPLACE INTO research_rounds VALUES(?,?,?,?,NULL)')
      .run(project, at.toISOString(), note && JSON.stringify(note), failed);
  }
  /** Why the day's work failed, when no project's round says it; a note that is there stays. */
  failed(at: Date, why: string): void {
    const own = this.db.prepare('UPDATE research_rounds SET failed=? WHERE at=?').run(why, at.toISOString());
    if (!own.changes) this.keep('', at, null, why);
  }
  /** Whether the switch paused the schedule, and not the owner: only that pause ends with the switch. */
  switchedOff(): boolean {
    return this.db.prepare('SELECT 1 FROM research_switch').get() !== undefined;
  }
  switched(off: boolean): void {
    this.db.exec(off ? 'INSERT OR IGNORE INTO research_switch VALUES(1)' : 'DELETE FROM research_switch');
  }
  /** The rhythm in days, beside the notes: a day without a round is in order only when none was due. */
  rhythm(days: number): void {
    this.db.prepare('UPDATE research_rounds SET every=?').run(days);
  }
  notes(): Note[] {
    const rows = this.db.prepare('SELECT note FROM research_rounds WHERE note IS NOT NULL ORDER BY at,project').all();
    return (rows as { note: string }[]).map((r) => JSON.parse(r.note) as Note);
  }
  /** The last round of a project that ended well. */
  lastDone(project: string): string | null {
    const row = this.db
      .prepare('SELECT max(at) AS at FROM research_rounds WHERE project=? AND note IS NOT NULL')
      .get(project);
    return (row as { at: string | null }).at;
  }
  /** When a project was last tried, well or not: one that fails does not hold up the others. */
  lastTried(project: string): string | null {
    const row = this.db.prepare('SELECT max(at) AS at FROM research_rounds WHERE project=?').get(project);
    return (row as { at: string | null }).at;
  }
}

export interface ResearchRunner {
  /** The projects that have words to search with. */
  projects(): Promise<string[]>;
  round(
    project: string,
    options: {
      since: string;
      seen: ReadonlySet<string>;
      tokens: number;
      signal?: AbortSignal;
      /** What the model used so far; null while it works and nobody knows. */
      used?: (tokens: number | null) => void;
    },
  ): Promise<Note>;
}

/** How often a round at work looks whether it still may. */
const STOP_CHECK_MS = 2_000;
/** Why a round may not go on: it is off or paused, or nobody can tell. */
class Stopped extends Error {
  readonly off: boolean;
  constructor(why: string, off: boolean) {
    super(why);
    this.off = off;
  }
}

export class Researcher {
  private readonly schedules: Schedules;
  private readonly store: ResearchStore;
  private readonly runner: ResearchRunner;
  private readonly settings: () => ResearchSettings & { timeZone: string };
  private readonly tell: (note: Note) => Promise<void>;
  private readonly checkMs: number;

  constructor(
    db: DatabaseSync,
    runner: ResearchRunner,
    settings: () => ResearchSettings & { timeZone: string },
    tell: (note: Note) => Promise<void>,
    checkMs = STOP_CHECK_MS,
  ) {
    this.schedules = new Schedules(db);
    this.store = new ResearchStore(db);
    this.runner = runner;
    this.settings = settings;
    this.tell = tell;
    this.checkMs = checkMs;
  }

  /** Does the round that is due. Only the active main base calls it. */
  async tick(now = new Date()): Promise<void> {
    const { on, everyDays, tokensPerRound, timeZone } = this.settings();
    const known = this.schedules.list().find((s) => s.id === OWN_SCHEDULE);
    if (!on) {
      if (known?.state === 'on') this.switchOff();
    } else if (known?.state === 'paused') {
      // The owner's own pause holds.
      if (this.store.switchedOff()) this.schedules.resume(OWN_SCHEDULE, now);
    } else
      this.schedules.keepOwn(
        OWN_SCHEDULE,
        {
          name: 'Researcher',
          job: { kind: 'check', check: RESEARCHER_CHECK },
          when: { daily: { time: AT } },
          timeZone,
        },
        now,
      );
    if (on) this.store.switched(false);
    const { due, cut } = this.schedules.begin(OWN_SCHEDULE);
    // Paid for already, and its note is lost: the next day looks again.
    if (cut.length) this.store.failed(now, CUT_OFF);
    for (const run of due) {
      const done = (state: 'done' | 'failed' | 'interrupted') =>
        this.schedules.finishRun(OWN_SCHEDULE, run.slot, state);
      if (!this.may()) {
        done('interrupted');
        continue;
      }
      // Ended whatever happens: a run left open would be done again, and paid again.
      let well = false;
      try {
        well = await this.look(now, everyDays, tokensPerRound);
      } catch (e) {
        if (e instanceof Stopped && e.off) {
          done('interrupted');
          this.switchOff();
          continue;
        }
        // The round of the project kept its own reason.
        if (!(e instanceof Stopped)) this.store.failed(now, reason(e));
        console.error(`Researcher: ${reason(e)}`);
      }
      this.store.rhythm(everyDays);
      done(well ? 'done' : 'failed');
    }
  }

  private switchOff(): void {
    if (this.schedules.list().find((s) => s.id === OWN_SCHEDULE)?.state !== 'on') return;
    this.schedules.pause(OWN_SCHEDULE);
    this.store.switched(true);
  }

  /** Switched on, and not paused by the owner. */
  private may(): boolean {
    return this.settings().on && this.schedules.list().some((s) => s.id === OWN_SCHEDULE && s.state === 'on');
  }

  /** Why it may not go on, or null. "Cannot tell" is "may not": nothing is read, asked or told on a guess. */
  private barred(): Stopped | null {
    try {
      return this.may() ? null : new Stopped('it was switched off', true);
    } catch (e) {
      return new Stopped(`whether it may go on could not be read: ${reason(e)}`, false);
    }
  }

  /** The round, ended at once when it may no longer go on. */
  private async whileOn(round: (signal: AbortSignal) => Promise<Note>): Promise<Note> {
    const stop = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        round(stop.signal),
        new Promise<never>((_, reject) => {
          const look = () => {
            const why = this.barred();
            if (!why) return;
            reject(why);
            stop.abort();
          };
          timer = rounds('The switch of the researcher', look, this.checkMs);
        }),
      ]);
    } finally {
      clearInterval(timer);
    }
  }

  private async look(now: Date, everyDays: number, tokens: number): Promise<boolean> {
    const projects = await this.runner.projects();
    const age = (at: string | null) => (at ? now.getTime() - Date.parse(at) : Infinity);
    const [due] = projects
      .filter((p) => age(this.store.lastDone(p)) >= everyDays * DAY_MS)
      .sort((a, b) => age(this.store.lastTried(b)) - age(this.store.lastTried(a)) || a.localeCompare(b));
    if (!due) return true;
    const last = this.store.lastDone(due);
    const since = new Date(last ? Date.parse(last) : now.getTime() - everyDays * DAY_MS).toISOString().slice(0, 10);
    const seen = new Set(this.store.notes().flatMap((n) => n.looked));
    let spent: number | null = 0;
    const used = (n: number | null) => void (spent = n);
    /** A round that was stopped leaves why, and what it used until then. */
    const stopped = (why: Stopped): Stopped => {
      const left =
        spent === null ? 'what it used is not known' : spent ? `${spent} tokens were used` : 'nothing was used';
      this.store.keep(due, now, null, `${why.message}; ${left}`);
      return why;
    };
    let note: Note;
    try {
      note = await this.whileOn((signal) => this.runner.round(due, { since, seen, tokens, signal, used }));
    } catch (e) {
      const why = e instanceof Stopped ? e : this.barred();
      if (why) throw stopped(why);
      this.store.keep(due, now, null, reason(e));
      return false;
    }
    spent = note.tokens;
    const why = this.barred();
    if (why) throw stopped(why);
    // Too dear is a failure the owner sees, and what it found is kept.
    const dear = note.tokens > tokens ? `the round used ${note.tokens} tokens of ${tokens}` : null;
    this.store.keep(due, now, note, dear);
    if (note.finds.some((f) => f.outcome !== 'no')) await this.tell(note);
    return !dear;
  }
}

const WORDS = {
  en: {
    title: 'New outside for {project}, {day}',
    outcome: { step: 'Worth a step', watch: 'Watch', no: 'No' },
    part: 'Touches',
    cost: 'Cost',
    against: 'Against',
    source: 'Source',
    copy: 'licence {licence}: code may be taken with its notice',
    ideas: 'licence {licence}: ideas only, no code',
    none: 'no licence: ideas only, no code',
    refused: 'Of what was found, {n} pages could not be read; they are looked at again next time.',
  },
  it: {
    title: 'Novità da fuori per {project}, {day}',
    outcome: { step: 'Vale un passo', watch: 'Da tenere d’occhio', no: 'No' },
    part: 'Tocca',
    cost: 'Costo',
    against: 'Contro',
    source: 'Fonte',
    copy: 'licenza {licence}: il codice si può prendere con la sua nota',
    ideas: 'licenza {licence}: solo idee, niente codice',
    none: 'senza licenza: solo idee, niente codice',
    refused: 'Di quanto trovato, {n} pagine non si sono potute leggere; si riguardano la prossima volta.',
  },
} as const;

/** The note as the owner reads it in his inbox. */
export function noteText(note: Note, language: 'en' | 'it'): string {
  const w = WORDS[language];
  const licence = (f: Find) => (f.licence ? (f.mayCopy ? w.copy : w.ideas).replace('{licence}', f.licence) : w.none);
  return [
    w.title.replace('{project}', note.project).replace('{day}', formatDate(note.day, language).short),
    ...note.finds.map(
      (f) =>
        `\n${w.outcome[f.outcome]}: ${f.title}\n${f.learn}\n${w.part}: ${f.part}. ${w.cost}: ${f.cost}. ${w.against}: ${f.against}\n` +
        `${w.source}: ${f.source} (${formatDate(f.date, language).short}, ${licence(f)})`,
    ),
    ...(note.refused ? [`\n${w.refused.replace('{n}', String(note.refused))}`] : []),
  ].join('\n');
}
