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

/** Whether the owner's Save of a queue covers this agent and model: his own choice, or a tier's model on the default. */
export function coversModel(
  saved: { runner: string; model: string },
  used: { runner: string; model: string },
): boolean {
  if (saved.runner !== used.runner) return false;
  if (saved.model === used.model) return true;
  const models = Object.hasOwn(TIER_MODELS, used.runner) ? Object.values(TIER_MODELS[used.runner as Runner]) : [];
  return saved.model === 'default' && models.includes(used.model);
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
): (step: string) => Pick<CardStep, 'runner' | 'model' | 'tier'> {
  const tiers = new Map(nodes.map((n) => [n.id, n.tier]));
  const follows = model === 'default' && runner !== 'opencode-local';
  const top = follows ? batchTier(steps.filter((s) => s.state !== 'skipped').map((s) => tiers.get(s.step))) : null;
  return (step) => (top && tiers.get(step) ? { runner, model: tierModel(runner, top), tier: top } : { runner, model });
}

export const TIER_WORDS = {
  en: { small: 'small', middle: 'middle', strong: 'strong' },
  it: { small: 'piccolo', middle: 'medio', strong: 'forte' },
} as const;

/** What to say when the tier's model is not there and the agent's default runs instead; null when nothing is missing. */
export function tierNote(steps: readonly CardStep[], language: 'en' | 'it'): string | null {
  const s = steps.find((x) => x.tier && x.model === 'default');
  if (!s) return null;
  const tier = TIER_WORDS[language][s.tier!];
  return language === 'it'
    ? `${s.runner} non ha un modello attuale per il livello ${tier}, quindi gira il suo predefinito`
    : `${s.runner} has no current model for the ${tier} tier, so its default runs`;
}
