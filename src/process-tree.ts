import { execFile, type ChildProcess } from 'node:child_process';

/** One process as `ps` lists it; `started` tells a reused pid from the process that had it before. */
interface ProcessEntry {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly started: string;
}

/** The process table, or null when it could not be read (a missing or hung `ps`, a full process table). */
function listProcesses(psPath: string): Promise<ProcessEntry[] | null> {
  return new Promise((resolve) => {
    execFile(
      psPath,
      ['-A', '-o', 'pid=,ppid=,pgid=,lstart='],
      // In one language, so that a start time can be read as a date.
      { maxBuffer: 8 * 1024 * 1024, timeout: 2000, env: { ...process.env, LC_ALL: 'C' } },
      (err, out) => {
        if (err) return resolve(null);
        resolve(
          out
            .split('\n')
            .map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line))
            .filter((m): m is RegExpExecArray => m !== null)
            .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), started: m[4]! })),
        );
      },
    );
  });
}

/** What `started` below prints is the same whatever the language and the time zone are later. */
export const START_ENV = { LC_ALL: 'C', TZ: 'UTC' };

/**
 * When the process with this number started, for a number kept over a restart of NERV: it stays the same when the process
 * becomes another program (exec). Null: there is no such process; undefined: `ps` could not tell.
 */
export function processStarted(pid: number): Promise<string | null | undefined> {
  return new Promise((resolve) => {
    const env = { ...process.env, ...START_ENV };
    execFile('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 10_000, env }, (err, out) => {
      if (!err) return resolve(out.trim() || undefined);
      // It ends with 1 and prints nothing for a number no process has.
      resolve(err.code === 1 && !out.trim() ? null : undefined);
    });
  });
}

const signal = (pids: number[], sig: NodeJS.Signals) => {
  for (const pid of pids)
    try {
      process.kill(pid, sig);
    } catch {
      // already gone
    }
};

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
  private readonly known = new Map<number, string>();
  private timer: NodeJS.Timeout | undefined;
  private sampling: Promise<void> = Promise.resolve();
  private readonly rootPid: number;
  private readonly psPath: string;
  /** False once the process table could not be read: what the job left running is then unknown. */
  tracked = true;
  /** Whether the job has not been seen to end: until then nobody else can have its number. */
  private readonly runs: () => boolean;
  private rootStarted: string | undefined;
  private readonly group: { readonly endedAt: number | undefined } | undefined;
  /**
   * `group`: the job leads a process group, whose members count as its descendants also with their parent gone. With the
   * job gone, its number names that group only while a process of the job is in it, or for one started before `endedAt`.
   */
  constructor(
    rootPid: number,
    psPath: string,
    runs: () => boolean,
    { intervalMs = 100, group }: { intervalMs?: number; group?: { readonly endedAt: number | undefined } } = {},
  ) {
    this.rootPid = rootPid;
    this.psPath = psPath;
    this.runs = runs;
    this.group = group;
    this.timer = setInterval(() => void this.sample(), intervalMs);
    this.timer.unref();
    void this.sample();
  }
  /** Adds the job's descendants; returns how many were new, or null when the table could not be read. */
  sample(): Promise<number | null> {
    const next = this.sampling.then(async () => {
      const table = await listProcesses(this.psPath);
      // A failed listing keeps what is known: it never counts as "everything ended".
      if (!table) {
        this.tracked = false;
        return null;
      }
      let added = 0;
      const live = new Map(table.map((e) => [e.pid, e.started]));
      for (const [pid, started] of this.known) if (live.get(pid) !== started) this.known.delete(pid);
      const root = live.get(this.rootPid);
      const runs = this.runs();
      if (runs) this.rootStarted ??= root;
      const own = runs || (root !== undefined && root === this.rootStarted);
      const parents = new Set([...(own ? [this.rootPid] : []), ...this.known.keys()]);
      let held = own || table.some((e) => e.pgid === this.rootPid && this.known.has(e.pid));
      const inGroup = (e: ProcessEntry) =>
        this.group !== undefined &&
        e.pgid === this.rootPid &&
        (held || (this.group.endedAt !== undefined && Date.parse(e.started) <= this.group.endedAt));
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
      return added;
    });
    this.sampling = next.then(() => undefined);
    return next;
  }
  /** The known descendants still running (`outsideGroup`: not in the job's process group); null: no table read. */
  async running(outsideGroup = false): Promise<number[] | null> {
    const table = await listProcesses(this.psPath);
    if (!table) {
      this.tracked = false;
      return null;
    }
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
 * one that had lost its parent before that and is in a group of its own is not found. `endedAt`: when the agent ended, if
 * it had before the stop.
 */
export async function endAgent(
  child: ChildProcess,
  graceMs: number,
  psPath = '/bin/ps',
  endedAt?: number,
): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  const runs = () => child.exitCode === null && child.signalCode === null;
  const tracker = new DescendantTracker(pid, psPath, runs, { intervalMs: 250, group: { endedAt } });
  await tracker.sample();
  // The group by its number only while the agent runs: afterwards it can be another program's.
  const others = (await tracker.running(true)) ?? [];
  if (runs()) signal([-pid, ...others], 'SIGTERM');
  else signal((await tracker.running()) ?? [], 'SIGTERM');
  for (const until = Date.now() + graceMs; Date.now() < until;) {
    if (!runs() && (await tracker.running())?.length === 0) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  if (runs()) signal([-pid], 'SIGKILL');
  await tracker.endAll();
}
