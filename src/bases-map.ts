/**
 * F-130-T32: the Kaji line's topology map on the workspace, for Bricks' bx-topology-map: the model of the old
 * dashboard's map (live.js applyBases and pulseHeartbeats, dashboard.js telegramRoutes) for GET /api/bases. Each base
 * gets a spot from its ID, the same on every reload; routes run to the main base and a mesh line joins each pair of
 * peers; Midori (Telegram) stands at the right edge, joined to the bases it routes through. Plain TypeScript.
 */
import { telegramApiState, type BasesLanguage } from './bases-view.ts';

type Tone = 'ok' | 'warn' | 'danger' | 'info' | 'neutral';
/** What bx-topology-map draws (its TopologyNode, TopologyLink and TopologyPacket): places in percent of the map. */
export interface MapNode {
  id: string;
  label: string;
  x: number;
  y: number;
  state: string;
  tone: Tone;
}
export interface MapLink {
  from: string;
  to: string;
  state: string;
  tone: Tone;
}
export interface MapPacket {
  id: string;
  from: string;
  to: string;
}

/** Midori's node: no base has this ID. */
export const MIDORI = 'midori';

const WORDS = {
  en: {
    label: (bases: number, routes: number) =>
      `Map of the bases: ${bases} bases, ${routes} reported Telegram routes. Phone receipt unknown.`,
    states: { ok: 'online', warn: 'degraded', neutral: 'offline' },
    main: 'main base',
    self: 'this machine',
    route: 'route',
    routeOff: 'route, base offline',
    mesh: { ok: 'heartbeats both ways', warn: 'heartbeats not both ways', neutral: 'heartbeats not reported' },
    midori: 'Midori',
    api: { responding: 'responding', failed: 'failed', unknown: 'state unknown' },
    telegram: 'Telegram route',
    linkTo: 'to',
    links: 'Links',
  },
  it: {
    label: (bases: number, routes: number) =>
      `Mappa delle basi: ${bases} basi, ${routes} rotte Telegram segnalate. Ricezione sul telefono sconosciuta.`,
    states: { ok: 'in linea', warn: 'degradata', neutral: 'non in linea' },
    main: 'base principale',
    self: 'questa macchina',
    route: 'rotta',
    routeOff: 'rotta, base non in linea',
    mesh: {
      ok: 'battiti nei due sensi',
      warn: 'battiti non nei due sensi',
      neutral: 'battiti non comunicati',
    },
    midori: 'Midori',
    api: { responding: 'risponde', failed: 'non funziona', unknown: 'stato sconosciuto' },
    telegram: 'rotta Telegram',
    linkTo: 'verso',
    links: 'Collegamenti',
  },
} as const;

export interface BasesMap {
  label: string;
  labels: { linkTo: string; links: string };
  nodes: MapNode[];
  links: MapLink[];
}

type Entry = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** The enrolled bases of an answer. */
function enrolledOf(body: unknown): Entry[] {
  return (Array.isArray(body) ? body : []).filter(
    (b): b is Entry =>
      !!b && typeof b === 'object' && typeof (b as Entry).baseId === 'string' && (b as Entry).status !== 'revoked',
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

/** The bases with a working Telegram channel: fresh reports from online bases. */
function telegramRoutes(bases: Entry[]): Entry[] {
  return bases.filter(
    (b) =>
      b.channelFresh === true &&
      b.online === true &&
      b.status === 'enrolled' &&
      ['local', 'local-fallback', 'via-main'].includes(str((b.channel as Entry | null | undefined)?.mode)),
  );
}

/** GET /api/bases as the map's nodes and links; null with no enrolled base: there is no network to draw. */
export function basesMap(body: unknown, now: number, language: BasesLanguage): BasesMap | null {
  const w = WORDS[language];
  const enrolled = enrolledOf(body);
  if (!enrolled.length) return null;
  const self = enrolled.find((b) => b.self) ?? enrolled[0]!;
  const others = enrolled.filter((b) => b !== self);
  // This base in the middle; the others around it, each at its ID's angle and distance, spread by their order.
  const node = (b: Entry, x: number, y: number): MapNode => {
    const health = b.health as { state?: string } | null | undefined;
    const tone = !b.online ? 'neutral' : health?.state === 'degraded' ? 'warn' : 'ok';
    const marks = [w.states[tone], b.main ? w.main : '', b === self ? w.self : ''];
    return {
      id: str(b.baseId),
      label: str(b.name) || str(b.baseId),
      x,
      y,
      state: marks.filter(Boolean).join(' · '),
      tone,
    };
  };
  const nodes = [
    node(self, 42, 50),
    ...others.map((b, i) => {
      const h = seed(str(b.baseId));
      const angle = 2 * Math.PI * ((h % 3600) / 3600 / Math.max(3, others.length) + i / Math.max(3, others.length));
      const reach = 0.75 + ((h >>> 12) % 250) / 1000;
      return node(b, 42 + 32 * reach * Math.cos(angle), 50 - 36 * reach * Math.sin(angle));
    }),
  ];
  const links: MapLink[] = [];
  const route = (from: Entry, to: Entry) => {
    const up = !!from.online && !!to.online;
    links.push({
      from: str(from.baseId),
      to: str(to.baseId),
      state: up ? w.route : w.routeOff,
      tone: up ? 'info' : 'neutral',
    });
  };
  const main = enrolled.find((b) => b.main);
  const peers = enrolled.filter((b) => b !== main);
  if (main) for (const b of peers) route(b, main);
  peers.forEach((a, i) => {
    for (const b of peers.slice(i + 1)) {
      if (!main) {
        route(a, b);
        continue;
      }
      const tone =
        !Array.isArray(a.reachable) || !Array.isArray(b.reachable)
          ? 'neutral'
          : a.reachable.includes(b.baseId) && b.reachable.includes(a.baseId)
            ? 'ok'
            : 'warn';
      links.push({ from: str(a.baseId), to: str(b.baseId), state: w.mesh[tone], tone });
    }
  });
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
  const api = states.includes('responding') ? 'responding' : states.includes('failed') ? 'failed' : 'unknown';
  const tone = ({ responding: 'ok', failed: 'danger', unknown: 'neutral' } as const)[api];
  nodes.push({ id: MIDORI, label: w.midori, x: 86, y: 50, state: w.api[api], tone });
  for (const from of origins) links.push({ from, to: MIDORI, state: `${w.telegram}, ${w.api[api]}`, tone });
  return {
    label: w.label(enrolled.length, routes.length),
    labels: { linkTo: w.linkTo, links: w.links },
    nodes,
    links,
  };
}

/**
 * The heartbeats heard since the last read: a peer whose last-seen time moved sends a packet to this base. `heard`
 * keeps each base's last-seen time between reads.
 */
export function heartbeats(body: unknown, heard: Map<string, string>): MapPacket[] {
  const bases = enrolledOf(body);
  const self = bases.find((b) => b.self);
  const out: MapPacket[] = [];
  for (const b of bases) {
    const id = str(b.baseId),
      seen = str(b.lastSeen);
    if (b.self || !seen) continue;
    const before = heard.get(id);
    if (before && before !== seen && self && b.online)
      out.push({ id: `${id}@${seen}`, from: id, to: str(self.baseId) });
    heard.set(id, seen);
  }
  return out;
}
