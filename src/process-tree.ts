import { execFile, type ChildProcess } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import { join, sep } from 'node:path';

/** One process as `ps` lists it; `started` (epoch ms) tells a reused pid from the process that had it before. */
export interface ProcessEntry {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly started: number;
}

/** For a reading that may take as long as it needs, on a very busy Mac. */
export const SLOW_PS_MS = 20_000;
/**
 * A process by its number and start time (epoch ms), as it is written down for the next start of NERV (B-608-T04). The
 * start stays the same when the process becomes another program (exec).
 */
export type KnownProcess = readonly [pid: number, started: number];
export const isRunning = (table: readonly ProcessEntry[], [pid, started]: KnownProcess): boolean =>
  table.some((e) => e.pid === pid && e.started === started);

/** `ps` prints a start time in one language and in UTC: the Mac's time zone can change while NERV runs or in between. */
export const START_ENV = { LC_ALL: 'C', TZ: 'UTC' };
/** The moment `ps` printed under START_ENV, in epoch ms. */
export const startTime = (printed: string): number => Date.parse(`${printed} UTC`);

/** The process table, or null when it could not be read (a missing or hung `ps`, a full process table). */
export function listProcesses(psPath = '/bin/ps', timeout = 2000): Promise<ProcessEntry[] | null> {
  return new Promise<ProcessEntry[] | null>((resolve) => {
    execFile(
      psPath,
      ['-A', '-o', 'pid=,ppid=,pgid=,lstart='],
      { maxBuffer: 8 * 1024 * 1024, timeout, killSignal: 'SIGKILL', env: { ...process.env, ...START_ENV } },
      (err, out) => {
        if (err) return resolve(null);
        resolve(
          out
            .split('\n')
            .map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line))
            .filter((m): m is RegExpExecArray => m !== null)
            .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), started: startTime(m[4]!) })),
        );
      },
    );
    // Some errors of a start are thrown (EPERM), others come later.
  }).catch(() => null);
}

/** What a program prints, also when it fails; null when it cannot be started or hangs. */
const printed = (file: string, args: string[]) =>
  new Promise<string | null>((resolve) => {
    execFile(file, args, { maxBuffer: 8 * 1024 * 1024, timeout: 2000, killSignal: 'SIGKILL' }, (err, out) =>
      resolve(err && typeof err.code !== 'number' ? null : out),
    );
  }).catch(() => null);

/** B-493-T10: what a program of a job has: `mark` in the environment that its agent was started with, or a working folder in `folder`. */
export interface JobTie {
  readonly mark: string;
  /** The job's worktree, its real path. */
  readonly folder: string;
}

/**
 * B-493-T10: those of `pids` with a tie to the job; null when that cannot be asked. Linux has both ties in /proc. macOS
 * shows the environment of this user's programs, but not of its own (/bin/sleep), and the folder of both.
 */
export async function tiedToJob(
  pids: readonly number[],
  { mark, folder }: JobTie,
  psPath = '/bin/ps',
  from: { readonly proc: string } | { readonly lsof: string } = process.platform === 'darwin'
    ? { lsof: '/usr/sbin/lsof' }
    : { proc: '/proc' },
): Promise<Set<number> | null> {
  const inside = (cwd: string) => cwd === folder || cwd.startsWith(folder + sep);
  if ('proc' in from) {
    /** One that has ended, or another user's, gives nothing. */
    const read = (get: () => string) => {
      try {
        return get();
      } catch {
        return '';
      }
    };
    return new Set(
      pids.filter(
        (pid) =>
          read(() => readFileSync(join(from.proc, String(pid), 'environ'), 'utf8')).includes(mark) ||
          inside(read(() => readlinkSync(join(from.proc, String(pid), 'cwd')))),
      ),
    );
  }
  const [environments, folders] = await Promise.all([
    printed(psPath, ['-E', '-ww', '-o', 'pid=,command=', '-p', pids.join()]),
    printed(from.lsof, ['-nPw', '-a', '-d', 'cwd', '-Fn', '-p', pids.join()]),
  ]);
  if (environments === null || folders === null) return null;
  const marked = environments.split('\n').filter((line) => line.includes(mark));
  const there = [...folders.matchAll(/^p(\d+)\n(?:f.*\n)?n(.*)$/gm)].filter((m) => inside(m[2]!));
  return new Set([...marked.map((line) => parseInt(line, 10)), ...there.map((m) => Number(m[1]))]);
}

/** What a stop left: `known` false when the process table could not tell. */
export interface LeftByStop {
  /** Processes of the agent that did not end. */
  readonly left: number[];
  /** Came as the agent ended and have a tie to the job (`tiedToJob`). That is a reason to name them, never to signal them. */
  readonly maybe: number[];
  readonly known: boolean;
}

const signal = (pids: number[], sig: NodeJS.Signals) => {
  for (const pid of pids)
    try {
      process.kill(pid, sig);
    } catch {
      // already gone
    }
};

interface TrackerOptions {
  readonly intervalMs?: number;
  readonly group?: { readonly endedAt: number | undefined };
  /** How long one reading of the table may take; 2 seconds. */
  readonly psTimeoutMs?: number;
  /** B-608-T04: the job and its descendants, when they changed, and this process. */
  readonly onChange?: (processes: KnownProcess[], self: KnownProcess) => void;
  /** Processes of the job known from before, each just found in the table with this start time. */
  readonly known?: Iterable<KnownProcess>;
  /** Tells which programs have a tie to the job, null when it cannot; without it none is looked for. */
  readonly tied?: ((pids: number[]) => Promise<Set<number> | null>) | undefined;
}

/**
 * B-099: the processes a job started, including one in its own session (setsid) that its process-group kill misses.
 * The job's process tree is sampled while it runs; a process whose parent has exited is still known from an earlier
 * sample. Best effort: a process that detaches and loses its parent between two samples is never seen.
 *
 * B-591: another program can get the number of one that ended. So a process is only signalled just after the table showed
 * its number with the start time noted for it, and the job's own number names its children only while the job runs or
 * that number still has the job's start time. Nothing is signalled on a table that cannot be read.
 */
export class DescendantTracker {
  private readonly known: Map<number, number> = new Map();
  private timer: NodeJS.Timeout | undefined;
  private sampling: Promise<void> = Promise.resolve();
  private readonly rootPid: number;
  private readonly psPath: string;
  /** False once the process table could not be read: what the job left running is then unknown. */
  tracked = true;
  /** Whether the job has not been seen to end: until then nobody else can have its number. */
  private readonly runs: () => boolean;
  private rootStarted: number | undefined;
  private readonly group: { readonly endedAt: number | undefined } | undefined;
  private readonly onChange: TrackerOptions['onChange'];
  private readonly psTimeoutMs: number | undefined;
  private readonly tied: TrackerOptions['tied'];
  private waiting = 0;
  private noted = '';
  /** When the table was last read, and which of the known were then in a process group of their own. */
  private readAt = -Infinity;
  private outside = new Set<number>();
  private stopped = false;
  /** Readings that failed in a row, and whether two of them are enough. */
  private failed = 0;
  private hurried = false;
  /** All processes at the last reading while the job ran; undefined: it never was read then. */
  private before: Set<number> | undefined;
  /** What came between that reading and the job's end, whoever started it. */
  private late: KnownProcess[] | undefined;
  /**
   * `group`: the job leads a process group, whose members count as its descendants also with their parent gone. With the
   * job gone, its number names that group only while a process of the job is in it, or for one started before `endedAt`.
   */
  constructor(
    rootPid: number,
    psPath: string,
    runs: () => boolean,
    { intervalMs = 100, group, onChange, known, psTimeoutMs, tied }: TrackerOptions = {},
  ) {
    this.rootPid = rootPid;
    this.psPath = psPath;
    this.runs = runs;
    this.group = group;
    this.onChange = onChange;
    this.psTimeoutMs = psTimeoutMs;
    this.tied = tied;
    if (known) this.known = new Map(known);
    // One at a time: slow readings would queue up, and the one that counts would wait behind them.
    this.timer = setInterval(() => this.waiting === 0 && void this.sample(), intervalMs);
    this.timer.unref();
    void this.sample();
  }
  /** From now on two failed readings in a row are the last: a `ps` that hangs must not hold a stop. */
  hurry(): void {
    this.hurried = true;
    this.failed = Math.min(this.failed, 1);
  }
  /** A failed reading keeps what is known: it never counts as "everything ended". */
  private async read(): Promise<ProcessEntry[] | null> {
    if (this.hurried && this.failed > 1) return null;
    const table = await listProcesses(this.psPath, this.psTimeoutMs);
    this.failed = table ? 0 : this.failed + 1;
    if (!table) this.tracked = false;
    return table;
  }
  /** Adds the job's descendants; returns how many were new, or null when the table could not be read. */
  sample(): Promise<number | null> {
    this.waiting++;
    const next = this.sampling.then(async () => {
      const over = !this.runs();
      const table = await this.read();
      if (!table) return null;
      let added = 0;
      const live = new Map(table.map((e) => [e.pid, e.started]));
      for (const [pid, started] of this.known) if (live.get(pid) !== started) this.known.delete(pid);
      const agent = table.find((e) => e.pid === this.rootPid);
      const root = agent?.started;
      const runs = this.runs();
      // B-614-T04: an agent that ended during the first look can still be in that table as NERV's own child.
      const ownBeforeEnd =
        agent !== undefined &&
        agent.ppid === process.pid &&
        this.group?.endedAt !== undefined &&
        agent.started <= this.group.endedAt;
      if (runs || ownBeforeEnd) this.rootStarted ??= root;
      const own = runs || (root !== undefined && root === this.rootStarted);
      const parents = new Set([...(own ? [this.rootPid] : []), ...this.known.keys()]);
      let held = own || table.some((e) => e.pgid === this.rootPid && this.known.has(e.pid));
      const inGroup = (e: ProcessEntry) =>
        this.group !== undefined &&
        e.pgid === this.rootPid &&
        (held ||
          // Another program with the job's number leads a group of its own by that number.
          ((own || root === undefined) && this.group.endedAt !== undefined && e.started <= this.group.endedAt));
      for (let grew = true; grew;) {
        grew = false;
        for (const e of table)
          if (!parents.has(e.pid) && e.pid !== process.pid && (parents.has(e.ppid) || inGroup(e))) {
            held ||= e.pgid === this.rootPid;
            parents.add(e.pid);
            this.known.set(e.pid, e.started);
            added++;
            grew = true;
          }
      }
      if (runs) this.before = new Set(live.keys());
      // A table asked for before the end can lack what came at the end.
      else if (over) this.late ??= this.cameAtTheEnd(table);
      this.readAt = Date.now();
      this.outside = new Set(table.filter((e) => this.known.has(e.pid) && e.pgid !== this.rootPid).map((e) => e.pid));
      this.note(live.get(process.pid));
      return added;
    });
    this.sampling = next.then(() => void this.waiting--);
    return next;
  }
  private cameAtTheEnd(table: readonly ProcessEntry[]): KnownProcess[] {
    const [before, endedAt] = [this.before, this.group?.endedAt];
    if (!before || endedAt === undefined) return [];
    return table
      .filter((e) => !before.has(e.pid) && !this.known.has(e.pid) && e.pgid !== this.rootPid)
      .filter((e) => e.started <= endedAt + 1000) // `ps` gives whole seconds, on Linux up to one too late
      .map((e): KnownProcess => [e.pid, e.started]);
  }
  /** After `endAll`: what is left, with a second for what was killed to go. */
  async leftOver(): Promise<LeftByStop> {
    let left = await this.running();
    for (const until = Date.now() + 1000; left?.length && Date.now() < until; left = await this.running())
      await new Promise((done) => setTimeout(done, 100));
    const late = this.late ?? [];
    const tied = late.length && this.tied ? await this.tied(late.map(([pid]) => pid)) : new Set<number>();
    const of = late.filter(([pid]) => tied?.has(pid));
    // Read after their tie was asked: what still runs then had its number all the time.
    const table = of.length ? await this.read() : [];
    const maybe = table ? of.filter((e) => isRunning(table, e)).map(([pid]) => pid) : [];
    return { left: left ?? [], maybe, known: this.tracked && this.before !== undefined && tied !== null };
  }
  private note(self: number | undefined): void {
    if (!this.onChange || this.stopped || this.rootStarted === undefined || self === undefined) return;
    const now: KnownProcess[] = [[this.rootPid, this.rootStarted], ...this.known];
    const text = JSON.stringify(now);
    if (text === this.noted) return;
    this.noted = text;
    this.onChange(now, [process.pid, self]);
  }
  /** Ends the sampling; `onChange` is not called any more. */
  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }
  /** Set by `endWithin`: the job is held, not ended. */
  held = false;
  /** Whether the job itself was found, with its start time. */
  get identified(): boolean {
    return this.rootStarted !== undefined;
  }
  readSince(time: number): boolean {
    return this.readAt >= time;
  }
  /** The descendants noted so far with their start times, for another tracker of the same job. */
  seen(): KnownProcess[] {
    return [...this.known];
  }
  /** The descendants as last read, without reading again; none when that was so long ago that a number can be another's. */
  lastSeen(outsideGroup = false): number[] {
    if (Date.now() - this.readAt > 30_000) return [];
    return [...this.known.keys()].filter((pid) => !outsideGroup || this.outside.has(pid));
  }
  /** The known descendants still running (`outsideGroup`: not in the job's process group); null: no table read. */
  async running(outsideGroup = false): Promise<number[] | null> {
    const table = await this.read();
    if (!table) return null;
    const live = new Map(table.map((e) => [e.pid, e.started]));
    const group = new Set(outsideGroup ? table.filter((e) => e.pgid === this.rootPid).map((e) => e.pid) : []);
    return [...this.known].filter(([pid, started]) => live.get(pid) === started && !group.has(pid)).map(([pid]) => pid);
  }
  private ended?: Promise<{ killed: number; survivors: number[] }>;
  /**
   * Stops sampling and ends every known descendant: each is stopped first (SIGSTOP, so it can start nothing more), the
   * tree is sampled again until nothing new appears, then all are killed (SIGKILL) and the table is read once more.
   */
  endAll(): Promise<{ killed: number; survivors: number[] }> {
    return (this.ended ??= this.end());
  }
  private async end(): Promise<{ killed: number; survivors: number[] }> {
    clearInterval(this.timer);
    for (let round = 0; round < 10; round++) {
      const added = await this.sample();
      const now = await this.running();
      if (now) signal(now, 'SIGSTOP');
      if (!added) break;
    }
    // Read once more when it fails; then what is left stays, and `tracked` says that it is unknown.
    const first = (await this.running()) ?? (await this.running()) ?? [];
    signal(first, 'SIGKILL');
    signal(first, 'SIGCONT');
    await new Promise((done) => setTimeout(done, 50));
    const survivors = (await this.running()) ?? [];
    return { killed: first.length - survivors.length, survivors };
  }
}

/**
 * B-591: stops an agent (`child`, the leader of a process group) with what it started, also a command in a group of its
 * own, as Claude Code runs each: SIGTERM, then `graceMs` for all of them to end, then SIGKILL for what is left. What
 * they started is noted before the first signal, because a process whose parent has ended can no longer be told by it;
 * one that had lost its parent before that and is in a group of its own is not found. `endedAt`: when the agent ended, from
 * its `exit` event, once it has; a time taken after a slow reading could make another program's process count as its own.
 *
 * B-614-T03: the agent can start a process between that note and the signal. So its group is read again once it has
 * ended. One it started then in a group of its own has no parent that leads back to the agent: of what came in that
 * moment, `tied` tells what has a tie to the job, given as `maybe` and never signalled (B-493-T10).
 * `known`: what another tracker of the job has seen, because it cannot be found by its parent any more.
 */
export async function endAgent(
  child: ChildProcess,
  graceMs: number,
  psPath = '/bin/ps',
  endedAt: () => number | undefined = () => undefined,
  known?: TrackerOptions['known'],
  tied?: TrackerOptions['tied'],
): Promise<LeftByStop> {
  const pid = child.pid;
  if (pid === undefined) return { left: [], maybe: [], known: true };
  const runs = () => child.exitCode === null && child.signalCode === null;
  const group = {
    get endedAt() {
      return endedAt();
    },
  };
  const tracker = new DescendantTracker(pid, psPath, runs, { intervalMs: 250, group, known, tied });
  tracker.hurry();
  /** All it left, read now that it has ended; null: no table read. */
  const left = async () => ((await tracker.sample()) === null ? null : tracker.lastSeen());
  await tracker.sample();
  // The group by its number only while the agent runs: afterwards it can be another program's.
  const others = (await tracker.running(true)) ?? [];
  if (runs()) signal([-pid, ...others], 'SIGTERM');
  else signal((await left()) ?? [], 'SIGTERM');
  for (const until = Date.now() + graceMs; Date.now() < until;) {
    if (!runs() && (await left())?.length === 0) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  // What it started since the last look is found by it only now.
  if (runs()) await tracker.sample();
  if (runs()) signal([-pid], 'SIGKILL');
  // One more try for a `ps` that did not answer before.
  tracker.hurry();
  await tracker.endAll();
  return tracker.leftOver();
}

/** What `work` gives, or undefined when it takes longer than `ms`. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), ms)));
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * B-608-T04: ends a job (`child`, the leader of a process group) and what it started in a fixed time, for a NERV that is
 * killed itself a few seconds later, however slow the process table is: SIGTERM at once, SIGKILL after `killMs` or as
 * soon as `force` says so, both to the processes that `tracker` last saw, then one last look of `lookMs` at most.
 *
 * On a very busy Mac no reading comes in that time. What the job had started is then only found through the job, so the
 * job is held (SIGSTOP) instead of killed, and `endLeftOver` ends all of it later; without `holdUnseen`, because nobody
 * comes later, it is killed after the look. False: something can be left.
 */
export async function endWithin(
  child: ChildProcess,
  tracker: DescendantTracker,
  killMs: number,
  force?: AbortSignal,
  lookMs = 10_000,
  holdUnseen = true,
): Promise<boolean> {
  const runs = () => child.exitCode === null && child.signalCode === null;
  // The group by its number only while the job runs: afterwards it can be another program's.
  const send = (sig: NodeJS.Signals) =>
    signal(runs() ? [-child.pid!, ...tracker.lastSeen(true)] : tracker.lastSeen(), sig);
  const started = Date.now();
  if (!force?.aborted) send('SIGTERM');
  let forced: (() => void) | undefined;
  const now = new Promise<void>((done) => force?.addEventListener('abort', (forced = () => done()), { once: true }));
  const look = async () => {
    await tracker.sample();
    await new Promise((done) => setTimeout(done, 100));
  };
  try {
    // One reading can take seconds: the first one starts with the signal.
    for (let left = killMs; !force?.aborted && left > 0; left = started + killMs - Date.now()) {
      await Promise.race([within(look(), left), now]);
      if (!runs() && tracker.lastSeen().length === 0) break;
    }
    const hold = !force?.aborted && runs() && tracker.identified && !tracker.readSince(started);
    // What is held keeps its number, so these stay the right ones however long the look takes.
    const frozen = hold ? [-child.pid!, ...tracker.lastSeen(true)] : [];
    if (hold) signal(frozen, 'SIGSTOP');
    else send('SIGKILL');
    const read = await Promise.race([within(tracker.sample(), lookMs), ...(hold ? [now] : [])]);
    const seen = typeof read === 'number';
    tracker.held = hold && !seen && holdUnseen && !force?.aborted;
    if (!tracker.held) {
      signal(runs() ? frozen : frozen.slice(1), 'SIGKILL');
      send('SIGKILL');
    }
    return seen;
  } finally {
    if (forced) force?.removeEventListener('abort', forced);
  }
}

/**
 * B-608-T04: ends what a job left running when the NERV that had started it was killed. `known`: its processes that were
 * just found in the table with the start time written down for them. True when none is left.
 */
export async function endLeftOver(
  rootPid: number,
  known: Iterable<KnownProcess>,
  graceMs: number,
  psPath = '/bin/ps',
): Promise<boolean> {
  const tracker = new DescendantTracker(rootPid, psPath, () => false, {
    intervalMs: 250,
    group: { endedAt: undefined },
    known,
    psTimeoutMs: SLOW_PS_MS,
  });
  // Few readings: on a very busy Mac each takes seconds.
  if ((await tracker.sample()) !== null) signal(tracker.lastSeen(), 'SIGTERM');
  await new Promise((done) => setTimeout(done, graceMs));
  const { survivors } = await tracker.endAll();
  return survivors.length === 0 && tracker.tracked;
}
