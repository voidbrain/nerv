/** F-191-T11, F-192-T04, F-256-T13, F-258-T10: the switches and limits of config.json for what NERV does by itself. Plain TypeScript. */
export interface RepairLimits {
  /** F-256-T13: the keepers' repairs that may start in 24 hours, over all projects; 12 when absent (src/repair-day.ts). */
  repairsPerDay?: number;
  /** The tokens they may use in that time; 40 million when absent. */
  repairTokensPerDay?: number;
}
export interface Switches extends RepairLimits {
  /** F-192-T06: what may land lands on its own; on when absent. False: only a queue at its `queueOpenPrLimit` still lands. */
  autoLand?: boolean;
  /** F-192-T04: NERV reviews the open pull requests by itself; on when absent. Off, what needs a review does not land. */
  autoReview?: boolean;
  /** F-256-T13: the queues take the keepers' repairs before other steps; on when absent. Off, one that waits in a queue goes and one that runs is stopped. */
  autoRepair?: boolean;
  /** F-258-T10: new hours that no doubt keeps back become a pull request once a week; on when absent. Off, they are only proposed. */
  autoEstimate?: boolean;
}
export const SWITCH_SETTINGS: Record<keyof Switches, true> = {
  autoLand: true,
  autoReview: true,
  autoRepair: true,
  autoEstimate: true,
  repairsPerDay: true,
  repairTokensPerDay: true,
};
const LIMITS = ['repairsPerDay', 'repairTokensPerDay'] as const;
const isLimit = (key: keyof Switches): key is (typeof LIMITS)[number] => (LIMITS as readonly string[]).includes(key);

export function validateSwitches(raw: Record<string, unknown>): Switches {
  const out: Switches = {};
  for (const key of Object.keys(SWITCH_SETTINGS) as (keyof Switches)[]) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (isLimit(key)) {
      if (!Number.isSafeInteger(value) || (value as number) < 0)
        throw new Error(`Invalid ${key}: a whole number, 0 for none.`);
      out[key] = value as number;
    } else if (typeof value === 'boolean') out[key] = value;
    else throw new Error(`Invalid ${key}: true or false.`);
  }
  return out;
}
