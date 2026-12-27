/** F-185-T25: how the page says a step's and a batch's model tier, in English and Italian. Plain TypeScript. */
import { runRows, type RunSettings } from '../../src/queue-runs.ts';
import { TIER_WORDS, tierModel, type StepTier } from '../../src/step-tier.ts';

type PageLanguage = 'en' | 'it';
const TITLE = { en: 'Model tier', it: 'Livello del modello' } as const;
const DEFAULT = { en: "the agent's default", it: "predefinito dell'agente" } as const;

/** The whole words of the mark: "Model tier: strong". */
export const tierTitle = (tier: StepTier, language: PageLanguage): string =>
  `${TITLE[language]}: ${TIER_WORDS[language][tier]}`;

/** The short words, for a narrow line: "strong tier". */
const shortTier = (tier: StepTier, language: PageLanguage): string =>
  language === 'it' ? `livello ${TIER_WORDS.it[tier]}` : `${TIER_WORDS.en[tier]} tier`;

/** A step card's line of words, its tier last; a step without one keeps its words as they are. */
export function cardWords(tier: StepTier | null | undefined, language: PageLanguage, words: readonly string[]): string {
  return [...words, ...(tier ? [shortTier(tier, language)] : [])].join(' · ');
}

/** A band's lines, with the batch's tier and the model its queue runs it on first; a first line of its own stays. */
export function withTier<T extends { noteLead?: string; note?: string }>(
  lines: T,
  batch: { queue: number; tier?: StepTier | null },
  settings: RunSettings,
  now: number,
  language: PageLanguage,
): T & { noteLead?: string } {
  if (!batch.tier || lines.noteLead) return lines;
  const run = runRows(settings, now)
    .flatMap((r) => r.agents)
    .find((a) => a.queue === batch.queue)?.run;
  const model = run && (run.model === 'default' ? tierModel(run.runner, batch.tier) : run.model);
  const words = model ? ` · ${model === 'default' ? DEFAULT[language] : model}` : '';
  return { ...lines, noteLead: shortTier(batch.tier, language) + words };
}
