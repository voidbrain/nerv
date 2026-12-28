/**
 * F-193-T06: whether a stopped part of a plan can go on. `never`: it would stop again at the same place (the plan's
 * model answers or the part's actions are used up; nothing here raises or resets a limit), so it is not offered. `yet`:
 * something comes first (an approval card, room under the cloud's monthly limit). Calls no model.
 */
import { cloudBudgetRefusal, monthStart } from './cloud-budget.ts';
import { readConfig } from './config.ts';
import { readPrices } from './model-usage.ts';
import type { StopReason } from './orchestration-store.ts';
import { waitingCard } from './orchestration-turns.ts';
import type { Store } from './store.ts';

export interface ResumeBar {
  why: 'plan_calls' | 'actions' | 'card' | 'cloud';
  when: 'never' | 'yet';
}

export function resumeBar(
  store: Store,
  piece: { runId: string; chunkId: string; reason: StopReason },
  now: Date,
): ResumeBar | undefined {
  const { orchestration, home } = store;
  if (!orchestration.planCallsLeft(piece.runId)) return { why: 'plan_calls', when: 'never' };
  if (piece.reason === 'action_limit_reached') return { why: 'actions', when: 'never' };
  const sortieId = orchestration.pieceSortie(piece.runId, piece.chunkId);
  if (sortieId && waitingCard(store, sortieId)) return { why: 'card', when: 'yet' };
  if (piece.reason === 'cloud_limit_reached' && home) {
    // The brain checks each call again, on the pilot's own model; this only spares a call that is refused for sure.
    const cloud = readConfig(home).models?.cloud;
    const prices = readPrices(home);
    if (cloud?.enabled && cloudBudgetRefusal(cloud, store.usage.cloudSpend(monthStart(now), prices), prices))
      return { why: 'cloud', when: 'yet' };
  }
  return undefined;
}
