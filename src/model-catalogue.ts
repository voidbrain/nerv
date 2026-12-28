import { subscriptionState } from './subscription-config.ts';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_OPUS } from './cloud-models.ts';
import type { Models } from './model.ts';
import type { Price } from './model-usage.ts';
import { claudeModels, listedModel, retirement } from './runner-models.ts';
import {
  classifyModelCategory,
  parseParameterBillions,
  strengthRank,
  type CatalogueModel,
  type ModelCatalogue,
  type ModelCategory,
  type ModelClassificationInput,
  type ModelStrength,
} from './model-catalogue-types.ts';
import { detectOllama, effectiveRoles, ollamaUrlOf } from './model-setup.ts';

export {
  classifyModelCategory,
  parseParameterBillions,
  strengthRank,
  type CatalogueModel,
  type ModelCatalogue,
  type ModelCategory,
  type ModelClassificationInput,
  type ModelStrength,
};

interface RawLedgerEntry {
  pack?: unknown;
  case?: unknown;
  profileHash?: unknown;
  status?: unknown;
  finished?: unknown;
  modelDigest?: unknown;
}

interface RawProfile {
  model?: unknown;
  runtimeManifest?: {
    artifacts?: { path?: unknown; sha256?: unknown }[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export const DEFAULT_LEDGER_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../evals/gauntlet/ledger.json');

function canonicalProfileHash(profile: RawProfile): string {
  const normalized = profile.runtimeManifest
    ? {
        ...profile,
        runtimeManifest: {
          ...profile.runtimeManifest,
          artifacts: (profile.runtimeManifest.artifacts ?? []).map((a) => ({
            path: 'artifact:' + String(a.sha256 ?? ''),
            sha256: a.sha256,
          })),
        },
      }
    : profile;
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

/** The profile files by their canonical hash: the model each names (F-202-T01 also reads it). */
export function loadProfileModels(profilesDir: string): Map<string, string> {
  const byHash = new Map<string, string>();
  if (!existsSync(profilesDir)) return byHash;
  let files: string[];
  try {
    files = readdirSync(profilesDir).filter((f) => f.endsWith('.json'));
  } catch {
    return byHash;
  }
  for (const file of files) {
    try {
      const parsed = JSON.parse(readFileSync(join(profilesDir, file), 'utf8')) as RawProfile;
      if (parsed && typeof parsed === 'object' && typeof parsed.model === 'string' && parsed.model.length > 0) {
        byHash.set(canonicalProfileHash(parsed), parsed.model);
      }
    } catch {
      // Ignore unreadable or malformed profile files.
    }
  }
  return byHash;
}

interface LedgerStrengthIndex {
  byDigest: Map<string, ModelStrength>;
  byModel: Map<string, ModelStrength>;
}

function summarizeCaseMap(
  cases: Map<string, { pack: string; status: 'passed' | 'failed'; finished: string }>,
): ModelStrength | null {
  if (!cases.size) return null;
  let passed = 0;
  const packs = new Set<string>();
  for (const entry of cases.values()) {
    packs.add(entry.pack);
    if (entry.status === 'passed') passed++;
  }
  const total = cases.size;
  return {
    passRate: Number((passed / total).toFixed(4)),
    passed,
    total,
    packs: packs.size,
  };
}

/**
 * Reads the gauntlet ledger and aggregates pass rates per modelDigest and per profile model name.
 * Deduplicates by (pack, case) keeping the newest finished entry; ignores non-executed entries.
 */
export function readLedgerStrengths(ledgerPath?: string, profilesDir?: string): LedgerStrengthIndex {
  const resolvedLedger = resolve(ledgerPath ?? process.env.NERV_GAUNTLET_LEDGER ?? DEFAULT_LEDGER_PATH);
  const resolvedProfiles = resolve(profilesDir ?? join(dirname(resolvedLedger), 'profiles'));
  const byDigest = new Map<string, ModelStrength>();
  const byModel = new Map<string, ModelStrength>();
  if (!existsSync(resolvedLedger)) return { byDigest, byModel };

  let entries: RawLedgerEntry[];
  try {
    const raw = JSON.parse(readFileSync(resolvedLedger, 'utf8')) as { entries?: unknown };
    if (!Array.isArray(raw?.entries)) return { byDigest, byModel };
    entries = raw.entries as RawLedgerEntry[];
  } catch {
    return { byDigest, byModel };
  }

  const profileModels = loadProfileModels(resolvedProfiles);
  type CaseRecord = { pack: string; status: 'passed' | 'failed'; finished: string };
  const digestCases = new Map<string, Map<string, CaseRecord>>();
  const modelCases = new Map<string, Map<string, CaseRecord>>();

  const record = (
    bucket: Map<string, Map<string, CaseRecord>>,
    key: string,
    pack: string,
    caseId: string,
    status: 'passed' | 'failed',
    finished: string,
  ) => {
    let map = bucket.get(key);
    if (!map) {
      map = new Map();
      bucket.set(key, map);
    }
    const ck = `${pack}\0${caseId}`;
    const prev = map.get(ck);
    if (!prev || finished >= prev.finished) {
      map.set(ck, { pack, status, finished });
    }
  };

  for (const e of entries) {
    if (typeof e.pack !== 'string' || typeof e.case !== 'string' || (e.status !== 'passed' && e.status !== 'failed')) {
      continue;
    }
    const finished = typeof e.finished === 'string' ? e.finished : '';
    if (typeof e.modelDigest === 'string' && /^[a-f0-9]{64}$/i.test(e.modelDigest)) {
      record(digestCases, e.modelDigest.toLowerCase(), e.pack, e.case, e.status, finished);
    }
    if (typeof e.profileHash === 'string') {
      const modelName = profileModels.get(e.profileHash);
      if (modelName) record(modelCases, modelName, e.pack, e.case, e.status, finished);
    }
  }

  for (const [digest, cases] of digestCases) {
    const s = summarizeCaseMap(cases);
    if (s) byDigest.set(digest, s);
  }
  for (const [modelName, cases] of modelCases) {
    const s = summarizeCaseMap(cases);
    if (s) byModel.set(modelName, s);
  }
  return { byDigest, byModel };
}

/** One Gauntlet ledger row attributed to a model name, for the per-pilot choice (F-155-T02). */
export interface LedgerRowModel {
  pack: string;
  status: string;
  finished: string;
  model: string;
}

/**
 * F-155-T02: the raw passed/failed ledger rows keyed by profile model name (the digest column alone is not a
 * candidate name). Rows whose profileHash matches no profile file are not attributable and are skipped, like
 * non-executed statuses.
 */
export function readLedgerRows(ledgerPath?: string, profilesDir?: string): LedgerRowModel[] {
  const resolvedLedger = resolve(ledgerPath ?? process.env.NERV_GAUNTLET_LEDGER ?? DEFAULT_LEDGER_PATH);
  const resolvedProfiles = resolve(profilesDir ?? join(dirname(resolvedLedger), 'profiles'));
  const profileModels = loadProfileModels(resolvedProfiles);
  if (!existsSync(resolvedLedger)) return [];
  let entries: RawLedgerEntry[];
  try {
    const raw = JSON.parse(readFileSync(resolvedLedger, 'utf8')) as { entries?: unknown };
    if (!Array.isArray(raw?.entries)) return [];
    entries = raw.entries as RawLedgerEntry[];
  } catch {
    return [];
  }
  const rows = new Map<string, LedgerRowModel & { case: string }>();
  for (const e of entries) {
    if (typeof e.pack !== 'string' || typeof e.case !== 'string' || (e.status !== 'passed' && e.status !== 'failed'))
      continue;
    const model = typeof e.profileHash === 'string' ? profileModels.get(e.profileHash) : undefined;
    if (!model) continue;
    const finished = typeof e.finished === 'string' ? e.finished : '';
    // Each model keeps its own newest result of a case: another model's later run hides nothing (F-155-T13).
    const key = [model, e.pack, e.case].join('\0');
    const prev = rows.get(key);
    if (!prev || finished >= prev.finished)
      rows.set(key, { pack: e.pack, case: e.case, status: e.status, finished, model });
  }
  return [...rows.values()].map(({ case: _case, ...row }) => row);
}

/** Queries Ollama `/api/show` for each model's capabilities; falls back to empty list on error or unsupported endpoint. */
export async function fetchOllamaCapabilities(
  ollamaUrl: string,
  modelNames: readonly string[],
  fetchFn: typeof fetch = fetch,
  timeoutMs = 2000,
): Promise<Map<string, string[]>> {
  const root = ollamaUrl.replace(/\/+$/, '').replace(/\/v1$/i, '');
  const out = new Map<string, string[]>();
  await Promise.all(
    modelNames.map(async (name) => {
      try {
        const res = await fetchFn(`${root}/api/show`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: name }),
          signal: AbortSignal.timeout(timeoutMs),
          redirect: 'error',
        });
        if (!res.ok) return;
        const data = (await res.json()) as { capabilities?: unknown };
        if (Array.isArray(data.capabilities)) {
          const caps = [
            ...new Set(
              data.capabilities
                .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
                .map((c) => c.trim().toLowerCase()),
            ),
          ];
          out.set(name, caps);
        }
      } catch {
        // Unsupported or timed out /api/show leaves capabilities empty without failing the catalogue.
      }
    }),
  );
  return out;
}

export interface BuildModelCatalogueOptions {
  fetch?: typeof fetch;
  ledgerPath?: string;
  profilesDir?: string;
  /** F-154-T03: the owner's price snapshots; a cloud model shows its price only when one matches. */
  prices?: readonly Price[];
}

/** Builds the dashboard model catalogue from Ollama local models, configured cloud models, config overrides, and gauntlet ledger. */
export async function buildModelCatalogue(
  models: Models,
  cloudKey: boolean,
  options: BuildModelCatalogueOptions = {},
): Promise<ModelCatalogue> {
  const fetchFn = options.fetch ?? fetch;
  const ollama = await detectOllama(ollamaUrlOf(models), fetchFn);
  const capabilitiesByModel =
    ollama.reachable && ollama.models.length
      ? await fetchOllamaCapabilities(
          ollama.url,
          ollama.models.map((m) => m.name),
          fetchFn,
        )
      : new Map<string, string[]>();
  const strengths = readLedgerStrengths(options.ledgerPath, options.profilesDir);

  const items: CatalogueModel[] = [];
  for (const local of ollama.models) {
    const mergedCaps = [
      ...new Set([
        ...(local.capabilities ?? []).map((c) => c.toLowerCase()),
        ...(capabilitiesByModel.get(local.name) ?? []),
      ]),
    ];
    const classified = classifyModelCategory(
      {
        name: local.name,
        ...(local.family ? { family: local.family } : {}),
        ...(local.families ? { families: local.families } : {}),
        capabilities: mergedCaps,
      },
      models.categories,
    );
    const strength =
      (local.digest ? strengths.byDigest.get(local.digest.toLowerCase()) : undefined) ??
      strengths.byModel.get(local.name) ??
      null;
    items.push({
      name: local.name,
      route: 'local',
      category: classified.category,
      categorySource: classified.source,
      parameters: local.parameters ?? null,
      sizeBytes: local.size ?? null,
      capabilities: mergedCaps,
      strength,
    });
  }

  // F-154-T03: the picker offers the Claude models by name, plus any other configured cloud model that is not retired.
  const cloudNames = new Set<string>(claudeModels());
  if (models.cloud?.model) cloudNames.add(models.cloud.model);
  if (models.roles?.misato && models.roles.misato.route !== 'local' && models.roles.misato.model) {
    cloudNames.add(models.roles.misato.model);
  }
  if (models.roles?.consultant?.route === 'cloud' && models.roles.consultant.model) {
    cloudNames.add(models.roles.consultant.model);
  }
  for (const engine of models.engines ?? []) {
    if (engine.locality === 'remote' && engine.enabled !== false && engine.model) {
      cloudNames.add(engine.model);
    }
  }
  for (const name of cloudNames) {
    if (listedModel('claude', name)?.lifecycle === 'retired') continue;
    const retires = retirement('claude', name);
    const classified = classifyModelCategory({ name, capabilities: ['completion'] }, models.categories);
    const price = (options.prices ?? []).find((p) => p.route === 'cloud' && p.model === name);
    items.push({
      name,
      route: 'cloud',
      category: classified.category,
      categorySource: classified.source,
      parameters: null,
      sizeBytes: null,
      capabilities: [],
      strength: strengths.byModel.get(name) ?? null,
      ...(price ? { price: { input: price.input, output: price.output, currency: price.currency } } : {}),
      ...(retires ? { retirement: retires } : {}),
    });
  }

  return {
    models: items,
    roles: effectiveRoles(models),
    cloud: {
      enabled: models.cloud?.enabled ?? false,
      model: models.cloud?.model ?? DEFAULT_OPUS,
      hasKey: cloudKey,
    },
    subscription: subscriptionState(models),
    ollama: {
      reachable: ollama.reachable,
      url: ollama.url,
      ...(ollama.error ? { error: ollama.error } : {}),
    },
  };
}
