/**
 * F-130-T32: the Kaji line's topology map on the workspace, framework-free: a port of the old dashboard's map
 * (live.js applyBases and pulseHeartbeats, dashboard.js initMap, isolines, telegramRoutes and drawTelegram's model).
 * Each base gets a spot from its ID, the same on every reload; routes run to the main base and a quieter mesh line joins
 * the peers; Midori (Telegram) is a round channel at the right edge joined to the bases it routes through. The canvas
 * drawing is web/src/bases-map.ts.
 */
import { telegramApiState } from './bases-view.ts';

export type MapStatus = 'online' | 'standby' | 'offline';
export type MeshState = 'ok' | 'warn' | 'unreported';
export interface MapBase {
  id: string;
  name: string;
  lat: number;
  lon: number;
  main: boolean;
  self: boolean;
  status: MapStatus;
}
export interface MapLink {
  from: string;
  to: string;
  kind: 'route' | 'mesh';
  /** A mesh line's state from both peers' own reports. */
  mesh?: MeshState;
}
export interface MapModel {
  bases: MapBase[];
  links: MapLink[];
  /** Midori's state, the bases its route lines start from and the Telegram routes reported. */
  midori: { status: 'responding' | 'failed' | 'unknown'; origins: string[]; routes: number };
}

type Entry = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function entries(body: unknown): Entry[] {
  return (Array.isArray(body) ? body : []).filter(
    (b): b is Entry => !!b && typeof b === 'object' && typeof (b as Entry).baseId === 'string',
  );
}

/** FNV-1a of a base ID: its spot on the map. */
function seed(id: string): number {
  let h = 2166136261;
  for (const c of id) {
    h ^= c.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

/** The Telegram routes the map draws: fresh reports from online, enrolled bases with a working channel. */
function telegramRoutes(bases: Entry[]): Entry[] {
  return bases.filter((b) => {
    const c = b.channel as Entry | null | undefined;
    return (
      b.channelFresh === true &&
      b.online === true &&
      b.status === 'enrolled' &&
      !!c &&
      ['local', 'local-fallback', 'via-main'].includes(str(c.mode))
    );
  });
}

/** GET /api/bases as the map's bases, lines and Midori; with no enrolled base, this machine alone. */
export function basesMap(body: unknown, now: number): MapModel {
  const enrolled = entries(body).filter((b) => b.status !== 'revoked');
  if (!enrolled.length)
    return {
      bases: [{ id: 'local', name: 'NERV', lat: 35.236, lon: 138.985, main: false, self: true, status: 'online' }],
      links: [],
      midori: { status: 'unknown', origins: [], routes: 0 },
    };
  const self = enrolled.find((b) => b.self) ?? enrolled[0]!;
  const others = enrolled.filter((b) => b !== self);
  const place = (b: Entry, i: number): [number, number] => {
    if (b === self) return [35.236, 138.985];
    const h = seed(str(b.baseId));
    const a = 2 * Math.PI * ((h % 3600) / 3600 + i / Math.max(3, others.length));
    const r = 0.6 + ((h >>> 12) % 400) / 1000;
    return [35.236 + 0.09 * r * Math.sin(a), 138.985 + 0.2 * r * Math.cos(a)];
  };
  const toBase = (b: Entry, i: number): MapBase => {
    const [lat, lon] = place(b, i);
    const health = b.health as { state?: string } | null | undefined;
    return {
      id: str(b.baseId),
      name: str(b.name),
      lat,
      lon,
      main: b.main === true,
      self: b === self,
      status: !b.online ? 'offline' : health?.state === 'degraded' ? 'standby' : 'online',
    };
  };
  const bases = [toBase(self, 0), ...others.map(toBase)];
  const links: MapLink[] = [];
  const main = enrolled.find((b) => b.main);
  if (main) {
    for (const b of enrolled) if (b !== main) links.push({ from: str(b.baseId), to: str(main.baseId), kind: 'route' });
    const peers = enrolled.filter((b) => b !== main);
    for (let i = 0; i < peers.length; i++)
      for (let j = i + 1; j < peers.length; j++) {
        const pa = peers[i]!,
          pb = peers[j]!;
        const ra = pa.reachable,
          rb = pb.reachable;
        const mesh: MeshState =
          !Array.isArray(ra) || !Array.isArray(rb)
            ? 'unreported'
            : ra.includes(pb.baseId) && rb.includes(pa.baseId)
              ? 'ok'
              : 'warn';
        links.push({ from: str(pa.baseId), to: str(pb.baseId), kind: 'mesh', mesh });
      }
  } else {
    for (let i = 0; i < enrolled.length; i++)
      for (let j = i + 1; j < enrolled.length; j++)
        links.push({ from: str(enrolled[i]!.baseId), to: str(enrolled[j]!.baseId), kind: 'route' });
  }
  const routes = telegramRoutes(enrolled);
  const origins = [
    ...new Set(
      routes.map((b) => {
        const c = b.channel as Entry;
        return c.mode === 'via-main' ? str(c.destination) : str(b.baseId);
      }),
    ),
  ];
  const states = origins.map((id) => {
    const b = enrolled.find((x) => x.baseId === id);
    return b ? telegramApiState(b, now) : 'unknown';
  });
  const status = states.includes('responding') ? 'responding' : states.includes('failed') ? 'failed' : 'unknown';
  return { bases, links, midori: { status, origins, routes: routes.length } };
}

/**
 * The heartbeats heard since the last read: a peer whose last-seen time moved sends a packet to this base. `heard`
 * keeps each base's last-seen time between reads.
 */
export function heartbeats(body: unknown, heard: Map<string, string>): { from: string; to: string }[] {
  const list = entries(body).filter((b) => b.status !== 'revoked');
  const self = list.find((b) => b.self);
  const out: { from: string; to: string }[] = [];
  for (const b of list) {
    const seen = str(b.lastSeen);
    if (b.self || !seen) continue;
    const before = heard.get(str(b.baseId));
    if (before && before !== seen && self && b.online) out.push({ from: str(b.baseId), to: str(self.baseId) });
    heard.set(str(b.baseId), seen);
  }
  return out;
}

/** The map's projection: a window around the bases, shaped to the canvas, east-west scaled by cos(latitude). */
export function projection(bases: MapBase[], w: number, h: number): (lon: number, lat: number) => [number, number] {
  const lats = bases.map((b) => b.lat),
    lons = bases.map((b) => b.lon);
  const lat0 = (Math.min(...lats) + Math.max(...lats)) / 2,
    lon0 = (Math.min(...lons) + Math.max(...lons)) / 2;
  const k = Math.cos((lat0 * Math.PI) / 180);
  const latSpan = Math.max(0.12, (Math.max(...lats) - Math.min(...lats)) * 1.7);
  const lonSpan = Math.max((latSpan * w) / h / k, (Math.max(...lons) - Math.min(...lons)) * 1.6);
  return (lon, lat) => [
    (w - 72) / 2 + ((lon - lon0) / lonSpan) * (w - 88),
    h / 2 - ((lat - lat0) / latSpan) * (h - 24),
  ];
}

function noise(x: number, y: number): number {
  return (
    Math.sin(x * 0.021 + 1.3) * Math.cos(y * 0.027) +
    0.6 * Math.sin(x * 0.051 + y * 0.034) +
    0.35 * Math.cos(x * 0.093 - y * 0.071 + 2) +
    0.2 * Math.sin(x * 0.17 + y * 0.13)
  );
}

/**
 * The terrain's contour lines (marching squares over rolling noise, a ridge of hills and a shared valley), one flat
 * list of segments per level: [x1, y1, x2, y2, …] in canvas units.
 */
export function contours(w: number, h: number): number[][] {
  const peaks = [
    [0.18, 0.22, 0.13],
    [0.42, 0.18, 0.11],
    [0.63, 0.3, 0.12],
    [0.86, 0.2, 0.1],
    [0.3, 0.78, 0.1],
    [0.74, 0.82, 0.12],
    [0.95, 0.62, 0.09],
  ] as const;
  const height = (x: number, y: number) => {
    const u = x / w,
      v = y / h;
    let z = (0.28 * (noise(x * 1.6, y * 1.6) + 2.2)) / 4.4;
    for (const [px, py, r] of peaks) z += 0.55 * Math.exp(-((u - px) ** 2 + (((v - py) * h) / w) ** 2) / (2 * r * r));
    const valley = 0.52 + 0.12 * Math.sin(u * 7.5 + 0.8);
    return z - 0.32 * Math.exp(-((v - valley) ** 2) / 0.012);
  };
  const cell = 3,
    gw = Math.ceil(w / cell) + 1,
    gh = Math.ceil(h / cell) + 1;
  const vals = new Float64Array(gw * gh);
  let lo = Infinity,
    hi = -Infinity;
  for (let j = 0; j < gh; j++)
    for (let i = 0; i < gw; i++) {
      const z = height(i * cell, j * cell);
      vals[j * gw + i] = z;
      lo = Math.min(lo, z);
      hi = Math.max(hi, z);
    }
  for (let q = 0; q < vals.length; q++) vals[q] = (vals[q]! - lo) / (hi - lo);
  const levels: number[][] = [];
  for (let th = 0.06; th < 1; th += 0.055) {
    const out: number[] = [];
    const t = (a: number, b: number) => (th - a) / (b - a);
    const seg = (p: number[], q: number[]) => out.push(p[0]!, p[1]!, q[0]!, q[1]!);
    for (let j = 0; j < gh - 1; j++)
      for (let i = 0; i < gw - 1; i++) {
        const a = vals[j * gw + i]!,
          b = vals[j * gw + i + 1]!,
          c = vals[(j + 1) * gw + i + 1]!,
          d = vals[(j + 1) * gw + i]!;
        const k = (a > th ? 8 : 0) | (b > th ? 4 : 0) | (c > th ? 2 : 0) | (d > th ? 1 : 0);
        if (k === 0 || k === 15) continue;
        const x = i * cell,
          y = j * cell;
        const top = [x + cell * t(a, b), y],
          right = [x + cell, y + cell * t(b, c)],
          bottom = [x + cell * t(d, c), y + cell],
          left = [x, y + cell * t(a, d)];
        if (k === 1 || k === 14) seg(left, bottom);
        else if (k === 2 || k === 13) seg(bottom, right);
        else if (k === 3 || k === 12) seg(left, right);
        else if (k === 4 || k === 11) seg(top, right);
        else if (k === 6 || k === 9) seg(top, bottom);
        else if (k === 7 || k === 8) seg(left, top);
        else if (k === 5) {
          seg(top, right);
          seg(left, bottom);
        } else {
          seg(left, top);
          seg(bottom, right);
        }
      }
    levels.push(out);
  }
  return levels;
}

const LABEL = {
  en: (bases: number, routes: number) =>
    `Map: square bases (larger for main), a larger circle for this base, and a small round Midori (Telegram) channel; ${bases} bases, ${routes} reported Telegram routes. Phone receipt unknown.`,
  it: (bases: number, routes: number) =>
    `Mappa: basi quadrate (più grande la principale), un cerchio più grande per questa base e un piccolo canale tondo Midori (Telegram); ${bases} basi, ${routes} rotte Telegram segnalate. Ricezione sul telefono sconosciuta.`,
};

/** The map's accessible name, as the old map's. */
export function mapLabel(model: MapModel, language: 'en' | 'it'): string {
  return LABEL[language](model.bases.length, model.midori.routes);
}
