/** Who holds a step's task claim, as the live index gives it (src/live-index.ts). Plain TypeScript. */
export interface StepClaim {
  owner: string;
  branch: string | null;
  since: string | null;
  expires: string | null;
}

export function claimOf(raw: unknown): StepClaim | null {
  const c = raw as Record<string, unknown> | null;
  if (!c || typeof c !== 'object' || typeof c.owner !== 'string' || !c.owner) return null;
  const opt = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null);
  return {
    owner: c.owner.slice(0, 80),
    branch: opt(c.branch, 150),
    since: opt(c.since, 40),
    expires: opt(c.expires, 40),
  };
}
