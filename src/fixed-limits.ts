// F-256-T73: a fixed limit says what happens when it is reached, and is a finding at 80 %.
export interface FixedLimit {
  name: string;
  max: number;
  /** What happens when the limit is reached. */
  whenReached: string;
}

export const LIMIT_WARNING_SHARE = 0.8;

/** Throws on a limit whose words about being reached are missing. */
export function refuseUnwordedLimits(limits: readonly FixedLimit[]): void {
  for (const limit of limits) {
    if (!limit.whenReached.trim()) {
      throw new Error(`Fixed limit "${limit.name}" does not say what happens when it is reached`);
    }
  }
}

/** One finding per limit whose measured use is at 80 % of its maximum or more; a limit not measured is skipped. */
export function limitFindings(limits: readonly FixedLimit[], used: Readonly<Record<string, number>>): string[] {
  refuseUnwordedLimits(limits);
  const findings: string[] = [];
  for (const limit of limits) {
    const value = used[limit.name];
    if (value === undefined || value < limit.max * LIMIT_WARNING_SHARE) continue;
    findings.push(`Limit "${limit.name}" is at ${value} of ${limit.max}; when reached: ${limit.whenReached}`);
  }
  return findings;
}
