/** F-191-T11, F-192-T04: the switches of config.json for what NERV does with pull requests by itself. Plain TypeScript. */
const SWITCHES = ['autoLand', 'autoReview'] as const;

export function validateSwitches(raw: Record<string, unknown>): Partial<Record<(typeof SWITCHES)[number], boolean>> {
  const out: Partial<Record<(typeof SWITCHES)[number], boolean>> = {};
  for (const key of SWITCHES) {
    if (!(key in raw)) continue;
    const value = raw[key];
    if (typeof value !== 'boolean') throw new Error(`Invalid ${key}: true or false.`);
    out[key] = value;
  }
  return out;
}
