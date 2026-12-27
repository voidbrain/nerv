/**
 * F-130-T40: the model settings of the old dashboard on /full: how long the local model stays loaded (F-144-T07) and the
 * first reply cold and warm (F-144-T05). Plain TypeScript, no framework and no Node built-ins, so web/src/ imports it.
 */
import { cloudCategoryAllowed, type CloudCategories } from './cloud-categories.ts';
import type { DateLanguage } from './dates.ts';
import type { FirstTokenMedian } from './first-token.ts';
import type { LocalRoute } from './model.ts';

const ALWAYS = 'always';
/** What the service uses when nothing is saved (DEFAULT_KEEP_ALIVE in model.ts, which a page cannot import). */
export const DEFAULT_KEEP_LOADED = '30m';
export const KEEP_LOADED_CHOICES: readonly string[] = ['15m', '30m', '1h', '2h', '4h', '8h', '12h', '24h', ALWAYS];

/** The choice the saved local route stands for. */
export function keepLoadedValue(local?: LocalRoute): string {
  return local?.alwaysLoaded ? ALWAYS : (local?.keepAlive ?? DEFAULT_KEEP_LOADED);
}

/** The `warm` part of PUT /api/models for a choice: a duration also ends Always. */
export function keepLoadedChange(choice: string): { keepAlive?: string; alwaysLoaded: boolean } {
  return choice === ALWAYS ? { alwaysLoaded: true } : { keepAlive: choice, alwaysLoaded: false };
}

export interface FirstReplyRow {
  model: string;
  coldMs: number | null;
  coldSamples: number;
  warmMs: number | null;
  warmSamples: number;
}

/** One row per model from doctor's `firstToken`; none while it is still words ("no data yet") or not read. */
export function firstReplyRows(firstToken: unknown): FirstReplyRow[] {
  if (!firstToken || typeof firstToken !== 'object') return [];
  return Object.entries(firstToken as Record<string, { cold: FirstTokenMedian; warm: FirstTokenMedian }>).map(
    ([model, { cold, warm }]) => ({
      model,
      coldMs: cold.medianMs,
      coldSamples: cold.samples,
      warmMs: warm.medianMs,
      warmSamples: warm.samples,
    }),
  );
}

/** F-216-T18: the one cloud privacy switch shown in Models settings (`code`, denied by default). */
const CODE_COPY: Record<DateLanguage, { label: string; description: string }> = {
  en: {
    label: 'Code',
    description: "A job's changes and its step's goal go to the cloud provider, secrets hidden.",
  },
  it: {
    label: 'Codice',
    description: 'Le modifiche di un lavoro e lo scopo del passo vanno al fornitore cloud, con i segreti nascosti.',
  },
};

export interface CloudCodeRow {
  id: 'code';
  label: string;
  description: string;
  allowed: boolean;
}

/** The `code` cloud privacy switch with its bilingual wording and current allow/deny state. */
export function cloudCodeRow(categories: CloudCategories | undefined, lang: DateLanguage): CloudCodeRow {
  return {
    id: 'code',
    ...CODE_COPY[lang],
    allowed: cloudCategoryAllowed(categories, 'code'),
  };
}
