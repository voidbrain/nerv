/**
 * F-130-T29: the Marduk Institute (pilots), who is thinking now, and the tools, on the workspace: the rows and words
 * of the old dashboard (live.js renderMelons and toolsHtml, dashboard.js renderThinking) for GET /api/pilots,
 * /api/thinking and /api/tools. Plain TypeScript, no framework.
 */
export type PilotsLanguage = 'en' | 'it';
export type PilotTab = 'prototype' | 'test' | 'production' | 'retired';
export const PILOT_TABS: readonly PilotTab[] = ['prototype', 'test', 'production', 'retired'];

export interface PilotRow {
  id: string;
  name: string;
  /** '' while it has none. */
  secondName: string;
  /** Domain, model, and "pinned" when the owner pinned it. */
  line: string;
  badge: string;
  thinking: boolean;
}
export interface ThinkingRow {
  id: string;
  text: string;
  startedAt: string;
}
export interface ToolRow {
  name: string;
  line: string;
  detail: string;
}
export interface SuspendedRow {
  name: string;
  why: string;
  /** A tool whose definition changed since it was granted can be granted again. */
  regrant: boolean;
}

const WORDS = {
  en: {
    pilotsEva: 'Marduk Institute · Pilots',
    pilotsSimple: 'Pilots',
    tools: 'Tools',
    tabs: { prototype: 'Proto', test: 'Test', production: 'Prod', retired: 'Retired' } as Record<PilotTab, string>,
    badges: { prototype: 'PROTO', test: 'TEST', production: 'PROD', retired: 'RETIRED' } as Record<PilotTab, string>,
    generic: 'Generic pilot',
    genericBadge: 'GENERIC',
    genericLine: (model: string) => `anything no specialist covers · ${model || 'off'}`,
    pinned: 'pinned',
    editNames: 'Edit names',
    callName: 'Call name',
    secondName: 'Second name',
    apply: 'Apply',
    close: 'Close',
    thinking: 'THINKING',
    noneHere: 'No pilot at this stage.',
    none: 'No specialists yet. Add one: nerv pilots add ID --name … --domain … --keywords … --model …',
    reading: 'Reading…',
    thinkingFor: (s: string) => `thinking ${s}`,
    roles: {
      consultant: 'Consultant',
      pilot: (name: string) => `Pilot ${name}`,
      planner: (name: string, eva: boolean) => (eva ? `${name} · Planner` : 'Planner'),
      casper: (eva: boolean) => (eva ? 'Casper · MAGI' : 'Review'),
      direct: (eva: boolean) => (eva ? 'Ask' : 'Direct question'),
    },
    granted: (source: string, eva?: string, mine?: boolean) =>
      `granted · ${source}${eva ? ` · EVA-${eva}` : ''}${mine ? ' · your server' : ''}`,
    version: (v: string) => `version ${v}`,
    suspended: 'suspended',
    regrant: 'Grant again',
    noTools: 'No MCP tools granted on this base.',
    own: (n: number) => `NERV's own tools (${n})`,
  },
  it: {
    pilotsEva: 'Istituto Marduk · Piloti',
    pilotsSimple: 'Piloti',
    tools: 'Strumenti',
    tabs: { prototype: 'Proto', test: 'Test', production: 'Prod', retired: 'Ritirati' } as Record<PilotTab, string>,
    badges: { prototype: 'PROTO', test: 'TEST', production: 'PROD', retired: 'RITIRATO' } as Record<PilotTab, string>,
    generic: 'Pilota generico',
    genericBadge: 'GENERICO',
    genericLine: (model: string) => `tutto ciò che nessuno specialista copre · ${model || 'spento'}`,
    pinned: 'fissato',
    editNames: 'Modifica i nomi',
    callName: 'Nome di chiamata',
    secondName: 'Secondo nome',
    apply: 'Applica',
    close: 'Chiudi',
    thinking: 'PENSA',
    noneHere: 'Nessun pilota in questa fase.',
    none: 'Nessuno specialista per ora. Aggiungine uno: nerv pilots add ID --name … --domain … --keywords … --model …',
    reading: 'Lettura…',
    thinkingFor: (s: string) => `pensa da ${s}`,
    roles: {
      consultant: 'Consulente',
      pilot: (name: string) => `Pilota ${name}`,
      planner: (name: string, eva: boolean) => (eva ? `${name} · Pianificatore` : 'Pianificatore'),
      casper: (eva: boolean) => (eva ? 'Casper · MAGI' : 'Revisione'),
      direct: (eva: boolean) => (eva ? 'Domanda' : 'Domanda diretta'),
    },
    granted: (source: string, eva?: string, mine?: boolean) =>
      `concesso · ${source}${eva ? ` · EVA-${eva}` : ''}${mine ? ' · server tuo' : ''}`,
    version: (v: string) => `versione ${v}`,
    suspended: 'sospeso',
    regrant: 'Concedi di nuovo',
    noTools: 'Nessuno strumento MCP concesso su questa base.',
    own: (n: number) => `Strumenti di NERV (${n})`,
  },
} as const;

/** The panels' words, with the titles in the Eva voice or the plain one. */
export function pilotsWords(language: PilotsLanguage, eva: boolean) {
  const w = WORDS[language];
  return { ...w, pilotsTitle: eva ? w.pilotsEva : w.pilotsSimple, toolsTitle: w.tools };
}

type Entry = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const list = (v: unknown): Entry[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

/** The thinking entries of one Pilots card: its own name, or (name null) the generic card: the generic pilot and any not on the roster. */
function thinkingFor(thinking: Entry[], name: string | null, roster: string[]): boolean {
  return thinking.some(
    (e) =>
      e.role === 'consultant' &&
      (name === null ? e.pilot === 'Generic pilot' || !roster.includes(str(e.pilot)) : e.pilot === name),
  );
}

/** GET /api/pilots and /api/thinking as the generic card, the tab counts and the rows under each tab. */
export function pilotsView(pilotsBody: unknown, thinkingBody: unknown, language: PilotsLanguage) {
  const w = WORDS[language];
  const pilots = list((pilotsBody as Entry | null)?.pilots).filter((p) => typeof p.id === 'string');
  const thinking = list((thinkingBody as Entry | null)?.thinking);
  const roster = pilots.map((p) => str(p.name));
  const generic = (pilotsBody as Entry | null)?.generic as Entry | undefined;
  const counts = { prototype: 0, test: 0, production: 0, retired: 0 } as Record<PilotTab, number>;
  const rows = { prototype: [], test: [], production: [], retired: [] } as Record<PilotTab, PilotRow[]>;
  for (const p of pilots) {
    const tab: PilotTab = p.retired ? 'retired' : (PILOT_TABS.find((t) => t === p.stage) ?? 'prototype');
    counts[tab] += 1;
    rows[tab].push({
      id: str(p.id),
      name: str(p.name),
      secondName: str(p.secondName),
      line: [str(p.domain), str(p.model), p.pinned ? w.pinned : ''].filter(Boolean).join(' · '),
      badge: w.badges[tab],
      thinking: thinkingFor(thinking, str(p.name), roster),
    });
  }
  return {
    generic: { line: w.genericLine(str(generic?.model)), thinking: thinkingFor(thinking, null, roster) },
    counts,
    rows,
    empty: !pilots.length,
  };
}

/** What changed in a pilot's names, as PATCH /api/pilots/<id> takes it; null when nothing did or a name does not fit. */
export function namePatch(pilot: PilotRow, name: string, secondName: string): Record<string, string> | null {
  const next = { name: name.trim(), secondName: secondName.trim() };
  if (!next.name || next.name.length > 40 || next.secondName.length > 40) return null;
  const patch: Record<string, string> = {};
  if (next.name !== pilot.name) patch.name = next.name;
  if (next.secondName !== pilot.secondName) patch.secondName = next.secondName;
  return Object.keys(patch).length ? patch : null;
}

/** "12 s", or "3 min 4 s", from the start to now. */
export function elapsed(startedAt: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000)) || 0;
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

const thinkingEntries = (body: unknown) =>
  list((body as Entry | null)?.thinking).filter((e) => typeof e.id === 'string' && typeof e.startedAt === 'string');

/** The role and model of one thinking entry: "Planner (model)", "Pilot Ada (model)". */
function thinkingRole(e: Entry, language: PilotsLanguage, eva: boolean): string {
  const r = WORDS[language].roles;
  const pilot = str(e.pilot);
  const role =
    e.role === 'consultant'
      ? pilot === 'Generic pilot'
        ? r.consultant
        : r.pilot(pilot)
      : e.role === 'planner'
        ? r.planner(pilot, eva)
        : e.role === 'casper'
          ? r.casper(eva)
          : r.direct(eva);
  return `${role}${e.model ? ` (${str(e.model)})` : ''}`;
}

/** Who is thinking now, one line each: the pilot, the role and model, the sortie code. */
export function thinkingRows(body: unknown, language: PilotsLanguage, eva: boolean): ThinkingRow[] {
  return thinkingEntries(body).map((e) => {
    const sortie = str(e.sortieId) ? ` · S-${str(e.sortieId).slice(0, 4).toUpperCase()}` : '';
    return {
      id: str(e.id),
      text: `${e.role === 'consultant' ? `${str(e.pilot)} · ` : ''}${thinkingRole(e, language, eva)}${sortie}`,
      startedAt: str(e.startedAt),
    };
  });
}

/** F-130-T42: who is thinking for each sortie (its full id), for its row in Sorties. */
export function thinkingBySortie(body: unknown, language: PilotsLanguage, eva: boolean): Map<string, ThinkingRow[]> {
  const rows = new Map<string, ThinkingRow[]>();
  for (const e of thinkingEntries(body)) {
    const sortie = str(e.sortieId);
    if (!sortie) continue;
    const row = { id: str(e.id), text: thinkingRole(e, language, eva), startedAt: str(e.startedAt) };
    rows.set(sortie, [...(rows.get(sortie) ?? []), row]);
  }
  return rows;
}

/** GET /api/tools as the granted MCP tools, the suspended ones, and NERV's own. */
export function toolsView(body: unknown, language: PilotsLanguage) {
  const w = WORDS[language];
  const tools = list((body as Entry | null)?.tools);
  const row = (t: Entry): ToolRow => ({
    name: str(t.name),
    line: w.granted(str(t.source), str(t.eva) || undefined, t.mine === true),
    detail: `${str(t.effect)} · ${w.version(String(t.version ?? '').slice(0, 12))}`,
  });
  const granted = tools.filter((t) => t.grant === 'granted').map(row);
  const own = tools.filter((t) => t.grant !== 'granted').map((t) => ({ ...row(t), line: '' }));
  const suspended: SuspendedRow[] = list((body as Entry | null)?.suspended).map((s) => ({
    name: str(s.name),
    why: str(s.why),
    regrant: /changed since it was granted/i.test(str(s.why)),
  }));
  return { granted, suspended, own, none: !granted.length && !suspended.length };
}
