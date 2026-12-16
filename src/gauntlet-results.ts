/**
 * F-202-T01: the Gauntlet page's data. The packs (from the ledger and NERV's own pack files, with their case counts),
 * the evaluated models (a profile's model name, an unknown profile by its hash, NERV's system cases without a model)
 * and a pack-by-model results matrix: per case the newest graded run (passed or failed; an error covers nothing),
 * then the score, the newest date and the newest report hash as evidence. A model with no run on a pack has no cell:
 * not evaluated, never zero. The ledger holds metadata only; the reports themselves stay private.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProfileModels } from './model-catalogue.ts';

const DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../evals/gauntlet');

/** The committed ledger, the evidence every result points to (its report hashes name the private reports). */
export const LEDGER_URL = 'https://github.com/voidbrain/nerv/blob/main/evals/gauntlet/ledger.json';

export interface GauntletPack {
  id: string;
  version: string;
  cases: number;
  /** Its pack file is in NERV (evals/gauntlet); otherwise it ships with Gauntlet and counts the cases the ledger saw. */
  inNerv: boolean;
}

export interface GauntletModel {
  id: string;
  kind: 'model' | 'profile' | 'system';
}

export interface GauntletCell {
  passed: number;
  total: number;
  score: number;
  date: string;
  evidence: string;
}

export interface GauntletJson {
  ledger: string;
  packs: GauntletPack[];
  models: GauntletModel[];
  rows: { pack: string; results: Record<string, GauntletCell> }[];
}

export interface GauntletResults {
  packs: GauntletPack[];
  models: GauntletModel[];
  cell(pack: string, model: string): GauntletCell | null;
  toJSON(): GauntletJson;
}

interface Run {
  status: 'passed' | 'failed';
  finished: string;
  report: string;
}

const KIND_ORDER = { model: 0, profile: 1, system: 2 } as const;

export function gauntletResults(
  ledger: unknown,
  packFiles: readonly unknown[],
  profiles: ReadonlyMap<string, string>,
): GauntletResults {
  const raw = (ledger as { entries?: unknown } | null)?.entries;
  const entries = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
  const packs = new Map<string, GauntletPack>();
  const seenCases = new Map<string, Set<string>>();
  const models = new Map<string, GauntletModel>();
  // pack → model → case → newest graded run
  const runs = new Map<string, Map<string, Map<string, Run>>>();

  for (const f of packFiles) {
    const p = f as { id?: unknown; version?: unknown; cases?: unknown };
    if (typeof p?.id !== 'string' || !Array.isArray(p.cases)) continue;
    packs.set(p.id, { id: p.id, version: String(p.version ?? ''), cases: p.cases.length, inNerv: true });
  }
  for (const e of entries) {
    if (typeof e?.pack !== 'string' || typeof e.case !== 'string') continue;
    if (!packs.has(e.pack) || !packs.get(e.pack)!.inNerv)
      packs.set(e.pack, { id: e.pack, version: String(e.packVersion ?? ''), cases: 0, inNerv: false });
    if (!seenCases.has(e.pack)) seenCases.set(e.pack, new Set());
    seenCases.get(e.pack)!.add(e.case);
    if (e.status !== 'passed' && e.status !== 'failed') continue;
    const hash = typeof e.profileHash === 'string' ? e.profileHash : null;
    const name = hash ? profiles.get(hash) : undefined;
    const model: GauntletModel = name
      ? { id: name, kind: 'model' }
      : hash
        ? { id: `profile:${hash.slice(0, 8)}`, kind: 'profile' }
        : { id: 'system', kind: 'system' };
    models.set(model.id, model);
    const byModel = runs.get(e.pack) ?? new Map<string, Map<string, Run>>();
    runs.set(e.pack, byModel);
    const byCase = byModel.get(model.id) ?? new Map<string, Run>();
    byModel.set(model.id, byCase);
    const finished = typeof e.finished === 'string' ? e.finished : '';
    const prev = byCase.get(e.case);
    if (!prev || finished >= prev.finished)
      byCase.set(e.case, { status: e.status, finished, report: String(e.reportHash ?? '') });
  }
  for (const p of packs.values()) if (!p.inNerv) p.cases = seenCases.get(p.id)?.size ?? 0;

  const cell = (pack: string, model: string): GauntletCell | null => {
    const cases = runs.get(pack)?.get(model);
    if (!cases?.size) return null;
    const list = [...cases.values()];
    const passed = list.filter((r) => r.status === 'passed').length;
    const newest = list.reduce((a, b) => (b.finished > a.finished ? b : a));
    return {
      passed,
      total: list.length,
      score: Number((passed / list.length).toFixed(4)),
      date: newest.finished,
      evidence: newest.report,
    };
  };
  const packList = [...packs.values()].sort((a, b) => a.id.localeCompare(b.id));
  const modelList = [...models.values()].sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id.localeCompare(b.id),
  );
  return {
    packs: packList,
    models: modelList,
    cell,
    toJSON: () => ({
      ledger: LEDGER_URL,
      packs: packList,
      models: modelList,
      rows: packList.map((p) => ({
        pack: p.id,
        results: Object.fromEntries(
          modelList.flatMap((m) => {
            const c = cell(p.id, m.id);
            return c ? [[m.id, c]] : [];
          }),
        ),
      })),
    }),
  };
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** The repository's ledger, NERV's pack files (`*.json` with cases, not the `.cases.json` sources) and profiles. */
export function readGauntletResults(dir = DIR): GauntletResults {
  const files = existsSync(dir)
    ? readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.cases.json') && f !== 'ledger.json')
    : [];
  return gauntletResults(
    readJson(join(dir, 'ledger.json')),
    files.map((f) => readJson(join(dir, f))),
    loadProfileModels(join(dir, 'profiles')),
  );
}
