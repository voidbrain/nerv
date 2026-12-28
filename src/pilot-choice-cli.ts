import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DEFAULT_LEDGER_PATH, readLedgerRows } from './model-catalogue.ts';
import { parsePrices, type Price } from './model-usage.ts';
import {
  choosePilotModels,
  pilotChoiceStaleness,
  proposalTable,
  type AppliedChoice,
  type ChoiceCandidate,
  type LedgerRow,
  type PilotChoice,
} from './pilot-model-choice.ts';

/**
 * F-155-T02: the `nerv models pilot-choice` command body. Joins the Gauntlet ledger, the owner's price snapshots
 * and the pilot-to-pack mapping into the per-pilot proposal table. It prints evidence and applies nothing: writing
 * a pilot's model stays the owner's yes (F-155-T05). Pure over injected paths — no service, no model, no config.
 */
export interface PilotChoiceInputs {
  /** defaults to the repo's Gauntlet ledger (or NERV_GAUNTLET_LEDGER). */
  ledgerPath?: string;
  profilesDir?: string;
  pricesPath?: string;
  /** comma-separated pilot:pack pairs; empty means every pilot in `pilots` (B-274-T01). */
  map: string;
  /** B-274-T01: the roster's active pilots, what each does and the Gauntlet pack stored with it. */
  pilots?: readonly { id: string; does: string; pack?: string }[];
  threshold: string;
  maxAgeDays: string;
  now: string;
  /** F-155-T04: optional JSON file of the applied choice table to report staleness against. */
  previous?: string;
}

/** One line per stale applied choice; a broken previous file says nothing rather than misleading. */
function staleLines(
  previousPath: string,
  rows: { pack: string; status: string; finished: string; model: string }[],
  candidates: Map<string, ChoiceCandidate>,
): string[] {
  let applied: AppliedChoice[];
  try {
    applied = JSON.parse(readFileSync(previousPath, 'utf8')) as AppliedChoice[];
  } catch {
    return [];
  }
  if (!Array.isArray(applied)) return [];
  const entries: LedgerRow[] = rows.map((r) => ({
    pack: r.pack,
    status: r.status,
    finished: r.finished,
    modelDigest: r.model,
  }));
  return applied
    .map((choice) => pilotChoiceStaleness(choice, { entries, candidates: [...candidates.values()] }))
    .filter((s) => s.stale)
    .flatMap((s) => [...s.changes.map((c) => `stale — ${s.pilotId}: ${c}`), `stale — ${s.pilotId}: ${s.note}`]);
}

interface ProfileShape {
  model?: unknown;
  backend?: unknown;
}

/** Billions from a model name's size tail ("gemma4:26b" -> 26). A size hint, never a price: cloud cost stays with
 *  the owner's snapshots, and models the name does not size sort after the smaller ones. */
const nameSizeBillions = (model: string): number | undefined => {
  const m = /:(\d+(?:\.\d+)?)b$/i.exec(model);
  return m ? Number(m[1]) : undefined;
};

/** B-333-T01: each column padded to its widest cell; the pilot's own words cut with … past 32 characters, so a
 *  model name is never cut; the last column runs on. */
function alignColumns(rows: readonly (readonly string[])[]): string[] {
  const free = rows[0]!.indexOf('What it does');
  const cut = (cell: string) => (cell.length > 32 ? `${cell.slice(0, 31).trimEnd()}…` : cell);
  const cells = rows.map((row) => row.map((cell, i) => (i === free ? cut(cell) : cell)));
  const widths = cells[0]!.map((_, i) => Math.max(...cells.map((row) => row[i]?.length ?? 0)));
  return cells.map((row) => row.map((cell, i) => (i < row.length - 1 ? cell.padEnd(widths[i]!) : cell)).join('  '));
}

/**
 * F-155-T02, F-185-T03: the selector's inputs: candidates from the Gauntlet profiles and the owner's price snapshots,
 * and the ledger rows. A missing ledger is said, not read as empty.
 */
export function pilotChoiceEvidence(input: { ledgerPath?: string; profilesDir?: string; pricesPath?: string }) {
  let prices: Price[] = [];
  if (input.pricesPath && existsSync(input.pricesPath)) {
    try {
      prices = parsePrices(JSON.parse(readFileSync(input.pricesPath, 'utf8')));
    } catch {
      prices = [];
    }
  }
  const priceOf = new Map(prices.filter((p) => p.route === 'cloud').map((p) => [p.model, p]));

  const candidates = new Map<string, ChoiceCandidate>();
  // B-342-T01: the install's ledger, whatever folder the command runs in; a missing one is said, not read as empty.
  const ledger = resolve(input.ledgerPath ?? process.env.NERV_GAUNTLET_LEDGER ?? DEFAULT_LEDGER_PATH);
  if (!existsSync(ledger)) throw new Error(`No Gauntlet ledger at ${ledger}: set NERV_GAUNTLET_LEDGER to its path.`);
  const profiles = input.profilesDir ?? join(dirname(ledger), 'profiles');
  if (existsSync(profiles)) {
    for (const file of readdirSync(profiles).filter((f) => f.endsWith('.json'))) {
      let profile: ProfileShape;
      try {
        profile = JSON.parse(readFileSync(join(profiles, file), 'utf8')) as ProfileShape;
      } catch {
        continue;
      }
      if (typeof profile.model !== 'string' || !profile.model) continue;
      const isCloud =
        (typeof profile.backend === 'string' && profile.backend !== 'ollama') || priceOf.has(profile.model);
      candidates.set(
        profile.model,
        isCloud
          ? { model: profile.model, route: 'cloud', digest: profile.model, price: priceOf.get(profile.model) }
          : {
              model: profile.model,
              route: 'local',
              digest: profile.model,
              paramsMillions: nameSizeBillions(profile.model),
            },
      );
    }
  }
  for (const p of priceOf.keys()) {
    if (!candidates.has(p)) candidates.set(p, { model: p, route: 'cloud', digest: p, price: priceOf.get(p) });
  }

  const rows = readLedgerRows(ledger, profiles);
  const entries = rows.map((r) => ({ pack: r.pack, status: r.status, finished: r.finished, modelDigest: r.model }));
  return { candidates, rows, entries, packCases: ledgerPackCases(ledger) };
}

/** F-155-T13: the cases each pack has, as the ledger saw them in any status (a timed-out case still counts). */
function ledgerPackCases(ledgerPath: string): Record<string, number> {
  let entries: unknown;
  try {
    entries = (JSON.parse(readFileSync(ledgerPath, 'utf8')) as { entries?: unknown }).entries;
  } catch {
    return {};
  }
  const seen = new Map<string, Set<string>>();
  for (const e of Array.isArray(entries) ? (entries as { pack?: unknown; case?: unknown }[]) : []) {
    if (typeof e?.pack !== 'string' || typeof e.case !== 'string') continue;
    seen.set(e.pack, (seen.get(e.pack) ?? new Set()).add(e.case));
  }
  return Object.fromEntries([...seen].map(([pack, cases]) => [pack, cases.size]));
}

export function runPilotChoice(input: PilotChoiceInputs): { text: string; applied: false } {
  const roster = input.map.trim() ? undefined : input.pilots;
  const mapped = input.map
    .split(',')
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const [pilotId, pack] = pair.split(':');
      if (!pilotId || !pack || !pair.includes(':'))
        throw new Error(`Mapping "${pair}" must be pilot:pack pairs, e.g. reminders:reminders.`);
      return { pilotId, pack };
    });
  const pilots = roster ? roster.flatMap((p) => (p.pack ? [{ pilotId: p.id, pack: p.pack }] : [])) : mapped;
  if (!roster?.length && !pilots.length)
    throw new Error(
      'No pilot to propose for: add one with nerv pilots add, or give pilot:pack pairs (models pilot-choice map=...).',
    );
  const threshold = Number(input.threshold);
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1)
    throw new Error('threshold must be a fraction between 0 and 1, e.g. 0.9.');
  const maxAgeDays = Number(input.maxAgeDays);
  if (!Number.isInteger(maxAgeDays) || maxAgeDays < 1) throw new Error('max-age-days must be a positive integer.');
  if (!Number.isFinite(Date.parse(input.now))) throw new Error('now must be an ISO date-time.');

  const { candidates, rows, entries, packCases } = pilotChoiceEvidence(input);
  const choices: PilotChoice[] = choosePilotModels({
    pilots,
    candidates: [...candidates.values()],
    entries,
    packCases,
    threshold,
    maxAgeDays,
    now: input.now,
  });
  const table = proposalTable(choices, roster && new Map(roster.map((p) => [p.id, p.does])));
  const byId = new Map(choices.map((c, i) => [c.pilotId, table[i]!]));
  // B-274-T01: in roster order. B-333-T01: a pilot with no pack shows '—', and the hint is said once below.
  const rowsOut = roster ? roster.map((p) => byId.get(p.id) ?? [p.id, p.does, '—', '—', '—', '—', '—']) : table;
  const noPack = roster?.filter((p) => !p.pack).map((p) => p.id) ?? [];
  return {
    text: [
      ...alignColumns([
        roster
          ? ['Pilot', 'What it does', 'Pack', 'Chosen model', 'Pass rate', 'Date', 'Why']
          : ['Pilot', 'Pack', 'Chosen model', 'Pass rate', 'Date', 'Why'],
        ...rowsOut,
      ]),
      ...(noPack.length
        ? [`No Gauntlet pack: ${noPack.join(', ')}. Give one with nerv pilots set ID --pack PACK.`]
        : []),
      // F-155-T04: with a previous applied-choice table, the proposal also says what went stale since.
      ...(input.previous && existsSync(input.previous) ? staleLines(input.previous, rows, candidates) : []),
      "Proposal only — nothing is applied without the owner's yes.",
    ].join('\n'),
    applied: false,
  };
}
