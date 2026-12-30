/** F-191-T11, F-192-T04, F-256-T13: the switches of config.json for what NERV does with pull requests by itself. Plain TypeScript. */
export interface Switches {
  /** F-192-T06: what may land lands on its own; on when absent. False: only a queue at its `queueOpenPrLimit` still lands. */
  autoLand?: boolean;
  /** F-192-T04: NERV reviews the open pull requests by itself; on when absent. Off, what needs a review does not land. */
  autoReview?: boolean;
  /** F-256-T13: the queues take the keepers' repairs before other steps; on when absent. Off, one that a queue holds ends. */
  autoRepair?: boolean;
  /** F-258-T10: new hours that no doubt keeps back become a pull request once a week; on when absent. Off, they are only proposed. */
  autoEstimate?: boolean;
}
export const SWITCH_SETTINGS: Record<keyof Switches, true> = {
  autoLand: true,
  autoReview: true,
  autoRepair: true,
  autoEstimate: true,
};

export function validateSwitches(raw: Record<string, unknown>): Switches {
  const out: Switches = {};
  for (const key of Object.keys(SWITCH_SETTINGS) as (keyof Switches)[]) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (typeof value !== 'boolean') throw new Error(`Invalid ${key}: true or false.`);
    out[key] = value;
  }
  return out;
}
