/**
 * B-436-T11: the nervous process does its work on one thread, so whatever runs there holds every answer, and after 5
 * seconds its callers give up. This says in the log what held it, for how long, and whether the Mac was overloaded.
 */
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { availableParallelism, loadavg } from 'node:os';
import { basename } from 'node:path';
import { rounds } from './watch-rounds.ts';
import { dispatchRpc, type RpcHandler } from './rpc.ts';

const LOOK_MS = 250;
/** Held for less than this, a call is still answered well within its 5 seconds. */
const HELD_MS = 2000;
const LINE_EVERY_MS = 60_000;
/** Longer than any hold: the Mac slept. */
const SLEPT_MS = 10 * 60_000;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const ownCpu = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

/** A command in one string: settings without quotes before it, then a bare name or one in a system folder. */
const ONE_STRING =
  /^\s*(?:[A-Za-z_]\w*=[^\s"'\\$`]*\s+)*(?:(?:\/usr|\/usr\/local|\/opt\/homebrew)?\/s?bin\/)?([\w.+-]+)(?:\s|$)/;

/** The program and its command word (`git rev-list`), never a path, a branch or another argument. */
export function syncChildName(file: string, args: readonly string[] | undefined): string {
  const program = /\s/.test(file) ? ONE_STRING.exec(file)?.[1] : /^[\w.+-]+$/.exec(basename(file))?.[0];
  if (!program) return 'a command';
  if (program !== 'git' && program !== 'gh') return program;
  const rest = [...(args ?? [])];
  while (rest[0]?.startsWith('-')) rest.splice(0, rest[0] === '-C' || rest[0] === '-c' ? 2 : 1);
  return rest[0] && /^[a-z][a-z-]{1,24}$/.test(rest[0]) ? `${program} ${rest[0]}` : program;
}

export class HeldWatch {
  private readonly log: (line: string) => void;
  private readonly now: () => number;
  private readonly cpu: () => number;
  private readonly load: () => string;
  /** What ran since the last look, by name, each without the parts inside it. */
  private parts = new Map<string, number>();
  /** For each part that runs now, how long the parts inside it took. */
  private readonly inner: number[] = [];
  private lookedAt: number;
  private cpuAt: number;
  private toldAt = -Infinity;
  private quiet = 0;

  constructor(
    log: (line: string) => void,
    {
      now = () => performance.now(),
      cpu = ownCpu,
      load = () => `${loadavg()[0]!.toFixed(1)} on ${availableParallelism()} cores`,
    } = {},
  ) {
    this.log = log;
    this.now = now;
    this.cpu = cpu;
    this.load = load;
    this.lookedAt = now();
    this.cpuAt = cpu();
  }

  /** Runs `work` and notes how long it held the thread; what it waits for later holds nothing. */
  readonly run = <T>(name: string, work: () => T): T => {
    const from = this.now();
    this.inner.push(0);
    try {
      return work();
    } finally {
      const took = this.now() - from;
      this.parts.set(name, (this.parts.get(name) ?? 0) + took - this.inner.pop()!);
      if (this.inner.length) this.inner[this.inner.length - 1]! += took;
    }
  };

  /** `dispatchRpc`, each call timed under its method. */
  readonly dispatch = (value: unknown, handler: RpcHandler): ReturnType<typeof dispatchRpc> =>
    dispatchRpc(value, (method, params) => this.run(method, () => handler(method, params)));

  /** Due every `LOOK_MS`: as late as the thread was held. */
  look(): void {
    const at = this.now();
    const cpu = this.cpu();
    const held = at - this.lookedAt - LOOK_MS;
    const used = cpu - this.cpuAt;
    const parts = [...this.parts].sort((a, b) => b[1] - a[1]);
    this.lookedAt = at;
    this.cpuAt = cpu;
    this.parts = new Map();
    if (held < HELD_MS || held > SLEPT_MS) return;
    if (at - this.toldAt < LINE_EVERY_MS) {
      this.quiet++;
      return;
    }
    const known = parts.reduce((sum, [, ms]) => sum + ms, 0);
    const named = parts.filter(([, ms]) => ms >= 100).slice(0, 4);
    const unknown = held - known;
    const what = [...named.map(([name, ms]) => `${name} ${seconds(ms)}`)];
    if (unknown >= 100) what.push(`not known ${seconds(unknown)}`);
    const more = this.quiet ? ` (${this.quiet} more since the last line)` : '';
    this.log(
      `The nervous process answered nobody for ${seconds(held)}: ${what.join(', ')}. ` +
        `It used ${seconds(used)} of processor time; load ${this.load()}.${more}`,
    );
    this.toldAt = at;
    this.quiet = 0;
  }
}

/** The watch of this process, for its whole life: it also times every child process that runs on the thread. */
export function watchThisProcess(log: (line: string) => void): HeldWatch {
  const watch = new HeldWatch(log);
  for (const name of ['execFileSync', 'spawnSync'] as const) {
    const run = childProcess[name] as (...args: unknown[]) => unknown;
    const timed = (...args: unknown[]) =>
      watch.run(syncChildName(String(args[0]), Array.isArray(args[1]) ? args[1].map(String) : undefined), () =>
        run(...args),
      );
    Object.assign(childProcess, { [name]: timed });
  }
  syncBuiltinESMExports();
  rounds('The watch of the nervous process', () => watch.look(), LOOK_MS).unref();
  return watch;
}
