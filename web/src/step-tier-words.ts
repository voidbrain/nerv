/** F-185-T25: how the page says a step's and a batch's model tier, in English and Italian. Plain TypeScript. */
import type { BxLevel } from '@voidbrain/bricks/components';
import { runRows, type Runner, type RunSettings } from '../../src/queue-runs.ts';
import { STEP_TIERS, TIER_WORDS, tierModel, tierPicks, tierTop, type StepTier } from '../../src/step-tier.ts';

type PageLanguage = 'en' | 'it';
const TITLE = { en: 'Model tier', it: 'Livello del modello' } as const;
const DEFAULT = { en: "the agent's default", it: "predefinito dell'agente" } as const;

/** The whole words of the mark: "Model tier: strong". */
export const tierTitle = (tier: StepTier, language: PageLanguage): string =>
  `${TITLE[language]}: ${TIER_WORDS[language][tier]}`;

/** A step's tier as Bricks' bars, one to three filled, with the whole words; undefined without one. */
export const tierLevel = (tier: StepTier | null | undefined, language: PageLanguage): BxLevel | undefined =>
  tier ? { value: STEP_TIERS.indexOf(tier) + 1, label: tierTitle(tier, language) } : undefined;

/** The short words, for a narrow line: "strong tier". */
const shortTier = (tier: StepTier, language: PageLanguage): string =>
  language === 'it' ? `livello ${TIER_WORDS.it[tier]}` : `${TIER_WORDS.en[tier]} tier`;

/** A step card's line of words, its tier last; a step without one keeps its words as they are. */
export function cardWords(tier: StepTier | null | undefined, language: PageLanguage, words: readonly string[]): string {
  return [...words, ...(tier ? [shortTier(tier, language)] : [])].join(' · ');
}

/** The sentence beside a Save of a queue on its agent's default; '' when the owner chose the model or no tier picks one. */
export const tierHint =
  (language: () => PageLanguage) =>
  (runner: Runner, model: string): string => {
    const top = model === 'default' ? tierTop(runner) : null;
    if (!top) return '';
    const words = tierPicks(top, language());
    return `${words[0]!.toUpperCase()}${words.slice(1)}.`;
  };

/** What the service says of a queue's tiers: its started batch's card, and whether its Save covers a tier's model. */
export interface ServedTiers {
  card?: { tier: StepTier | null; model: string };
  told: boolean;
}

/**
 * A band's lines, with the batch's tier and the model it runs on as a line of its own, bars and words. A started batch
 * says its start card's; another, what its queue's setting and Save give it.
 */
export function withTier<T extends object>(
  lines: T,
  batch: { queue: number; tier?: StepTier | null; zone?: string },
  settings: RunSettings,
  now: number,
  language: PageLanguage,
  served?: ServedTiers,
): T & { level?: BxLevel } {
  // The card is the batch's on the lane; the Save is every batch's of the queue.
  const card = batch.zone === 'running' ? served?.card : undefined;
  const tier = card ? card.tier : batch.tier;
  if (!tier) return lines;
  const run = runRows(settings, now)
    .flatMap((r) => r.agents)
    .find((a) => a.queue === batch.queue)?.run;
  const follows = served?.told === false ? 'default' : run && tierModel(run.runner, tier);
  const model = card?.model ?? (run && (run.model === 'default' ? follows : run.model));
  const label = shortTier(tier, language) + (model ? ` · ${model === 'default' ? DEFAULT[language] : model}` : '');
  return { ...lines, level: { ...tierLevel(tier, language)!, label } };
}
