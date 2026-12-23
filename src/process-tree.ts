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
      { maxBuffer: 8 * 1024 * 1024, timeout: 2000 },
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
 * sample. Best effort: a process that detaches and loses its parent between two samples is never seen. A pid is only
 * signalled while its start time matches.
 */
export class DescendantTracker {
  private readonly known = new Map<number, string>();
  private timer: NodeJS.Timeout | undefined;
  private sampling: Promise<void> = Promise.resolve();
  private readonly rootPid: number;
  private readonly psPath: string;
  /** False once the process table could not be read: what the job left running is then unknown. */
  tracked = true;
  /** `inGroup`: whether a process of the job's own process group counts as its descendant, also with its parent gone. */
  private readonly inGroup: (table: ProcessEntry[]) => boolean;
  constructor(
    rootPid: number,
    psPath: string,
    intervalMs = 100,
    inGroup: (table: ProcessEntry[]) => boolean = () => false,
  ) {
    this.inGroup = inGroup;
    this.rootPid = rootPid;
    this.psPath = psPath;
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
      const parents = new Set([this.rootPid, ...this.known.keys()]);
      const group = this.inGroup(table);
      for (let grew = true; grew;) {
        grew = false;
        for (const e of table)
          if (
            (parents.has(e.ppid) || (group && e.pgid === this.rootPid)) &&
            !parents.has(e.pid) &&
            e.pid !== process.pid
          ) {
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
    const first = (await this.running()) ?? [...this.known.keys()];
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
 * one that had lost its parent before that and is in a group of its own is not found.
 */
export async function endAgent(child: ChildProcess, graceMs: number, psPath = '/bin/ps'): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  const runs = () => child.exitCode === null && child.signalCode === null;
  // Once the agent has ended, another program can get its number.
  const tracker = new DescendantTracker(pid, psPath, 250, (table) => runs() || !table.some((e) => e.pid === pid));
  await tracker.sample();
  const elsewhere = (await tracker.running(true)) ?? [];
  if (runs()) signal([-pid], 'SIGTERM');
  else signal((await tracker.running()) ?? [], 'SIGTERM');
  signal(elsewhere, 'SIGTERM');
  for (const until = Date.now() + graceMs; Date.now() < until;) {
    if (!runs() && (await tracker.running())?.length === 0) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  // Without a process table only the group's number is left to go by.
  if (runs() || !tracker.tracked) signal([-pid], 'SIGKILL');
  await tracker.endAll();
}
