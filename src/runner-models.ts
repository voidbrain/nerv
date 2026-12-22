/**
 * F-259-T03: the models a runner's provider lists, read once a day (src/model-discovery.ts) and offered in place of the
 * list written in the code. Plain data and rules, no Node built-in: the web forms read the same list from the service.
 */
import { CLOUD_MODELS } from './cloud-models.ts';

export type ListedEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ListedModel {
  id: string;
  /** The provider's own name for it. */
  name: string;
  /** The model line as the provider names it (opus, sonnet…); null: in no line, so not offered. Never read from the id. */
  line: string | null;
  lifecycle: 'active' | 'deprecated' | 'retired';
  retiresAt: string | null;
  createdAt: string;
  /** The effort levels it takes: none is an empty list; null when the provider does not say. */
  effort: ListedEffort[] | null;
  maxInputTokens: number | null;
  maxTokens: number | null;
}
export interface ModelList {
  /** When the provider was asked. */
  at: string;
  models: ListedModel[];
  /** Every id a list held so far, so a model that leaves and comes back is told once. */
  seen: string[];
}
/** One list per runner that has one; a runner without one offers the names in the code. */
export type ModelLists = { claude?: ModelList };

let read: () => ModelLists = () => ({});
/** Says where this process finds the lists: a NERV process its data home, the web app what the service answered. */
export function provideModelLists(source: () => ModelLists): void {
  read = source;
}

const listOf = (runner: string): ModelList | undefined => (runner === 'claude' ? read().claude : undefined);

export function listedModel(runner: string, id: string): ListedModel | undefined {
  return listOf(runner)?.models.find((m) => m.id === id);
}

/** The models to offer: active or deprecated, in a line; null when there is no list (the names in the code then). */
export function offeredModels(runner: string): ListedModel[] | null {
  const offered = listOf(runner)?.models.filter((m) => m.lifecycle !== 'retired' && m.line !== null);
  return offered?.length ? offered : null;
}

/** The Claude models a role or a queue may pick now. */
export function claudeModels(): readonly string[] {
  return offeredModels('claude')?.map((m) => m.id) ?? CLOUD_MODELS;
}

/** A deprecated model's retirement day (null: none set yet); null for any other model. */
export function retirement(runner: string, id: string): { date: string | null } | null {
  const m = listedModel(runner, id);
  return m?.lifecycle === 'deprecated' ? { date: m.retiresAt?.slice(0, 10) ?? null } : null;
}

/** Whether a saved name reads as a Claude model. A saved choice outlives its list: a lost cache never stops NERV. */
export const claudeShaped = (name: string): boolean => /^claude-[a-z0-9.-]{1,90}$/.test(name);

/** Why the owner cannot pick this Claude model now, or undefined. */
export function claudeRefusal(id: string): string | undefined {
  if (listedModel('claude', id)?.lifecycle === 'retired') return `${id} is retired: it no longer answers.`;
  const offered = claudeModels();
  return offered.includes(id) ? undefined : `a cloud model is one of ${offered.join(', ')}; got "${id}".`;
}

/** Why a configured cloud model is not one to call: retired, or a name the Claude list does not have; else undefined. */
export function cloudModelProblem(id: string): { retired: boolean; text: string } | undefined {
  const listed = listedModel('claude', id);
  if (listed?.lifecycle === 'retired') return { retired: true, text: `${id} is retired: it no longer answers.` };
  // With no list read yet NERV cannot tell a wrong name from an older model.
  if (listed || !listOf('claude')) return undefined;
  return { retired: false, text: `${id} is not in the Claude list: check its name (nerv models).` };
}

/** Why this model cannot take the effort, or undefined (also when the provider does not say). */
export function effortRefusal(id: string, effort: ListedEffort): string | undefined {
  const levels = listedModel('claude', id)?.effort;
  if (!levels || levels.includes(effort)) return undefined;
  return levels.length
    ? `${id} does not take effort ${effort}: it takes ${levels.join(', ')}.`
    : `${id} takes no effort setting, so not ${effort}.`;
}

/** The newest active model of each line. */
export function newestOfLines(models: readonly ListedModel[]): ListedModel[] {
  const newest = new Map<string, ListedModel>();
  for (const m of models) {
    if (m.lifecycle !== 'active' || m.line === null) continue;
    const top = newest.get(m.line);
    if (!top || m.createdAt > top.createdAt) newest.set(m.line, m);
  }
  return [...newest.values()];
}

/** The newest active models nothing named before (`seen`: every id a list ever held): what the owner is told about. */
export function newInLine(seen: readonly string[], now: readonly ListedModel[]): ListedModel[] {
  const known = new Set<string>([...CLOUD_MODELS, ...seen]);
  return newestOfLines(now).filter((m) => !known.has(m.id));
}
