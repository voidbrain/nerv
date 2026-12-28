import type { ModelCategory } from './model.ts';

/**
 * F-161: browser-safe model catalogue types and pure classification/ranking helpers.
 * Kept free of Node built-ins so Angular components in web/src/ can import directly.
 */
export type { ModelCategory };

export interface ModelStrength {
  /** Pass rate over executed gauntlet cases (0..1). */
  passRate: number;
  passed: number;
  total: number;
  packs: number;
}

export interface CatalogueModel {
  name: string;
  route: 'local' | 'cloud';
  category: ModelCategory;
  categorySource: 'override' | 'inferred';
  parameters: string | null;
  sizeBytes: number | null;
  capabilities: string[];
  strength: ModelStrength | null;
  /** F-154-T03: the owner's price snapshot for this model (per million tokens), when one exists; never a built-in rate. */
  price?: { input: number; output: number; currency: string };
  /** F-259-T03: a deprecated model's retirement day; null inside when no day is set. */
  retirement?: { date: string | null };
}

/** F-154-T05: the parameters a role carries, shown beside its route in the picker (unset means the engine default). */
export interface RoleParams {
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  think?: boolean;
  numPredict?: number;
  numCtx?: number;
  temperature?: number;
}

export interface ModelCatalogue {
  models: CatalogueModel[];
  roles: {
    misato: { route: 'local' | 'cloud' | 'subscription'; model: string; params?: RoleParams } | null;
    casper: { model: string } | null;
    consultant: { route: 'local' | 'cloud'; model: string; params?: RoleParams } | null;
  };
  cloud: {
    enabled: boolean;
    model: string;
    hasKey: boolean;
  };
  /** F-154-T08: the owner's own Claude subscription: on or off, and why this base cannot use it. */
  subscription: { enabled: boolean; notHere?: 'windows' };
  ollama: {
    reachable: boolean;
    url: string;
    error?: string;
  };
}

const CODING_RE = /(?:coder|devstral|codestral)/i;

export interface ModelClassificationInput {
  name: string;
  family?: string;
  families?: readonly string[];
  capabilities?: readonly string[];
}

/**
 * Classifies a model into coding, embedding, vision, or general:
 * owner override in config wins, then coding name/family, then embedding/vision capabilities, else general.
 */
export function classifyModelCategory(
  model: ModelClassificationInput,
  overrides?: Readonly<Record<string, ModelCategory>>,
): { category: ModelCategory; source: 'override' | 'inferred' } {
  const override = overrides?.[model.name];
  if (override) return { category: override, source: 'override' };

  const namesToCheck = [model.name, ...(model.family ? [model.family] : []), ...(model.families ?? [])];
  if (namesToCheck.some((part) => CODING_RE.test(part))) {
    return { category: 'coding', source: 'inferred' };
  }

  const caps = new Set((model.capabilities ?? []).map((c) => c.toLowerCase()));
  if (caps.has('embedding') || caps.has('embeddings')) {
    return { category: 'embedding', source: 'inferred' };
  }
  if (caps.has('vision')) {
    return { category: 'vision', source: 'inferred' };
  }
  return { category: 'general', source: 'inferred' };
}

/** Parses Ollama parameter strings like "27B", "12.2B", "500M", "1.5T" into billions of parameters. */
export function parseParameterBillions(parameters?: string | null): number | null {
  if (!parameters) return null;
  const match = /^\s*(\d+(?:\.\d+)?)\s*([mMbBtT])\b/.exec(parameters);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = match[2]!.toLowerCase();
  if (unit === 'm') return value / 1000;
  if (unit === 't') return value * 1000;
  return value;
}

/**
 * Monotonic numeric rank (higher = stronger) for sorting "strongest first" (F-161):
 * gauntlet pass rate first where the ledger has the model, then parameter size; undefined if neither is known.
 */
export function strengthRank(model: Pick<CatalogueModel, 'strength' | 'parameters'>): number | undefined {
  const billions = parseParameterBillions(model.parameters);
  const sizeScore = billions !== null ? Math.min(99_999, Math.round(billions * 10)) : 0;
  if (model.strength !== null) {
    return 1_000_000 + Math.round(model.strength.passRate * 100_000) + sizeScore;
  }
  if (billions !== null) {
    return sizeScore;
  }
  return undefined;
}
