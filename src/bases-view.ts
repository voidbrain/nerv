/**
 * F-130-T30: NERV bases (the Kaji line) on the workspace: the rows and words of the old dashboard's base list (live.js
 * renderBases and channelLine, dashboard.js telegramApiState) for GET /api/bases. Plain TypeScript, no framework.
 */
import { formatDate } from './dates.ts';

export type BasesLanguage = 'en' | 'it';
export type BaseTone = 'ok' | 'warn' | 'muted';

export interface BaseRow {
  id: string;
  title: string;
  tone: BaseTone;
  main: boolean;
  /** "online", "degraded" or "offline", in words. */
  state: string;
  where: string;
  notes: string[];
  telegram: { text: string; tone?: BaseTone }[];
}

const WORDS = {
  en: {
    eva: 'NERV bases · Kaji line',
    simple: 'Machines · mesh',
    bases: 'Bases',
    chronicle: 'Chronicle',
    chronicleSub: 'Recorded agency milestones',
    chroniclePlanned: 'Planned: entries will appear here from recorded registry, pilot and route milestones.',
    online: (n: number, of: number) => `${n}/${of} online`,
    midori: (s: string) => `Midori ${s}`,
    states: { ok: 'online', warn: 'degraded', muted: 'offline' } as Record<BaseTone, string>,
    main: 'MAIN',
    mainWhat: 'Main base selected in the signed registry',
    thisMachine: 'this machine',
    local: 'local',
    key: (k: string) => `key ${k}`,
    version: (v: string) => `version ${v}`,
    never: 'never heard',
    seenSeconds: (s: number) => `seen ${s} s ago`,
    seenMinutes: (m: number) => `last seen ${m} min ago`,
    seenOn: (d: string) => `last seen ${d}`,
    oldVersion: 'health not reported (that base runs an older version)',
    none: 'No Kaji line yet: enrol your bases (INSTALL, Kaji line) to see them here.',
    revoked: (n: number) => `Revoked (${n})`,
    tgUnreported: 'Telegram · state not reported',
    modes: {
      'via-main': 'via main',
      'local-fallback': 'local fallback',
      local: 'local channel',
      unavailable: 'unavailable · not configured',
      unknown: 'unknown',
    } as Record<string, string>,
    lastReported: (m: string) => `unknown · last reported ${m}`,
    viaMain: (b: string) => ` · main ${b}`,
    api: (s: string) => `Midori API · ${s}`,
    apiStates: {
      responding: 'responding',
      failed: 'failed',
      standby: 'standby',
      unknown: 'unknown',
      notYet: 'not checked yet',
    } as Record<string, string>,
    checked: (d: string) => ` · checked ${d}`,
    routeChecked: (d: string) => `Route checked ${d}`,
    stale: ' · stale or offline',
    received: (d: string) => `Last received ${d}`,
    sent: (ok: boolean, main: boolean, d: string) =>
      `Last send ${ok ? 'accepted' : 'failed'} via ${main ? 'main' : 'local bot'} · ${d} (phone receipt unknown)`,
    noSend: 'No send result reported',
    midoriStates: { live: 'live', failed: 'failed', unchecked: 'unchecked' } as Record<string, string>,
  },
  it: {
    eva: 'Basi NERV · linea Kaji',
    simple: 'Macchine · rete',
    bases: 'Basi',
    chronicle: 'Cronaca',
    chronicleSub: "Tappe registrate dell'agenzia",
    chroniclePlanned: 'Previsto: qui compariranno le tappe registrate di registro, piloti e percorsi.',
    online: (n: number, of: number) => `${n}/${of} in linea`,
    midori: (s: string) => `Midori ${s}`,
    states: { ok: 'in linea', warn: 'degradata', muted: 'fuori linea' } as Record<BaseTone, string>,
    main: 'PRINCIPALE',
    mainWhat: 'Base principale scelta nel registro firmato',
    thisMachine: 'questa macchina',
    local: 'locale',
    key: (k: string) => `chiave ${k}`,
    version: (v: string) => `versione ${v}`,
    never: 'mai sentita',
    seenSeconds: (s: number) => `sentita ${s} s fa`,
    seenMinutes: (m: number) => `sentita ${m} min fa`,
    seenOn: (d: string) => `sentita il ${d}`,
    oldVersion: 'salute non riportata (quella base usa una versione precedente)',
    none: 'Nessuna linea Kaji per ora: registra le tue basi (INSTALL, linea Kaji) per vederle qui.',
    revoked: (n: number) => `Revocate (${n})`,
    tgUnreported: 'Telegram · stato non riportato',
    modes: {
      'via-main': 'tramite la principale',
      'local-fallback': 'ripiego locale',
      local: 'canale locale',
      unavailable: 'non disponibile · non configurato',
      unknown: 'sconosciuto',
    } as Record<string, string>,
    lastReported: (m: string) => `sconosciuto · ultimo riportato ${m}`,
    viaMain: (b: string) => ` · principale ${b}`,
    api: (s: string) => `API di Midori · ${s}`,
    apiStates: {
      responding: 'risponde',
      failed: 'non risponde',
      standby: 'in attesa',
      unknown: 'sconosciuto',
      notYet: 'non ancora controllata',
    } as Record<string, string>,
    checked: (d: string) => ` · controllata ${d}`,
    routeChecked: (d: string) => `Percorso controllato ${d}`,
    stale: ' · vecchio o fuori linea',
    received: (d: string) => `Ultimo ricevuto ${d}`,
    sent: (ok: boolean, main: boolean, d: string) =>
      `Ultimo invio ${ok ? 'accettato' : 'fallito'} tramite ${main ? 'la principale' : 'il bot locale'} · ${d} (ricezione sul telefono sconosciuta)`,
    noSend: 'Nessun esito di invio riportato',
    midoriStates: { live: 'attiva', failed: 'non risponde', unchecked: 'non controllata' } as Record<string, string>,
  },
} as const;

/** The panel's words; the title in the Eva voice or the plain one. */
export function basesWords(language: BasesLanguage, eva: boolean) {
  const w = WORDS[language];
  return { ...w, title: eva ? w.eva : w.simple };
}

type Entry = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
interface When {
  now: number;
  timeZone?: string;
}

/** Midori's API state for a base, as the old map reads it: only a fresh, online report counts. */
export function telegramApiState(b: Entry, now: number): string {
  const c = b.channel as Entry | null | undefined;
  if (!b.online || !b.channelFresh || !c) return 'unknown';
  if (c.mode === 'via-main' && c.polling === false) return 'standby';
  const api = c.api as Entry | undefined;
  const age = api ? now - Date.parse(str(api.at)) : Infinity;
  return age >= -120_000 && age < 90_000 ? str(api!.state) : 'unknown';
}

function seen(t: unknown, language: BasesLanguage, when: When): string {
  const w = WORDS[language];
  if (typeof t !== 'string' || !t) return w.never;
  const s = Math.round((when.now - Date.parse(t)) / 1000);
  if (s < 90) return w.seenSeconds(Math.max(0, s));
  if (s < 5400) return w.seenMinutes(Math.round(s / 60));
  const d = formatDate(t, language, { now: new Date(when.now), timeZone: when.timeZone });
  return w.seenOn(`${d.short} ${d.time}`.trim());
}

function at(t: unknown, language: BasesLanguage, when: When): string {
  const d = formatDate(str(t), language, { now: new Date(when.now), timeZone: when.timeZone });
  return `${d.short} ${d.time}`.trim();
}

function telegram(b: Entry, all: Entry[], language: BasesLanguage, when: When): BaseRow['telegram'] {
  const w = WORDS[language];
  const c = b.channel as Entry | null | undefined;
  if (!c) return [{ text: w.tgUnreported }];
  const fresh = b.channelFresh === true;
  const mode = w.modes[str(c.mode)] ?? w.modes.unknown!;
  const dest = str(c.destination);
  const destName = dest ? str(all.find((x) => x.baseId === dest)?.name) || dest : '';
  const route = (fresh ? mode : w.lastReported(mode)) + (dest ? w.viaMain(destName) : '');
  const state = telegramApiState(b, when.now);
  const api = c.api as Entry | undefined;
  const connection = state === 'unknown' && fresh && !api ? 'notYet' : state;
  const d = c.lastDelivery as Entry | undefined;
  return [
    { text: `Telegram · ${route}` },
    {
      text: w.api(w.apiStates[connection] ?? connection) + (api ? w.checked(at(api.at, language, when)) : ''),
      tone: state === 'responding' ? 'ok' : state === 'failed' ? 'warn' : 'muted',
    },
    { text: w.routeChecked(at(c.checkedAt, language, when)) + (fresh ? '' : w.stale) },
    ...(c.lastReceived ? [{ text: w.received(at(c.lastReceived, language, when)) }] : []),
    {
      text: d ? w.sent(d.result === 'accepted', d.route === 'main', at(d.at, language, when)) : w.noSend,
    },
  ];
}

/** The entries of GET /api/bases; anything malformed is left out. */
export function basesOf(body: unknown): Entry[] {
  return (Array.isArray(body) ? body : []).filter(
    (b): b is Entry => !!b && typeof b === 'object' && typeof (b as Entry).baseId === 'string',
  );
}

function toneOf(b: Entry): BaseTone {
  if (b.status === 'revoked' || !b.online) return 'muted';
  return (b.health as { state?: string } | null | undefined)?.state === 'degraded' ? 'warn' : 'ok';
}

/** Online, degraded or offline, in words. */
export function baseState(b: Entry, language: BasesLanguage): string {
  return WORDS[language].states[toneOf(b)];
}

/** GET /api/bases as the header line, the enrolled bases' rows and the revoked ones folded away. */
export function basesView(body: unknown, language: BasesLanguage, when: When) {
  const w = WORDS[language];
  const all = basesOf(body);
  const enrolled = all.filter((b) => b.status !== 'revoked');
  const revoked = all.filter((b) => b.status === 'revoked');
  const row = (b: Entry): BaseRow => {
    const health = b.health as { state?: string; reasons?: unknown[] } | null | undefined;
    const tone = toneOf(b);
    return {
      id: str(b.baseId),
      title: `${str(b.baseId)} · ${str(b.name)}`,
      tone,
      main: b.main === true,
      state: w.states[tone],
      where: [
        b.self ? w.thisMachine : str(b.address),
        ...(str(b.version) ? [w.version(str(b.version))] : []),
        w.key(str(b.fingerprint).slice(0, 9)),
        b.self ? w.local : seen(b.lastSeen, language, when),
      ].join(' · '),
      notes:
        b.status === 'revoked' || !b.online || b.self
          ? []
          : health
            ? (health.reasons ?? []).map((r) => `▲ ${str(r)}`)
            : [w.oldVersion],
      telegram: b.status === 'revoked' ? [] : telegram(b, all, language, when),
    };
  };
  const midori = enrolled.some((b) => telegramApiState(b, when.now) === 'responding')
    ? 'live'
    : enrolled.some((b) => telegramApiState(b, when.now) === 'failed')
      ? 'failed'
      : 'unchecked';
  return {
    online: w.online(enrolled.filter((b) => b.online).length, enrolled.length),
    midori: {
      text: w.midori(w.midoriStates[midori]!),
      tone: (midori === 'live' ? 'ok' : midori === 'failed' ? 'warn' : 'muted') as BaseTone,
    },
    rows: enrolled.map(row),
    revoked: revoked.map(row),
    empty: !enrolled.length,
  };
}
