/**
 * F-256-T19: the keeper of the machine, one per base and all of it plain code. Every five minutes it writes down the load
 * and the free disk; every hour it says for each base whether the load stayed over its cores for ten minutes, and which
 * programs made it, whether the disk is under the queues' limit, how old the last good backup of each data folder is, and
 * whether a restore of it was tried. It ends no program and deletes nothing: while the load is too high the queues start
 * no new job, as they do on a full disk (`overload`). Its findings are kept where those of the project keepers are.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { HeardUsage } from './kaji-link.ts';
import { KeeperStore, type Found, type KeeperScope, type Reading } from './keeper.ts';
import { KeeperProofs, type LookState, type LookView } from './keeper-proofs.ts';
import { drillDue, drillTrouble, goodBackup, OFF_HOST, type DataFolder, type Drill } from './restore-drill.ts';
import { KEEPER_CHECK, Schedules } from './schedules.ts';

export const MACHINE_KINDS = ['machine-load', 'machine-disk', 'machine-backups', 'machine-restore'] as const;
export type MachineKind = (typeof MACHINE_KINDS)[number];
type Readings = Record<MachineKind, Reading>;

const PREFIX = 'base:';
const SCOPE: KeeperScope<MachineKind> = {
  prefix: PREFIX,
  looksAt: () => MACHINE_KINDS.map((id) => ({ id, look: 'hourly' })),
};
export const MACHINE_SCHEDULE = 'nerv:machine-keeper';
const AT_MINUTE = 15;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Two notes in a row over the cores, each the mean of five minutes, are ten minutes. */
const NEXT_WITHIN_MS = 8 * MINUTE;
/** A note, or another base's word, older than this says nothing about now. */
const OLD_MS = 15 * MINUTE;
const KEPT_MS = 26 * HOUR;
/** The nightly snapshot (F-062-T01: at most 24 hours are lost), and an hour for it to be taken. */
const BACKUP_OLD_MS = 25 * HOUR;
/** A look under way for longer hangs. */
const STUCK_MS = 15 * MINUTE;
const GB = 1024 ** 3;

export interface MachineSample {
  at: string;
  /** The mean of the last five minutes. */
  load: number;
  cores: number;
  /** Null: not read. */
  free: number | null;
  /** The programs that used the processor most, only while the load is over the cores. */
  programs: string[];
}
/** The encrypted copies outside this machine; null: none is set up. `peers`: only on another base, which does not say. */
export type Copies = { newest: string | null; peers?: true } | null;
export interface MachineSources {
  /** This base's id. */
  here: string;
  /** GB free under which the queues start nothing. */
  minFreeGB: number;
  sample(): Promise<Omit<MachineSample, 'at' | 'programs'>>;
  programs(): Promise<string[]>;
  /** The other enrolled bases with the last usage heard from each. */
  others(): Promise<{ id: string; heard: HeardUsage | undefined }[]>;
  folders(): DataFolder[];
  copies(): Copies;
  drills(): Drill[];
  /** Tries the restores that are due, in a process of its own. */
  drill(): Promise<void>;
  drillDays(): number;
}

export interface MachineView {
  base: string;
  here: boolean;
  looks: LookView[];
}

const ok: Reading = { found: [] };
const days = (ms: number) => {
  const n = Math.floor(ms / (24 * HOUR));
  return n ? `${n} ${n === 1 ? 'day' : 'days'}` : `${Math.floor(ms / HOUR)} hours`;
};
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200);

/** The notes of `list`, oldest first, from the first to the last one of the newest ten minutes or more over the cores. */
function overFor(list: readonly MachineSample[]): MachineSample[] {
  let spell: MachineSample[] = [];
  let last: MachineSample[] = [];
  for (const s of list) {
    const before = spell.at(-1);
    if (s.load <= s.cores) spell = [];
    else if (before && Date.parse(s.at) - Date.parse(before.at) > NEXT_WITHIN_MS) spell = [s];
    else spell = [...spell, s];
    if (spell.length > 1) last = spell;
  }
  return last;
}

export function loadReading(list: readonly MachineSample[]): Reading {
  if (list.length < 2) return { unread: 'The load was not written down for ten minutes yet.' };
  const over = overFor(list);
  if (!over.length) return ok;
  const top = over.reduce((a, b) => (b.load > a.load ? b : a));
  const minutes = Math.round((Date.parse(over.at(-1)!.at) - Date.parse(over[0]!.at)) / MINUTE) + 5;
  const by = top.programs.length ? ` Most of it: ${top.programs.join(', ')}.` : ' Its programs are not known.';
  return {
    found: [
      {
        subject: 'load',
        what: `The load was over the ${top.cores} cores for ${minutes} minutes, up to ${top.load.toFixed(1)}.${by}`,
        clears: 'An hour without ten such minutes.',
        since: over[0]!.at,
      },
    ],
  };
}

export function diskReading(last: MachineSample | undefined, minFreeGB: number): Reading {
  if (!last || last.free === null) return { unread: 'The free disk space was not read.' };
  const free = last.free / GB;
  if (free >= minFreeGB) return ok;
  return {
    found: [
      {
        subject: 'disk',
        what: `${free.toFixed(1)} GB of the disk are free, under the ${minFreeGB} GB the queues need.`,
        clears: `${minFreeGB} GB are free.`,
      },
    ],
  };
}

const lastTry = (drills: readonly Drill[], id: string) => drills.find((d) => d.folder === id);

export function backupReading(
  folders: readonly DataFolder[],
  copies: Copies,
  drills: readonly Drill[],
  now: Date,
): Reading {
  const found: Found[] = [];
  for (const f of folders) {
    const age = f.newest ? now.getTime() - Date.parse(f.newest.at) : 0;
    const tried = lastTry(drills, f.id);
    if (!f.newest)
      found.push({
        subject: f.id,
        what: `The data of ${f.name} has no good backup.`,
        clears: 'A backup of it is made.',
      });
    else if (age > BACKUP_OLD_MS && f.changed)
      found.push({
        subject: f.id,
        what: `The last good backup of ${f.name} is ${days(age)} old, and its data changed since.`,
        clears: 'A newer backup of it is made.',
        since: new Date(Date.parse(f.newest.at) + BACKUP_OLD_MS).toISOString(),
      });
    // Not green: nobody knows that it comes back.
    if (f.newest && (!tried || tried.failed))
      found.push({
        subject: `${f.id}: not tried`,
        what: `The backup of ${f.name} was never put back with success.`,
        clears: 'A restore of it is tried and works.',
      });
  }
  if (!copies)
    found.push({
      subject: OFF_HOST,
      what: "No copy of NERV's backup is kept outside this machine.",
      clears: 'A folder on another disk is set up: docs/guides/backups.md.',
    });
  else if (!copies.newest || now.getTime() - Date.parse(copies.newest) > BACKUP_OLD_MS + 24 * HOUR)
    found.push({
      subject: OFF_HOST,
      what: copies.newest
        ? `The newest copy outside this machine is of ${copies.newest}.`
        : copies.peers
          ? 'The copies go to another base, which does not say how old they are.'
          : 'No copy has been written outside this machine yet.',
      clears: 'The disk or base that keeps the copies is connected.',
    });
  return { found };
}

export function restoreReading(
  folders: readonly DataFolder[],
  copies: Copies,
  drills: readonly Drill[],
  everyDays: number,
  now: Date,
): Reading {
  const found: Found[] = [];
  for (const f of folders) {
    if (!f.newest) continue;
    const why = drillTrouble(f, lastTry(drills, f.id), everyDays, now);
    if (why)
      found.push({
        subject: f.id,
        what: `Restore of ${f.name}'s backup: ${why}.`,
        clears: 'A restore of it is tried and works.',
      });
  }
  // Only the owner can open a copy, so NERV cannot try that one: it reminds.
  const copy = lastTry(drills, OFF_HOST);
  if (copies?.newest && (!copy || now.getTime() - Date.parse(copy.at) > everyDays * 24 * HOUR))
    found.push({
      subject: OFF_HOST,
      what: copy
        ? `The last restore of a copy outside this machine was on ${copy.at.slice(0, 10)}.`
        : 'A copy outside this machine was never put back.',
      clears: 'You put one back with nerv backup restore: docs/guides/backups.md, "Restore a copy".',
    });
  return { found };
}

/** What another base said of itself as a note, or why it says nothing about now. */
function heardSample(heard: HeardUsage | undefined, now: Date): MachineSample | string {
  if (!heard) return 'This base has not said anything about itself yet.';
  if (now.getTime() - Date.parse(heard.receivedAt) > OLD_MS) return `This base last answered at ${heard.receivedAt}.`;
  const { cpu, disks } = heard.usage;
  if (!cpu.cores?.length) return 'This base does not say how many cores it has.';
  const disk = disks?.find((d) => d.mount === '/') ?? disks?.[0];
  return {
    at: heard.receivedAt,
    load: cpu.load[1],
    cores: cpu.cores.length,
    free: disk?.availableBytes ?? null,
    programs: [],
  };
}

interface SampleRow {
  at: string;
  load: number;
  cores: number;
  free: number | null;
  programs: string;
}

export class MachineKeeper {
  private readonly db: DatabaseSync;
  private readonly sources: MachineSources;
  private readonly timeZone: () => string;
  private readonly schedules: Schedules;
  private readonly store: KeeperStore<MachineKind>;
  private readonly proofs: KeeperProofs;

  constructor(db: DatabaseSync, sources: MachineSources, timeZone: () => string) {
    this.db = db;
    this.sources = sources;
    this.timeZone = timeZone;
    this.schedules = new Schedules(db);
    this.store = new KeeperStore(db, SCOPE);
    this.proofs = new KeeperProofs(db);
    db.exec(
      'CREATE TABLE IF NOT EXISTS machine_samples(base TEXT NOT NULL,at TEXT NOT NULL,load REAL NOT NULL,cores INTEGER NOT NULL,free REAL,programs TEXT NOT NULL,PRIMARY KEY(base,at))',
    );
  }

  private samples(base: string, from: number, to: number): MachineSample[] {
    return (
      this.db
        .prepare('SELECT at,load,cores,free,programs FROM machine_samples WHERE base=? AND at>=? AND at<=? ORDER BY at')
        .all(base, new Date(from).toISOString(), new Date(to).toISOString()) as unknown as SampleRow[]
    ).map((r) => ({ ...r, programs: JSON.parse(r.programs) as string[] }));
  }

  private write(base: string, s: MachineSample): void {
    this.db
      .prepare('INSERT OR IGNORE INTO machine_samples VALUES(?,?,?,?,?,?)')
      .run(base, s.at, s.load, s.cores, s.free, JSON.stringify(s.programs));
  }

  /** Why each other base says nothing about now; null for one that does. */
  private async note(now: Date): Promise<Map<string, string | null>> {
    const { here } = this.sources;
    const said = new Map<string, string | null>([[here, null]]);
    try {
      const own = await this.sources.sample();
      const programs = own.load > own.cores ? await this.sources.programs().catch(() => []) : [];
      this.write(here, { ...own, at: now.toISOString(), programs });
    } catch (e) {
      said.set(here, `Not read: ${reason(e)}`);
    }
    for (const { id, heard } of await this.sources.others()) {
      const s = heardSample(heard, now);
      if (typeof s !== 'string') this.write(id, s);
      said.set(id, typeof s === 'string' ? s : null);
    }
    this.db.prepare('DELETE FROM machine_samples WHERE at<?').run(new Date(now.getTime() - KEPT_MS).toISOString());
    return said;
  }

  /** One round: a note of every base and, once an hour, the look. Only the active main base calls it. */
  async tick(now = new Date()): Promise<void> {
    const said = await this.note(now);
    this.schedules.keepOwn(
      MACHINE_SCHEDULE,
      {
        name: 'Keeper of the machine',
        job: { kind: 'check', check: KEEPER_CHECK },
        when: { hourly: { minute: AT_MINUTE } },
        timeZone: this.timeZone(),
      },
      now,
    );
    const due = this.schedules.runs().filter((r) => r.scheduleId === MACHINE_SCHEDULE && r.state === 'pending');
    if (!due.length) return;
    let state: 'done' | 'failed' = 'done';
    try {
      this.store.only([...said.keys()].map((id) => PREFIX + id));
      for (const [id, silent] of said) await this.look(id, silent, now);
    } catch (e) {
      state = 'failed';
      console.error(`Keeper of the machine: ${reason(e)}`);
    }
    for (const run of due) this.schedules.finishRun(run.scheduleId, run.slot, state);
  }

  private async look(id: string, silent: string | null, now: Date): Promise<void> {
    const name = PREFIX + id;
    const list = this.samples(id, now.getTime() - HOUR, now.getTime());
    const last = list.at(-1);
    const notes = { from: list[0]?.at ?? null, to: last?.at ?? null, notes: list.length };
    const readings: Readings = {
      'machine-load': silent ? { unread: silent } : loadReading(list),
      'machine-disk': silent ? { unread: silent } : diskReading(last, this.sources.minFreeGB),
      ...(id === this.sources.here
        ? await this.kept(now)
        : {
            'machine-backups': { unread: 'This base does not say how old its backups are.' },
            'machine-restore': { unread: 'This base does not say when a restore was tried.' },
          }),
    };
    this.store.keep(name, readings, now);
    this.proofs.keep(name, 'machine-load', now, notes);
    this.proofs.keep(name, 'machine-disk', now, notes);
  }

  private async kept(now: Date): Promise<Pick<Readings, 'machine-backups' | 'machine-restore'>> {
    const { sources } = this;
    try {
      const folders = sources.folders();
      const every = sources.drillDays();
      let drills = sources.drills();
      if (folders.some((f) => drillDue(f, lastTry(drills, f.id), every, now))) {
        await sources.drill();
        drills = sources.drills();
      }
      const copies = sources.copies();
      const name = PREFIX + sources.here;
      this.proofs.keep(
        name,
        'machine-backups',
        now,
        folders.flatMap((f) => (f.newest ? [f.newest] : [])),
      );
      this.proofs.keep(
        name,
        'machine-restore',
        now,
        drills.map(({ folder, backup, sum }) => ({ folder, backup, sum })),
      );
      return {
        'machine-backups': backupReading(folders, copies, drills, now),
        'machine-restore': restoreReading(folders, copies, drills, every, now),
      };
    } catch (e) {
      const unread = `Not read: ${reason(e)}`;
      return { 'machine-backups': { unread }, 'machine-restore': { unread } };
    }
  }

  /** Since when the load of this machine has been too high, while it still is; null when it is not. */
  overload(now = new Date()): { since: string; load: number; cores: number } | null {
    const list = this.samples(this.sources.here, now.getTime() - KEPT_MS, now.getTime());
    const over = overFor(list);
    const last = over.at(-1);
    if (!last || last.at !== list.at(-1)!.at || now.getTime() - Date.parse(last.at) > OLD_MS) return null;
    return { since: over[0]!.at, load: last.load, cores: last.cores };
  }

  /** Whether what a look read is still there to be read again. */
  private proven(base: string, kind: MachineKind, at: string): boolean {
    const proof = this.proofs.of(PREFIX + base, kind);
    if (!proof || proof.at !== at) return false;
    if (kind === 'machine-load' || kind === 'machine-disk') {
      const { from, to, notes } = proof.read as { from: string | null; to: string | null; notes: number };
      return !!from && !!to && this.samples(base, Date.parse(from), Date.parse(to)).length === notes;
    }
    if (kind === 'machine-backups')
      return (proof.read as { path: string; at: string; bytes: number }[]).every((b) => {
        const now = goodBackup(b.path);
        return now?.at === b.at && now.bytes === b.bytes;
      });
    const drills = this.sources.drills();
    return (proof.read as Pick<Drill, 'folder' | 'backup' | 'sum'>[]).every((p) =>
      drills.some((d) => d.folder === p.folder && d.backup === p.backup && d.sum === p.sum),
    );
  }

  view(now = new Date()): MachineView[] {
    const own = this.schedules.list().find((s) => s.id === MACHINE_SCHEDULE);
    const hangs = this.schedules
      .runs()
      .find(
        (r) =>
          r.scheduleId === MACHINE_SCHEDULE &&
          r.state === 'pending' &&
          now.getTime() - Date.parse(r.created) > STUCK_MS,
      );
    return this.store.view(now).map(({ project, findings, unread }) => {
      const base = project.slice(PREFIX.length);
      const looks = MACHINE_KINDS.map((kind): LookView => {
        const at = this.store.lookedAt(project, kind);
        const found = findings.filter((f) => f.kind === kind);
        const not = unread.find((u) => u.kind === kind);
        const old = !at || now.getTime() - Date.parse(at) > 3 * HOUR;
        const [state, why, since]: [LookState, string | undefined, string | null] =
          own?.state !== 'on'
            ? ['off', 'Its schedule is paused.', at]
            : hangs
              ? ['stuck', 'Its look began and has not ended.', hangs.created]
              : old
                ? ['late', not?.why, at]
                : not
                  ? ['unread', not.why, not.since]
                  : !this.proven(base, kind, at)
                    ? ['unproven', 'What it read is not there any more, so nobody can check it.', at]
                    : found.length
                      ? ['found', undefined, found[0]!.since]
                      : ['ok', undefined, null];
        return {
          kind,
          state,
          at,
          since,
          ...(why ? { why } : {}),
          findings: found.map(({ what, clears, since }) => ({ what, clears, since })),
        };
      });
      return { base, here: base === this.sources.here, looks };
    });
  }
}
