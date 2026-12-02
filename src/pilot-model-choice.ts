/**
 * F-155-T01: the pure per-pilot model selector. Given the pilot-to-pack mapping, the candidate models with their
 * cost inputs and the Gauntlet ledger rows, it picks for each pilot the cheapest candidate whose fresh ledger
 * results pass that pilot's pack at the owner's threshold — local before cloud (free before priced), smaller
 * before larger, and among clouds by the owner's price snapshots, never guessed from a model name. Nothing
 * passing means no choice and a stated reason: there is never a silent jump to cloud (F-155 record).
 */
import type { RouteName } from './model.ts';

export type { Price } from './model-usage.ts';
import type { Price } from './model-usage.ts';

/** One Gauntlet ledger row as the selector needs it (tools/gauntlet.mjs owns the file). */
export interface LedgerRow {
  pack: string;
  status: string;
  finished: string;
  modelDigest: string;
}

/** A model the pilot could run on. `digest` matches the ledger rows; `paramsMillions` orders local models;
 *  `price` is the owner's snapshot — a cloud model without one is never ranked. */
export interface ChoiceCandidate {
  model: string;
  route: RouteName;
  digest: string;
  paramsMillions?: number;
  price?: Price;
}

export interface ChoiceInput {
  pilots: readonly { pilotId: string; pack: string }[];
  candidates: readonly ChoiceCandidate[];
  entries: readonly LedgerRow[];
  /** pass fraction (0..1) a candidate's pack results must reach. */
  threshold: number;
  /** ledger rows finished older than this are not evidence. */
  maxAgeDays: number;
  /** ISO date the choice is made at. */
  now: string;
}

export interface PilotChoice {
  pilotId: string;
  pack: string;
  model: string | null;
  route: RouteName | null;
  /** pass fraction of the candidate's fresh runs; null with no choice. */
  passRate: number | null;
  /** newest fresh run backing the choice; null with no choice. */
  finished: string | null;
  /** why this candidate won, or why nothing did — each exclusion named. */
  reason: string;
}

const costKey = (c: ChoiceCandidate): number =>
  c.route === 'local' ? (c.paramsMillions ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;

/** Cheapest first: every local model by size, then cloud models by the price snapshot; ties by name for determinism. */
const byCost = (a: ChoiceCandidate, b: ChoiceCandidate): number =>
  (a.route === 'local' ? 0 : 1) - (b.route === 'local' ? 0 : 1) ||
  (a.route === 'cloud' && a.price && b.price ? a.price.input + a.price.output - (b.price.input + b.price.output) : 0) ||
  costKey(a) - costKey(b) ||
  a.model.localeCompare(b.model);

export function choosePilotModels(input: ChoiceInput): PilotChoice[] {
  const cutoff = Date.parse(input.now) - input.maxAgeDays * 86_400_000;
  const ordered = [...input.candidates].sort(byCost);
  return input.pilots.map(({ pilotId, pack }) => {
    const excluded: string[] = [];
    for (const c of ordered) {
      if (c.route === 'cloud' && !c.price) {
        excluded.push(`${c.model}: no price snapshot`);
        continue;
      }
      const fresh = input.entries.filter(
        (e) => e.pack === pack && e.modelDigest === c.digest && Date.parse(e.finished) >= cutoff,
      );
      if (!fresh.length) {
        const any = input.entries.some((e) => e.pack === pack && e.modelDigest === c.digest);
        excluded.push(`${c.model}: ${any ? 'stale ledger entry' : 'no ledger run'}`);
        continue;
      }
      const passed = fresh.filter((e) => e.status === 'passed').length;
      const passRate = passed / fresh.length;
      if (passRate < input.threshold) {
        excluded.push(`${c.model}: ${passed}/${fresh.length} passes`);
        continue;
      }
      const finished = fresh.reduce((a, e) => (e.finished > a ? e.finished : a), fresh[0].finished);
      return {
        pilotId,
        pack,
        model: c.model,
        route: c.route,
        passRate,
        finished,
        reason: `cheapest passing: ${c.route} ${c.model} (${passed}/${fresh.length} on ${pack}, newest ${finished.slice(0, 10)}, threshold ${Math.round(input.threshold * 100)}%)`,
      };
    }
    return {
      pilotId,
      pack,
      model: null,
      route: null,
      passRate: null,
      finished: null,
      reason: `no candidate passes ${pack} at ${Math.round(input.threshold * 100)}% — ${excluded.join('; ')}; nothing is applied without the owner's yes`,
    };
  });
}

/** F-155-T02: the owner-facing table — pilot, pack, choice with route, pass rate, newest run. It applies nothing. */
export function proposalTable(choices: readonly PilotChoice[]): string[] {
  return choices.map(
    (c) =>
      `${c.pilotId}\t${c.pack}\t` +
      (c.model && c.route && c.passRate !== null
        ? `${c.route} ${c.model} ${Math.round(c.passRate * 100)} % ${c.finished?.slice(0, 10) ?? ''}\t${c.reason}`
        : `no choice — ${c.reason}`),
  );
}
