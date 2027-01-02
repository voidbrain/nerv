import { execFile } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, statfsSync } from 'node:fs';
import { cpus, loadavg, platform, totalmem } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

/**
 * F-215-T01: one usage sample of this host (CPU, GPU, memory, disks) for GET /api/host-usage. Plain TypeScript, no
 * framework. A value it cannot read is null and `reasons` says why, keyed by its path ('gpu', 'memory.swap'): never 0.
 * GPU on Apple Silicon comes from `ioreg` without sudo; `powermetrics` would add residency and power but needs root, so
 * it is not used. One sample spawns ioreg, vm_stat and two sysctl reads (about 60–100 ms on the Mac), so it is cached
 * for 2 s and shared by every caller; nothing samples while no one asks.
 */
export const HOST_USAGE_CACHE_MS = 2_000;
export const HOST_USAGE_COMMAND_TIMEOUT_MS = 2_000;
export const NO_POWERMETRICS =
  'GPU residency, frequency and power need sudo powermetrics, which NERV does not run; utilisation comes from ioreg';

export interface CpuUsage {
  /** os.loadavg(): 1, 5 and 15 minutes. */
  load: [number, number, number];
  /** Busy % per core since the previous sample; null on the first sample. */
  cores: number[] | null;
}
export interface GpuUsage {
  devicePercent: number | null;
  rendererPercent: number | null;
  tilerPercent: number | null;
  /** Unified memory the GPU holds ('In use system memory'). */
  inUseBytes: number | null;
}
export interface MemoryUsage {
  totalBytes: number;
  usedBytes: number | null;
  /** macOS kern.memorystatus_vm_pressure_level as a word; Linux PSI 'some avg10' in %. */
  pressure: { level: 'normal' | 'warn' | 'critical' } | { someAvg10: number } | null;
  swap: { totalBytes: number; usedBytes: number } | null;
}
export interface DiskUsage {
  mount: string;
  sizeBytes: number;
  freeBytes: number;
  availableBytes: number;
}
export interface HostUsage {
  at: string;
  cpu: CpuUsage;
  gpu: GpuUsage | null;
  memory: MemoryUsage;
  disks: DiskUsage[] | null;
  /** Why a null value is null, by its path. */
  reasons: Record<string, string>;
  note: string;
}

/** F-215-T03: one other base for the Dashboard panel: its last sample (null until one arrived) and when it arrived here. */
export interface BaseUsageRow {
  baseId: string;
  name: string;
  usage: HostUsage | null;
  receivedAt: string | null;
}
/** Each other enrolled base with the last sample heard of it (a base that sent none yet has usage null). */
export function baseUsageRows(
  bases: readonly { baseId: string; name: string; self: boolean; status: string }[],
  heard: Record<string, { usage: HostUsage; receivedAt: string }>,
): BaseUsageRow[] {
  return bases
    .filter((b) => !b.self && b.status === 'enrolled')
    .map((b) => ({
      baseId: b.baseId,
      name: b.name,
      usage: heard[b.baseId]?.usage ?? null,
      receivedAt: heard[b.baseId]?.receivedAt ?? null,
    }));
}
/** GET /api/host-usage: this host's sample, and on the main base each other base's last one. */
export type HostUsageReply = HostUsage & { bases: BaseUsageRow[] };

type CpuTimes = { idle: number; total: number }[];
export interface HostUsageSources {
  platform: NodeJS.Platform;
  now(): number;
  loadavg(): number[];
  cpuTimes(): CpuTimes;
  totalmem(): number;
  /** Runs a command with execFile and the 2 s timeout; rejects on failure. */
  run(cmd: string, args: string[]): Promise<string>;
  readFile(path: string): string;
  /** Local volumes to measure. */
  mounts(): string[];
  statfs(path: string): { bsize: number; blocks: number; bfree: number; bavail: number };
}

const PSEUDO_LINUX = new Set(['squashfs']);

function defaultSources(): HostUsageSources {
  const exec = promisify(execFile);
  const os = platform();
  return {
    platform: os,
    now: () => Date.now(),
    loadavg,
    cpuTimes: () => cpus().map(({ times: t }) => ({ idle: t.idle, total: t.user + t.nice + t.sys + t.irq + t.idle })),
    totalmem,
    run: async (cmd, args) =>
      (await exec(cmd, args, { encoding: 'utf8', timeout: HOST_USAGE_COMMAND_TIMEOUT_MS, maxBuffer: 4 << 20 })).stdout,
    readFile: (path) => readFileSync(path, 'utf8'),
    mounts: () => (os === 'darwin' ? macMounts() : linuxMounts(readFileSync('/proc/mounts', 'utf8'))),
    statfs: (path) => statfsSync(path),
  };
}

/** macOS: `/` and each volume under /Volumes that is neither a symlink (the boot volume's alias) nor a system snapshot. */
function macMounts(): string[] {
  let names: string[] = [];
  try {
    names = readdirSync('/Volumes');
  } catch {
    // No /Volumes: only the root volume.
  }
  return [
    '/',
    ...names
      .filter((n) => !n.startsWith('com.apple.') && !n.startsWith('.'))
      .map((n) => join('/Volumes', n))
      .filter((p) => {
        try {
          return !lstatSync(p).isSymbolicLink();
        } catch {
          return false;
        }
      }),
  ];
}

/** Linux: the block-device mounts of /proc/mounts, without pseudo file systems and snap images. */
export function linuxMounts(procMounts: string): string[] {
  const seen = new Set<string>();
  for (const line of procMounts.split('\n')) {
    const [device, mount, type] = line.split(' ');
    if (!device?.startsWith('/dev/') || !mount || !type || PSEUDO_LINUX.has(type)) continue;
    seen.add(mount.replace(/\\040/g, ' '));
  }
  return [...seen];
}

/** `ioreg -r -d 1 -w 0 -c IOAccelerator`: the PerformanceStatistics values, or null when the block is missing. */
export function parseIoreg(out: string): GpuUsage | null {
  const block = /"PerformanceStatistics"\s*=\s*\{([^}]*)\}/.exec(out)?.[1];
  if (block === undefined) return null;
  const value = (key: string) => {
    const m = new RegExp(`"${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"=(\\d+)`).exec(block);
    return m ? Number(m[1]) : null;
  };
  return {
    devicePercent: value('Device Utilization %'),
    rendererPercent: value('Renderer Utilization %'),
    tilerPercent: value('Tiler Utilization %'),
    inUseBytes: value('In use system memory'),
  };
}

/** `vm_stat`: active + wired + compressed pages times the header's page size, in bytes. */
export function parseVmStat(out: string): number | null {
  const size = /page size of (\d+) bytes/.exec(out)?.[1];
  const pages = (label: string) => {
    const m = new RegExp(`^${label}:\\s+(\\d+)\\.`, 'm').exec(out);
    return m ? Number(m[1]) : null;
  };
  const active = pages('Pages active'),
    wired = pages('Pages wired down'),
    compressed = pages('Pages occupied by compressor');
  if (!size || active === null || wired === null || compressed === null) return null;
  return (active + wired + compressed) * Number(size);
}

const PRESSURE_LEVELS: Record<string, 'normal' | 'warn' | 'critical'> = { '1': 'normal', '2': 'warn', '4': 'critical' };
export function parsePressureLevel(out: string): 'normal' | 'warn' | 'critical' | null {
  return PRESSURE_LEVELS[out.trim()] ?? null;
}

const UNIT: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
/** `sysctl -n vm.swapusage`: "total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)". */
export function parseSwapUsage(out: string): { totalBytes: number; usedBytes: number } | null {
  const amount = (key: string) => {
    const m = new RegExp(`${key} = ([\\d.]+)([KMGT])`).exec(out);
    return m ? Math.round(Number(m[1]) * UNIT[m[2]!]!) : null;
  };
  const total = amount('total'),
    used = amount('used');
  return total === null || used === null ? null : { totalBytes: total, usedBytes: used };
}

/** /proc/meminfo in bytes: used is MemTotal − MemAvailable; swap from SwapTotal and SwapFree. */
export function parseMeminfo(out: string): {
  usedBytes: number | null;
  swap: { totalBytes: number; usedBytes: number } | null;
} {
  const kb = (key: string) => {
    const m = new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(out);
    return m ? Number(m[1]) * 1024 : null;
  };
  const total = kb('MemTotal'),
    available = kb('MemAvailable'),
    swapTotal = kb('SwapTotal'),
    swapFree = kb('SwapFree');
  return {
    usedBytes: total === null || available === null ? null : total - available,
    swap: swapTotal === null || swapFree === null ? null : { totalBytes: swapTotal, usedBytes: swapTotal - swapFree },
  };
}

/** /proc/pressure/memory: the 'some' line's avg10, in %. */
export function parsePsi(out: string): number | null {
  const m = /^some avg10=([\d.]+)/m.exec(out);
  return m ? Number(m[1]) : null;
}

const why = (e: unknown) => (e instanceof Error ? e.message.split('\n')[0]! : String(e));

/** Busy % per core between two cumulative os.cpus() readings. */
export function coreBusy(previous: CpuTimes, current: CpuTimes): number[] | null {
  if (previous.length !== current.length || current.length === 0) return null;
  return current.map((c, i) => {
    const total = c.total - previous[i]!.total,
      idle = c.idle - previous[i]!.idle;
    return total > 0 ? Math.round(((total - idle) / total) * 1000) / 10 : 0;
  });
}

/** A sampler with its own 2 s cache and previous CPU reading; readHostUsage() is the shared one. */
export function hostUsageSampler(sources: HostUsageSources = defaultSources()): () => Promise<HostUsage> {
  let previousCpu: CpuTimes | null = null;
  let cached: { at: number; sample: Promise<HostUsage> } | null = null;

  const sample = async (): Promise<HostUsage> => {
    const reasons: Record<string, string> = {};
    const attempt = async (key: string, cmd: string, args: string[]) => {
      try {
        return await sources.run(cmd, args);
      } catch (e) {
        reasons[key] = `${cmd} failed: ${why(e)}`;
        return null;
      }
    };
    const file = (key: string, path: string) => {
      try {
        return sources.readFile(path);
      } catch (e) {
        reasons[key] = `${path} unreadable: ${why(e)}`;
        return null;
      }
    };

    const times = sources.cpuTimes();
    const cores = previousCpu ? coreBusy(previousCpu, times) : null;
    if (!cores) reasons['cpu.cores'] = previousCpu ? 'core count changed' : 'first sample: no previous reading';
    previousCpu = times;
    const [l1 = 0, l5 = 0, l15 = 0] = sources.loadavg();

    let gpu: GpuUsage | null = null;
    const memory: MemoryUsage = { totalBytes: sources.totalmem(), usedBytes: null, pressure: null, swap: null };
    if (sources.platform === 'darwin') {
      const [ioreg, vm, level, swap] = await Promise.all([
        attempt('gpu', 'ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator']),
        attempt('memory.used', 'vm_stat', []),
        attempt('memory.pressure', 'sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']),
        attempt('memory.swap', 'sysctl', ['-n', 'vm.swapusage']),
      ]);
      if (ioreg !== null) {
        gpu = parseIoreg(ioreg);
        if (!gpu) reasons.gpu = 'ioreg shows no PerformanceStatistics';
      }
      if (vm !== null) {
        memory.usedBytes = parseVmStat(vm);
        if (memory.usedBytes === null) reasons['memory.used'] = 'vm_stat output not understood';
      }
      if (level !== null) {
        const word = parsePressureLevel(level);
        memory.pressure = word ? { level: word } : null;
        if (!word) reasons['memory.pressure'] = 'unknown pressure level';
      }
      if (swap !== null) {
        memory.swap = parseSwapUsage(swap);
        if (!memory.swap) reasons['memory.swap'] = 'vm.swapusage output not understood';
      }
    } else if (sources.platform === 'linux') {
      reasons.gpu = 'no GPU';
      const info = file('memory.used', '/proc/meminfo');
      if (info !== null) {
        const parsed = parseMeminfo(info);
        memory.usedBytes = parsed.usedBytes;
        memory.swap = parsed.swap;
        if (parsed.usedBytes === null) reasons['memory.used'] = '/proc/meminfo has no MemAvailable';
        if (!parsed.swap) reasons['memory.swap'] = '/proc/meminfo has no swap lines';
      } else reasons['memory.swap'] = reasons['memory.used']!;
      const psi = file('memory.pressure', '/proc/pressure/memory');
      if (psi !== null) {
        const avg = parsePsi(psi);
        memory.pressure = avg === null ? null : { someAvg10: avg };
        if (avg === null) reasons['memory.pressure'] = '/proc/pressure/memory output not understood';
      }
    } else {
      for (const key of ['gpu', 'memory.used', 'memory.pressure', 'memory.swap'])
        reasons[key] = `not read on ${sources.platform}`;
    }

    let disks: DiskUsage[] | null = [];
    try {
      for (const mount of sources.mounts()) {
        try {
          const s = sources.statfs(mount);
          disks.push({
            mount,
            sizeBytes: s.blocks * s.bsize,
            freeBytes: s.bfree * s.bsize,
            availableBytes: s.bavail * s.bsize,
          });
        } catch (e) {
          reasons[`disks.${mount}`] = `statfs failed: ${why(e)}`;
        }
      }
    } catch (e) {
      disks = null;
      reasons.disks = `mounts unreadable: ${why(e)}`;
    }

    return {
      at: new Date(sources.now()).toISOString(),
      cpu: { load: [l1, l5, l15], cores },
      gpu,
      memory,
      disks,
      reasons,
      note: NO_POWERMETRICS,
    };
  };

  return () => {
    const now = sources.now();
    if (!cached || now - cached.at >= HOST_USAGE_CACHE_MS) cached = { at: now, sample: sample() };
    return cached.sample;
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, max = 1e15): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;
const numOrNull = (v: unknown, max?: number): v is number | null => v === null || num(v, max);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ');

/**
 * F-215-T02: a usage sample heard from another base, kept only when every field is well-formed and bounded (at most 512
 * cores, 64 disks, 20 reasons); anything else drops the whole sample. Display text loses control characters.
 */
export function sanitizeHostUsage(value: unknown): HostUsage | undefined {
  if (!isObject(value)) return undefined;
  const { at, cpu, gpu, memory, disks, reasons, note } = value;
  if (!text(at, 40) || !Number.isFinite(Date.parse(at)) || !text(note, 300) || !isObject(cpu) || !isObject(memory))
    return undefined;
  const { load, cores } = cpu;
  if (!Array.isArray(load) || load.length !== 3 || !load.every((n) => num(n, 1e6))) return undefined;
  if (cores !== null && (!Array.isArray(cores) || cores.length > 512 || !cores.every((n) => num(n, 100))))
    return undefined;
  let cleanGpu: GpuUsage | null = null;
  if (gpu !== null) {
    if (
      !isObject(gpu) ||
      !numOrNull(gpu.devicePercent, 100) ||
      !numOrNull(gpu.rendererPercent, 100) ||
      !numOrNull(gpu.tilerPercent, 100) ||
      !numOrNull(gpu.inUseBytes)
    )
      return undefined;
    cleanGpu = {
      devicePercent: gpu.devicePercent,
      rendererPercent: gpu.rendererPercent,
      tilerPercent: gpu.tilerPercent,
      inUseBytes: gpu.inUseBytes,
    };
  }
  const { totalBytes, usedBytes, pressure, swap } = memory;
  if (!num(totalBytes) || !numOrNull(usedBytes)) return undefined;
  let cleanPressure: MemoryUsage['pressure'] = null;
  if (pressure !== null) {
    if (!isObject(pressure)) return undefined;
    if (pressure.level === 'normal' || pressure.level === 'warn' || pressure.level === 'critical')
      cleanPressure = { level: pressure.level };
    else if (num(pressure.someAvg10, 100)) cleanPressure = { someAvg10: pressure.someAvg10 };
    else return undefined;
  }
  let cleanSwap: MemoryUsage['swap'] = null;
  if (swap !== null) {
    if (!isObject(swap) || !num(swap.totalBytes) || !num(swap.usedBytes)) return undefined;
    cleanSwap = { totalBytes: swap.totalBytes, usedBytes: swap.usedBytes };
  }
  let cleanDisks: DiskUsage[] | null = null;
  if (disks !== null) {
    if (!Array.isArray(disks) || disks.length > 64) return undefined;
    cleanDisks = [];
    for (const d of disks) {
      if (!isObject(d) || !text(d.mount, 256) || !num(d.sizeBytes) || !num(d.freeBytes) || !num(d.availableBytes))
        return undefined;
      cleanDisks.push({
        mount: clean(d.mount),
        sizeBytes: d.sizeBytes,
        freeBytes: d.freeBytes,
        availableBytes: d.availableBytes,
      });
    }
  }
  if (!isObject(reasons) || Object.keys(reasons).length > 20) return undefined;
  const cleanReasons: Record<string, string> = {};
  for (const [k, v] of Object.entries(reasons)) {
    if (!text(k, 80) || !text(v, 300)) return undefined;
    cleanReasons[clean(k)] = clean(v);
  }
  return {
    at,
    cpu: { load: [load[0], load[1], load[2]], cores: cores as number[] | null },
    gpu: cleanGpu,
    memory: { totalBytes, usedBytes, pressure: cleanPressure, swap: cleanSwap },
    disks: cleanDisks,
    reasons: cleanReasons,
    note: clean(note),
  };
}

let shared: (() => Promise<HostUsage>) | undefined;
/** This host's sample, shared by every caller and cached for 2 s; created on first use, so nothing samples unasked. */
export function readHostUsage(): Promise<HostUsage> {
  shared ??= hostUsageSampler();
  return shared();
}
