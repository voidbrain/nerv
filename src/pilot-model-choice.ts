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

/** One Gauntlet ledger row as the selector needs it (tools/gauntlet.mjs owns the file). `packVersion` is the pack
 *  identity the run graded: a row on a newer version says the cases changed. */
export interface LedgerRow {
  pack: string;
  status: string;
  finished: string;
  modelDigest: string;
  packVersion?: string;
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
  /** F-155-T13: the cases each pack has; a candidate with fewer fresh case results is incomplete, never chosen. */
  packCases?: Readonly<Record<string, number>>;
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
      // F-155-T13: a run that stopped partway (cases timed out) is shown as incomplete, never chosen.
      const cases = input.packCases?.[pack] ?? 0;
      if (fresh.length < cases) {
        excluded.push(`${c.model}: incomplete run, ${fresh.length} of ${cases} cases`);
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

/**
 * F-155-T04: the re-run rule, pure. An applied or confirmed choice carries the evidence it was made on — the newest
 * run that backed it, the pack version those runs graded, and the candidates the selector ranked. Against the current
 * ledger and candidate list, the choice goes stale when the chosen model's runs changed, the pack identity changed,
 * the model left the candidate list, or a new candidate appeared (a new local model, a new priced cloud model).
 * Stale never means wrong: it says what changed and that the owner's re-confirmation is needed.
 */
export interface AppliedChoice {
  pilotId: string;
  pack: string;
  model: string;
  /** The digest that tied the ledger rows to the chosen model when the choice was made. */
  digest: string;
  /** Pack version the backing runs graded; a row on another version re-opens the choice. */
  packVersion?: string;
  /** Newest backing run at choice time; a newer run re-opens the choice. */
  newestRun?: string;
  /** Candidate model names the selector ranked at choice time; an unranked newcomer re-opens the choice. */
  candidates?: readonly string[];
}

export interface ChoiceStaleness {
  pilotId: string;
  pack: string;
  model: string;
  stale: boolean;
  /** What changed since the choice, one entry per change, each naming the model or pack it concerns. */
  changes: string[];
  /** Owner-facing line: keep the choice, or re-confirm it. */
  note: string;
}

export function pilotChoiceStaleness(
  choice: AppliedChoice,
  current: { entries: readonly LedgerRow[]; candidates: readonly ChoiceCandidate[] },
): ChoiceStaleness {
  const changes: string[] = [];
  const packRows = current.entries.filter((e) => e.pack === choice.pack);
  const modelRows = packRows.filter((e) => e.modelDigest === choice.digest);
  if (choice.newestRun) {
    const newer = modelRows.filter((e) => e.finished > choice.newestRun!);
    if (newer.length) {
      const passed = newer.filter((e) => e.status === 'passed').length;
      const newest = newer.reduce((a, e) => (e.finished > a ? e.finished : a), newer[0].finished);
      changes.push(
        `${choice.model} has ${newer.length} newer ledger run${newer.length === 1 ? '' : 's'} on ${choice.pack} since the choice (${passed}/${newer.length} passed, newest ${newest.slice(0, 10)})`,
      );
    }
    const versions = [
      ...new Set(
        packRows
          .filter(
            (e) =>
              e.packVersion &&
              e.packVersion !== choice.packVersion &&
              (!choice.newestRun || e.finished > choice.newestRun),
          )
          .map((e) => e.packVersion!),
      ),
    ].sort();
    for (const v of versions)
      changes.push(
        `pack ${choice.pack} runs on ${v} (the choice was graded on ${choice.packVersion ?? 'an unversioned pack'}): the older runs graded different cases`,
      );
    if (choice.packVersion && !modelRows.length)
      changes.push(`no ledger run for ${choice.model} on ${choice.pack} any more`);
  }
  if (choice.candidates) {
    for (const c of current.candidates) {
      if (choice.candidates.includes(c.model)) continue;
      changes.push(
        c.route === 'local'
          ? `new local model ${c.model} was not ranked when the choice was made`
          : `new cloud model ${c.model}${c.price ? ' with a price snapshot' : ''} was not ranked when the choice was made`,
      );
    }
    if (!current.candidates.some((c) => c.model === choice.model))
      changes.push(`${choice.model} is no longer among the candidates`);
  }
  return {
    pilotId: choice.pilotId,
    pack: choice.pack,
    model: choice.model,
    stale: changes.length > 0,
    changes,
    note: changes.length
      ? 'The old choice is stale: it needs the owner to re-confirm it before anything is used again.'
      : 'The ledger runs and the candidate list are unchanged since the choice — it still stands.',
  };
}

/** F-155-T02: the owner-facing table — pilot, pack, choice with route, pass rate, newest run. It applies nothing. */
/** One row per choice; with `does` (B-274-T01) each row also says what the pilot does, after its id. */
export function proposalTable(choices: readonly PilotChoice[], does?: ReadonlyMap<string, string>): string[][] {
  return choices.map((c) => [
    c.pilotId,
    ...(does ? [does.get(c.pilotId) ?? ''] : []),
    c.pack,
    ...(c.model && c.route && c.passRate !== null
      ? [`${c.route} ${c.model}`, `${Math.round(c.passRate * 100)} %`, c.finished?.slice(0, 10) ?? '', c.reason]
      : ['—', '—', '—', `no choice — ${c.reason}`]),
  ]);
}
