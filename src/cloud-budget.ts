import type { CloudRoute } from './model.ts';
import type { Price } from './model-usage.ts';
import { cloudModelProblem } from './runner-models.ts';
/**
 * F-156-T01: the monthly euro limit NERV checks before each cloud call. The spend is an estimate: the provider's token
 * reports priced with the owner's snapshots (model-prices.json), USD turned into euros by the owner's rate. Nothing is
 * guessed: an unknown price, rate or spend refuses the call.
 */
/** Estimated spend by currency since the month started; null when a cloud call in it has no cost. */
export type CloudSpend = Record<string, number> | null;
/** The calendar month starts at 00:00 UTC on the 1st. */
export function monthStart(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}
function inEur(spend: CloudSpend | undefined, eurPerUsd: number | undefined): number | null {
  if (!spend) return null;
  let total = 0;
  for (const [currency, amount] of Object.entries(spend)) {
    if (currency === 'EUR') total += amount;
    else if (currency === 'USD' && eurPerUsd) total += amount * eurPerUsd;
    else return null;
  }
  return total;
}
/** Why the next cloud call is refused, or undefined when it may go. */
export function cloudBudgetRefusal(
  cloud: CloudRoute,
  spend: CloudSpend | undefined,
  prices: readonly Price[],
): string | undefined {
  const limit = cloud.monthlyLimitEur;
  if (limit === undefined)
    return 'Cloud route refused: no monthly limit is set. Set one with: nerv models cloud limit EUROS';
  const price = prices.find((p) => p.route === 'cloud' && p.model === cloud.model);
  // F-259-T03: a retired model, or a mistyped one, is said as such. One with a price goes on: it may be an alias.
  const problem = cloudModelProblem(cloud.model);
  if (problem && (problem.retired || !price)) return `Cloud route refused: ${problem.text}`;
  if (!price || !(price.currency === 'EUR' || (price.currency === 'USD' && cloud.eurPerUsd)))
    return `Cloud route refused: no price snapshot in euros for ${cloud.model} (model-prices.json, and for USD prices the rate: nerv models cloud rate EUR_PER_USD), so its cost cannot be estimated.`;
  const spent = inEur(spend, cloud.eurPerUsd);
  if (spent === null) return "Cloud route refused: this month's cloud spend cannot be estimated.";
  if (spent >= limit)
    return `Cloud route refused: the estimated spend this month (about €${spent.toFixed(2)}) has reached the monthly limit of €${limit}. It resets on the 1st.`;
  return undefined;
}
/** The `models` line: the month's estimated spend against the limit, with an alert from 80 percent. */
export function cloudBudgetLine(
  cloud: CloudRoute | undefined,
  spend: CloudSpend | undefined,
  unpriced: readonly string[] = [],
): string {
  if (cloud?.monthlyLimitEur === undefined)
    return 'Cloud spend: no monthly limit, so cloud calls are refused (models cloud limit EUROS)';
  const spent = inEur(spend, cloud.eurPerUsd);
  const rate = cloud.eurPerUsd ? `, USD at ${cloud.eurPerUsd} € each` : '';
  if (spent === null) {
    const missing = unpriced.length ? `: no price for ${unpriced.join(', ')} in model-prices.json` : '';
    return `Cloud spend this month cannot be estimated${missing} (limit €${cloud.monthlyLimitEur}${rate})`;
  }
  const alert = spent >= cloud.monthlyLimitEur * 0.8 ? ' · 80% of the limit reached' : '';
  return `Cloud spend this month: about €${spent.toFixed(2)} of €${cloud.monthlyLimitEur} (an estimate from the price snapshots${rate})${alert}`;
}
