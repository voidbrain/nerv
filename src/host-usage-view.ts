import type { HostUsage, HostUsageReply } from './host-usage.ts';

/** F-215-T03: what the Dashboard's host usage panel shows, from GET /api/host-usage (no framework: unit-tested). */

/** The panel asks this often (2–5 s) and only while it is on screen in a visible page. */
export const HOST_POLL_MS = 3_000;
/** The sparkline keeps the last 5 minutes, at most 150 samples a metric, in the browser. */
export const HOST_HISTORY_MS = 300_000;
export const HOST_HISTORY_MAX = 150;

/** The panel polls only while the page is visible and the panel is in view. */
export function shouldPoll(pageVisible: boolean, panelInView: boolean): boolean {
  return pageVisible && panelInView;
}

export interface HostWords {
  cpu: string;
  gpu: string;
  memory: string;
  /** "Disk" in front of a volume name. */
  disk: string;
  load: string;
  swap: string;
  pressure: { normal: string; warn: string; critical: string };
  /** In place of a reason the host gave none for. */
  unavailable: string;
  /** The first CPU sample has no per-core reading yet. */
  measuring: string;
  noGpu: string;
}

export interface MetricRow {
  /** Stable inside one host: 'cpu', 'gpu', 'memory', 'disk:/'. */
  id: string;
  label: string;
  value: number | null;
  limit: number;
  unit: string;
  detail: string;
}
export interface HostView {
  /** 'here' for this Mac, else the base id. */
  id: string;
  name: string;
  /** The sample's own time; null while a base has sent none. */
  at: string | null;
  /** True for a base that has not sent a sample yet. */
  waiting: boolean;
  metrics: MetricRow[];
}

const GB = 1024 ** 3;
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

/** A volume's name: a desktop auto-mount (/media/<user>/<label>) shows its label only, never the user. */
export function diskName(mount: string): string {
  const auto = /^\/(?:run\/)?media\/[^/]+\/(.+)$/.exec(mount);
  return auto ? auto[1]! : mount;
}

const reasonOf = (u: HostUsage, path: string, fallback: string) => {
  const r = u.reasons[path];
  return typeof r === 'string' && r ? r : fallback;
};

/** The metrics of one host's sample; a missing value is null and says why in `detail`. */
export function metricRows(u: HostUsage, words: HostWords): MetricRow[] {
  const rows: MetricRow[] = [];
  const cores = u.cpu.cores;
  rows.push({
    id: 'cpu',
    label: words.cpu,
    value: cores?.length ? round(cores.reduce((a, b) => a + b, 0) / cores.length) : null,
    limit: 100,
    unit: '%',
    detail: cores?.length
      ? `${words.load} ${u.cpu.load.map((l) => round(l, 2)).join(' · ')}`
      : reasonOf(u, 'cpu.cores', words.measuring),
  });
  const gpu = u.gpu?.devicePercent ?? null;
  rows.push({
    id: 'gpu',
    label: words.gpu,
    value: gpu === null ? null : round(gpu),
    limit: 100,
    unit: '%',
    detail:
      gpu === null
        ? reasonOf(u, u.gpu ? 'gpu.devicePercent' : 'gpu', words.noGpu)
        : u.gpu?.inUseBytes != null
          ? `${round(u.gpu.inUseBytes / GB)} GB`
          : '',
  });
  const used = u.memory.usedBytes;
  const bits: string[] = [];
  const p = u.memory.pressure;
  if (p) bits.push('level' in p ? words.pressure[p.level] : `PSI ${round(p.someAvg10)} %`);
  if (u.memory.swap) bits.push(`${words.swap} ${round(u.memory.swap.usedBytes / GB)} GB`);
  rows.push({
    id: 'memory',
    label: words.memory,
    value: used === null ? null : round(used / GB),
    limit: round(u.memory.totalBytes / GB),
    unit: 'GB',
    detail: used === null ? reasonOf(u, 'memory.used', words.unavailable) : bits.join(' · '),
  });
  if (u.disks === null)
    rows.push({
      id: 'disk',
      label: words.disk,
      value: null,
      limit: 1,
      unit: 'GB',
      detail: reasonOf(u, 'disks', words.unavailable),
    });
  else
    for (const d of u.disks)
      rows.push({
        id: `disk:${d.mount}`,
        label: `${words.disk} ${diskName(d.mount)}`,
        value: round((d.sizeBytes - d.availableBytes) / GB),
        limit: round(d.sizeBytes / GB),
        unit: 'GB',
        detail: '',
      });
  return rows;
}

/** The Mac first, then each base by name (as the main base lists them). */
export function hostViews(reply: HostUsageReply, here: string, words: HostWords): HostView[] {
  const bases = [...reply.bases].sort((a, b) => a.name.localeCompare(b.name));
  return [
    { id: 'here', name: here, at: reply.at, waiting: false, metrics: metricRows(reply, words) },
    ...bases.map((b) => ({
      id: b.baseId,
      name: b.name,
      at: b.usage?.at ?? null,
      waiting: b.usage === null,
      metrics: b.usage ? metricRows(b.usage, words) : [],
    })),
  ];
}

export interface HistoryPoint {
  t: number;
  v: number | null;
}
export type HostHistory = ReadonlyMap<string, readonly HistoryPoint[]>;

/** Adds one sample per metric (a key is `host/metric`); drops points older than 5 minutes and keeps at most 150. */
export function remember(history: HostHistory, views: readonly HostView[], now: number): HostHistory {
  const next = new Map<string, readonly HistoryPoint[]>();
  for (const h of views)
    for (const m of h.metrics) {
      const key = `${h.id}/${m.id}`;
      const kept = (history.get(key) ?? []).filter((p) => now - p.t <= HOST_HISTORY_MS);
      next.set(key, [...kept, { t: now, v: m.value }].slice(-HOST_HISTORY_MAX));
    }
  return next;
}

/** The values the meter's sparkline draws, oldest first. */
export const sparkValues = (history: HostHistory, host: string, metric: string): (number | null)[] =>
  (history.get(`${host}/${metric}`) ?? []).map((p) => p.v);
