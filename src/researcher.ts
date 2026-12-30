/**
 * F-256-T16: when the researcher works, and what it keeps. Off until the owner turns it on (`watch.research` in
 * config.json). On, a schedule of NERV's own wakes it once a day: the project whose last round is the oldest gets one,
 * when that is longer ago than the owner's rhythm, so one project a day at most and one question to a model. Each round
 * leaves a dated note. That it is off, late or failed is read from the same tables (src/research-state.ts). Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { formatDate } from './dates.ts';
import { RESEARCHER_CHECK, Schedules } from './schedules.ts';
import type { Find, Note } from './research-round.ts';
import { OWN_SCHEDULE } from './research-state.ts';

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
  }
  keep(project: string, at: Date, note: Note | null, failed: string | null): void {
    this.db
      .prepare('INSERT INTO research_rounds VALUES(?,?,?,?,NULL)')
      .run(project, at.toISOString(), note && JSON.stringify(note), failed);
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
  round(project: string, options: { since: string; seen: ReadonlySet<string>; tokens: number }): Promise<Note>;
}

export class Researcher {
  private readonly schedules: Schedules;
  private readonly store: ResearchStore;
  private readonly runner: ResearchRunner;
  private readonly settings: () => ResearchSettings & { timeZone: string };
  private readonly tell: (note: Note) => Promise<void>;

  constructor(
    db: DatabaseSync,
    runner: ResearchRunner,
    settings: () => ResearchSettings & { timeZone: string },
    tell: (note: Note) => Promise<void>,
  ) {
    this.schedules = new Schedules(db);
    this.store = new ResearchStore(db);
    this.runner = runner;
    this.settings = settings;
    this.tell = tell;
  }

  /** Does the round that is due. Only the active main base calls it. */
  async tick(now = new Date()): Promise<void> {
    const { on, everyDays, tokensPerRound, timeZone } = this.settings();
    const known = this.schedules.list().find((s) => s.id === OWN_SCHEDULE);
    if (!on) {
      if (known?.state === 'on') this.schedules.pause(OWN_SCHEDULE);
    } else if (known?.state === 'paused') this.schedules.resume(OWN_SCHEDULE, now);
    else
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
    for (const run of this.schedules.runs().filter((r) => r.scheduleId === OWN_SCHEDULE && r.state === 'pending')) {
      const done = (state: 'done' | 'failed' | 'interrupted') =>
        this.schedules.finishRun(OWN_SCHEDULE, run.slot, state);
      if (!on) {
        done('interrupted');
        continue;
      }
      // Ended whatever happens: a run left open would be done again, and paid again.
      let well = false;
      try {
        well = await this.look(now, everyDays, tokensPerRound);
      } catch (e) {
        console.error(`Researcher: ${reason(e)}`);
      }
      this.store.rhythm(everyDays);
      done(well ? 'done' : 'failed');
    }
  }

  private async look(now: Date, everyDays: number, tokens: number): Promise<boolean> {
    let projects: string[];
    try {
      projects = await this.runner.projects();
    } catch (e) {
      console.error(`Researcher: the projects were not read: ${reason(e)}`);
      return false;
    }
    const age = (at: string | null) => (at ? now.getTime() - Date.parse(at) : Infinity);
    const [due] = projects
      .filter((p) => age(this.store.lastDone(p)) >= everyDays * DAY_MS)
      .sort((a, b) => age(this.store.lastTried(b)) - age(this.store.lastTried(a)) || a.localeCompare(b));
    if (!due) return true;
    const last = this.store.lastDone(due);
    const since = new Date(last ? Date.parse(last) : now.getTime() - everyDays * DAY_MS).toISOString().slice(0, 10);
    const seen = new Set(this.store.notes().flatMap((n) => n.looked));
    let note: Note;
    try {
      note = await this.runner.round(due, { since, seen, tokens });
    } catch (e) {
      this.store.keep(due, now, null, reason(e));
      return false;
    }
    // Too dear is a failure the owner sees, and what it found is kept.
    const dear = note.tokens > tokens ? `the round used ${note.tokens} tokens of ${tokens}` : null;
    this.store.keep(due, now, note, dear);
    if (note.finds.some((f) => f.outcome !== 'no')) await this.tell(note);
    return !dear;
  }
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200);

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
  ].join('\n');
}
