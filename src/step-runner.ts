/**
 * F-185-T03: a step's runner (the harness `runner` field: who runs the step), chosen in the Workshop or by Misato and
 * written into the step's task file in its own repository through a PR behind the owner's card; never a NERV-only
 * copy. A proposal from evidence reads the F-155 selector over the Gauntlet `coding` pack and writes nothing.
 */
import { join } from 'node:path';
import { apiCreditKeySet } from './claude-sdk-runner.ts';
import { SDK_MODELS } from './cloud-models.ts';
import { pilotChoiceEvidence } from './pilot-choice-cli.ts';
import { choosePilotModels, type ChoiceCandidate, type LedgerRow } from './pilot-model-choice.ts';
import { RUNNERS, type Runner } from './queue-runs.ts';
import { STEP_REF } from './step-notes.ts';

export interface RunnerPrRequest {
  runners: { ref: string; runner: Runner | null; evidence?: string }[];
}

const MAX_STEPS = 50;
const EVIDENCE_MAX = 300;
/** The harness's other runner labels: the owner's or a night run's work is not handed to an agent from a menu. */
const BY_HAND = ['owner', 'night'];

/** 1 to 50 distinct step references. */
function stepRefs(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_STEPS)
    throw new Error(`${what} takes 1 to ${MAX_STEPS} steps.`);
  for (const ref of value)
    if (typeof ref !== 'string' || !STEP_REF.test(ref))
      throw new Error('ref must name a step: the repository, a colon and the step ID.');
  if (new Set(value).size !== value.length) throw new Error('A step appears once.');
  return value as string[];
}

/** A runner PR request checked: 1–50 distinct steps, each a runner from the list or null (no runner). */
export function parseRunnerPrRequest(value: unknown): RunnerPrRequest {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'runners'))
    throw new Error('A runner PR takes runners.');
  if (!Array.isArray(v.runners)) throw new Error('A runner PR takes runners.');
  const runners = v.runners.map((r: unknown) => {
    const x = r as Record<string, unknown> | null;
    if (!x || typeof x !== 'object' || Object.keys(x).some((k) => !['ref', 'runner', 'evidence'].includes(k)))
      throw new Error('A runner takes ref, runner and evidence.');
    if (x.runner !== null && !RUNNERS.includes(x.runner as Runner))
      throw new Error(`runner is one of ${RUNNERS.join(', ')}, or null.`);
    if (
      x.evidence !== undefined &&
      (typeof x.evidence !== 'string' || !x.evidence.trim() || x.evidence.length > EVIDENCE_MAX)
    )
      throw new Error(`evidence has 1 to ${EVIDENCE_MAX} characters.`);
    return {
      ref: x.ref as string,
      runner: x.runner as Runner | null,
      ...(x.evidence !== undefined ? { evidence: (x.evidence as string).trim() } : {}),
    };
  });
  stepRefs(
    runners.map((r) => r.ref),
    'A runner PR',
  );
  return { runners };
}

/**
 * A step's task file with its runner set, replaced or removed (null), every other field as it was; rewritten as the
 * work tools write it (two spaces, a final newline). Refuses a done step, an unchanged runner and an owner or night step.
 */
export function withRunner(taskJson: string, runner: Runner | null): string {
  const step = JSON.parse(taskJson) as Record<string, unknown> | null;
  if (!step || typeof step !== 'object' || Array.isArray(step) || typeof step.id !== 'string')
    throw new Error('not a step file');
  const current = typeof step.runner === 'string' ? step.runner : null;
  if (step.status === 'verified' || step.status === 'closed')
    throw new Error(`${step.id} is ${step.status}: closed steps keep their runner`);
  if (current && BY_HAND.includes(current))
    throw new Error(`${step.id} runs on ${current}: the owner edits it by hand`);
  if (current === runner)
    throw new Error(runner ? `${step.id} is already ${runner}` : `${step.id} is already without a runner`);
  const next = { ...step };
  if (runner) next.runner = runner;
  else delete next.runner;
  return JSON.stringify(next, null, 2) + '\n';
}

export interface RunnerSuggestion {
  ref: string;
  runner: Runner;
  evidence: string;
}

/** A suggestion request checked: 1–50 distinct step references. */
export function parseRunnerSuggestRequest(value: unknown): { refs: string[] } {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'refs'))
    throw new Error('A runner suggestion takes refs.');
  return { refs: stepRefs(v.refs, 'A runner suggestion') };
}

/**
 * The runner the evidence proposes: the F-155 selector with one pseudo-pilot on the Gauntlet `coding` pack. A local
 * winner runs on opencode-local, a Claude model on claude; any other winner, or none, proposes nothing and says why.
 * F-213-T04: with the API-credit key set, a Sonnet or Haiku winner runs on claude-sdk (the credit, its cost caps).
 * Until steps carry a tier (F-185-T25) the evidence is per pack, so every step gets the same proposal.
 */
export function suggestRunners(
  refs: readonly string[],
  input: {
    candidates: readonly ChoiceCandidate[];
    entries: readonly LedgerRow[];
    /** F-155-T13: the cases each pack has, so a run that stopped partway proposes no runner. */
    packCases?: Readonly<Record<string, number>>;
    threshold: number;
    maxAgeDays: number;
    now: string;
    /** F-213-T04: the owner's API-credit key is set, so claude-sdk can run. */
    apiCredit?: boolean;
  },
):
  | { ok: true; runners: RunnerSuggestion[]; passed: number; cases: number }
  | { ok: false; message: string; noRuns?: true } {
  // F-185-T28: no coding-pack run at all for any model says so, so the menu item is disabled with that reason.
  if (!input.entries.some((e) => e.pack === 'coding'))
    return { ok: false, message: 'No Gauntlet runs yet on the coding pack.', noRuns: true };
  const [choice] = choosePilotModels({ ...input, pilots: [{ pilotId: 'coding', pack: 'coding' }] });
  if (!choice?.model || choice.passRate === null || !choice.finished)
    return { ok: false, message: `No runner to propose: ${choice?.reason ?? 'no evidence'}` };
  const runner: Runner | null =
    choice.route === 'local'
      ? 'opencode-local'
      : input.apiCredit && (SDK_MODELS as readonly string[]).includes(choice.model)
        ? 'claude-sdk'
        : /^claude/i.test(choice.model)
          ? 'claude'
          : null;
  if (!runner) return { ok: false, message: `${choice.model} passes the coding pack, but no runner runs it.` };
  const evidence = `coding pack: ${choice.model} ${choice.passRate.toFixed(2)}, ${choice.finished.slice(0, 10)}, pilot-choice table; the same for every step until steps carry a tier`;
  // F-185-T28: the winner's fresh coding cases, as the selector counted them, for the menu's n/m.
  const digest = input.candidates.find((c) => c.model === choice.model && c.route === choice.route)?.digest;
  const cutoff = Date.parse(input.now) - input.maxAgeDays * 86_400_000;
  const fresh = input.entries.filter(
    (e) => e.pack === 'coding' && e.modelDigest === digest && Date.parse(e.finished) >= cutoff,
  );
  const passed = fresh.filter((e) => e.status === 'passed').length;
  return { ok: true, runners: refs.map((ref) => ({ ref, runner, evidence })), passed, cases: fresh.length };
}

/**
 * F-185-T27: the suggestion from the install's Gauntlet ledger and profiles (the owner's 0.9 threshold, 30 days), as the
 * Workshop's Suggest runner and Misato's `solution.runner_suggest` read it. A malformed request throws; missing
 * evidence is an answer that says why.
 */
export function suggestRunnersFromEvidence(
  input: unknown,
  home: string | undefined,
  now: Date = new Date(),
): ReturnType<typeof suggestRunners> {
  const { refs } = parseRunnerSuggestRequest(input);
  try {
    const { candidates, entries, packCases } = pilotChoiceEvidence(
      home ? { pricesPath: join(home, 'model-prices.json') } : {},
    );
    return suggestRunners(refs, {
      candidates: [...candidates.values()],
      entries,
      packCases,
      threshold: 0.9,
      maxAgeDays: 30,
      now: now.toISOString(),
      apiCredit: !!home && apiCreditKeySet(home),
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    // F-185-T28: an install with no ledger yet has no Gauntlet runs: the menu item says so, disabled.
    return /^No Gauntlet ledger at /.test(message) ? { ok: false, message, noRuns: true } : { ok: false, message };
  }
}
