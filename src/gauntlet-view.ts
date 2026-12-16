/**
 * F-202-T01: the Gauntlet page's tables from GET /api/gauntlet, in Italian and English. Plain TypeScript (no node
 * imports, the web bundle reads it): the page only draws what these functions return. A model with no run on a pack
 * reads "not evaluated", never a zero score.
 */
import type { GauntletJson } from './gauntlet-results.ts';
import { formatDate } from './dates.ts';

export type GauntletLanguage = 'en' | 'it';

const WORDS = {
  en: {
    pack: 'Pack',
    version: 'Version',
    cases: 'Cases',
    source: 'Pack file',
    inNerv: 'NERV',
    inGauntlet: 'Gauntlet (cases seen in the ledger)',
    notEvaluated: 'not evaluated',
    system: 'NERV system (no model)',
    profile: (hash: string) => `unknown profile ${hash}`,
    scoreHint: 'Passed cases of the newest graded run of each case; the link opens the ledger with the report hashes',
  },
  it: {
    pack: 'Pacchetto',
    version: 'Versione',
    cases: 'Casi',
    source: 'File del pacchetto',
    inNerv: 'NERV',
    inGauntlet: 'Gauntlet (casi visti nel registro)',
    notEvaluated: 'non valutato',
    system: 'Sistema NERV (nessun modello)',
    profile: (hash: string) => `profilo sconosciuto ${hash}`,
    scoreHint:
      "Casi superati nell'ultima esecuzione valutata di ogni caso; il link apre il registro con gli hash dei report",
  },
} as const;

export interface GauntletColumn {
  id: string;
  label: string;
  sortable?: boolean;
  align?: 'start' | 'end';
  hint?: string;
  wrap?: boolean;
}
export type GauntletCellView = string | { kind: 'link'; label: string; href: string; external: boolean };
export interface GauntletRowView {
  id: string;
  cells: Record<string, GauntletCellView>;
  sort?: Record<string, string | number>;
}

export interface GauntletView {
  packColumns: GauntletColumn[];
  packRows: GauntletRowView[];
  models: { id: string; label: string }[];
  resultColumns: GauntletColumn[];
  resultRows: GauntletRowView[];
}

/** A model's name as the page shows it. */
function modelLabel(m: GauntletJson['models'][number], language: GauntletLanguage): string {
  const w = WORDS[language];
  return m.kind === 'system' ? w.system : m.kind === 'profile' ? w.profile(m.id.slice('profile:'.length)) : m.id;
}

export function gauntletView(data: GauntletJson, language: GauntletLanguage, now = new Date()): GauntletView {
  const w = WORDS[language];
  const models = data.models.map((m) => ({ id: m.id, label: modelLabel(m, language) }));
  return {
    packColumns: [
      { id: 'pack', label: w.pack, sortable: true, wrap: true },
      { id: 'version', label: w.version },
      { id: 'cases', label: w.cases, sortable: true, align: 'end' },
      { id: 'source', label: w.source },
    ],
    packRows: data.packs.map((p) => ({
      id: p.id,
      cells: { pack: p.id, version: p.version, cases: String(p.cases), source: p.inNerv ? w.inNerv : w.inGauntlet },
      sort: { cases: p.cases },
    })),
    models,
    resultColumns: [
      { id: 'pack', label: w.pack, sortable: true, wrap: true },
      ...models.map((m) => ({ id: m.id, label: m.label, hint: w.scoreHint })),
    ],
    resultRows: data.rows.map((row) => ({
      id: row.pack,
      cells: {
        pack: row.pack,
        ...Object.fromEntries(
          models.map((m) => {
            const c = row.results[m.id];
            if (!c) return [m.id, w.notEvaluated];
            const day = formatDate(c.date, language, { now }).short;
            const label = `${Math.round(c.score * 100)}% (${c.passed}/${c.total}) · ${day}`;
            return [m.id, { kind: 'link', label, href: data.ledger, external: true }];
          }),
        ),
      },
    })),
  };
}
