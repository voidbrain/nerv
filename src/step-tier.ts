/**
 * F-185-T25: a step's model tier (small, middle, strong), written with the step, and the model each queue agent has for
 * it. TIER_MODELS is the one place that maps the two. A queue whose model the owner chose keeps that model; only a queue
 * on its agent's default follows the tier. Plain TypeScript, no I/O; the page reads it too.
 */
import { DEFAULT_OPUS } from './cloud-models.ts';
import { runnerModels, type Runner } from './queue-runs.ts';

/** From the weakest to the strongest. */
export const STEP_TIERS = ['small', 'middle', 'strong'] as const;
export type StepTier = (typeof STEP_TIERS)[number];

/**
 * An agent that has no model for a tier leaves it out. Antigravity's are the owner's (2026-12-13); the others are those
 * of docs/design/F-248.md, with the Opus the owner chose since. opencode-local runs the owner's one local model.
 */
export const TIER_MODELS: Readonly<Record<Runner, Readonly<Partial<Record<StepTier, string>>>>> = {
  claude: { small: 'claude-haiku-5-5', middle: 'claude-sonnet-5-5', strong: DEFAULT_OPUS },
  'claude-sdk': { small: 'claude-haiku-5-5', middle: 'claude-sonnet-5-5' },
  antigravity: {
    small: 'gemini-4-hydrogen-medium',
    middle: 'gemini-4-neon-medium',
    strong: 'gemini-4-carbon-high',
  },
  codex: { middle: 'gpt-5.6-luna', strong: 'gpt-6-luna' },
  'opencode-local': {},
};

/** The agent's model for a tier; its default when it has none, or when the name is retired or no longer listed. */
export function tierModel(runner: Runner, tier: StepTier): string {
  const model = TIER_MODELS[runner][tier];
  return model !== undefined && runnerModels(runner).includes(model) ? model : 'default';
}

/** The strongest model a step's tier may pick on the agent's default; null when the agent has none now. */
export const tierTop = (runner: Runner): string | null =>
  [...STEP_TIERS]
    .reverse()
    .map((t) => tierModel(runner, t))
    .find((m) => m !== 'default') ?? null;

/** A step's tier as the index gives it; anything else is none, and the step runs as one without a tier. */
export const readTier = (value: unknown): StepTier | null => STEP_TIERS.find((t) => t === value) ?? null;

/** The highest tier of a batch's steps; null when none has one. */
export function batchTier(tiers: readonly (StepTier | null | undefined)[]): StepTier | null {
  return [...STEP_TIERS].reverse().find((t) => tiers.includes(t)) ?? null;
}

/**
 * Whether a queue's Save covers a job on this runner and model: the Save's own pair; or, saved on the agent's default, a
 * model of that agent's table no stronger than the one the words beside Save named (`told`; null: they named none).
 */
export function coversModel(
  saved: { runner: string; model: string; told?: string | null },
  used: { runner: string; model: string },
): boolean {
  if (saved.runner !== used.runner) return false;
  if (saved.model === used.model) return true;
  if (saved.model !== 'default' || !saved.told || !Object.hasOwn(TIER_MODELS, used.runner)) return false;
  const table = TIER_MODELS[used.runner as Runner];
  const rank = (model: string) => STEP_TIERS.findIndex((t) => table[t] === model);
  return rank(used.model) >= 0 && rank(used.model) <= rank(saved.told);
}

/** A step as its start card lists it: the repository, the agent and model it starts with, the owner's note. */
export interface CardStep {
  step: string;
  repo: string;
  runner: Runner;
  model: string;
  /** The tier that chose the model; absent where the step has none or the owner chose the queue's model. */
  tier?: StepTier;
  note?: string;
  /** F-185-T48: a repair: what binds its line in `note` to the text its job is told (src/keeper-repair.ts). */
  told?: string;
}

/**
 * What each step of a batch runs on, given its queue's agent and model: on the agent's default, a step with a tier takes
 * the model of the batch's highest tier (the skipped steps left out). A step without one, and every step of a queue
 * whose model the owner chose, runs on the queue's own.
 */
export function batchModels(
  { runner, model }: { runner: Runner; model: string },
  steps: readonly { step: string; state: string }[],
  nodes: readonly { id: string; tier?: StepTier | null }[],
  /** Whether the owner's Save covers a model; one it does not cover leaves the step on the default. */
  covers: (model: string) => boolean = () => true,
): (step: string) => Pick<CardStep, 'runner' | 'model' | 'tier'> {
  const tiers = new Map(nodes.map((n) => [n.id, n.tier]));
  const follows = model === 'default' && runner !== 'opencode-local';
  const top = follows ? batchTier(steps.filter((s) => s.state !== 'skipped').map((s) => tiers.get(s.step))) : null;
  const picked = top && tierModel(runner, top);
  return (step) =>
    top && tiers.get(step) ? { runner, model: covers(picked!) ? picked! : 'default', tier: top } : { runner, model };
}

/** A start card's step as it starts now: a model its tier chose that is gone since is the agent's default. */
export const startsNow = <T extends { runner: Runner; model: string; tier?: StepTier }>(s: T): T =>
  s.tier && !runnerModels(s.runner).includes(s.model) ? { ...s, model: 'default' } : s;

export const TIER_WORDS = {
  en: { small: 'small', middle: 'middle', strong: 'strong' },
  it: { small: 'piccolo', middle: 'medio', strong: 'forte' },
} as const;

/** What to say when the agent's default runs instead of the tier's model, and why; null when nothing is missing. */
export function tierNote(steps: readonly CardStep[], language: 'en' | 'it'): string | null {
  const s = steps.map(startsNow).find((x) => x.tier && x.model === 'default');
  if (!s) return null;
  const tier = TIER_WORDS[language][s.tier!];
  if (tierModel(s.runner, s.tier!) !== 'default')
    return language === 'it'
      ? `il lotto chiede il livello ${tier}, ma il tuo ultimo Salva non diceva che il livello di un passo sceglie il modello, quindi gira il predefinito di ${s.runner}; per cambiarlo, salva di nuovo la durata della coda`
      : `the batch asks for the ${tier} tier, but your last Save did not say that a step's tier picks the model, so ${s.runner}'s default runs; to change that, save the queue's length again`;
  return language === 'it'
    ? `${s.runner} non ha un modello attuale per il livello ${tier}, quindi gira il suo predefinito`
    : `${s.runner} has no current model for the ${tier} tier, so its default runs`;
}

/** Said before and after a Save of a queue on its agent's default: a step's tier picks the model, up to this one. */
export const tierPicks = (model: string, language: 'en' | 'it'): string =>
  language === 'it'
    ? `il livello di un passo sceglie il modello, fino a ${model}`
    : `a step's tier picks the model, up to ${model}`;

/** What the River needs beside a batch: a started one's tier and model from its card, and whether its Save covers a tier's. */
export function servedTiers(
  own: { state: string; steps: readonly CardStep[] } | null,
  live: { model: string; told: string | null } | null,
): { card?: { tier: StepTier | null; model: string }; told: boolean } {
  const steps = own?.state === 'approved' ? own.steps.map(startsNow) : [];
  const s = steps.find((x) => x.tier) ?? steps[0];
  return {
    ...(s ? { card: { tier: s.tier ?? null, model: s.model } } : {}),
    told: !live || live.model !== 'default' || live.told !== null,
  };
}
