/**
 * GitHub's request limit, from the headers of an answer of its own (`gh api … -i`): `gh api rate_limit` was seen to say
 * 482 used while they said 5000 of 5000 (B-516-T15). `resetAt` in milliseconds; null when a header is missing.
 */
export function limitOf(answer: string): { remaining: number; resetAt: number } | null {
  const header = (name: string) => new RegExp(`^${name}: *(\\d+)\\s*$`, 'im').exec(answer)?.[1];
  const [remaining, reset] = [header('x-ratelimit-remaining'), header('x-ratelimit-reset')];
  return remaining === undefined || reset === undefined
    ? null
    : { remaining: Number(remaining), resetAt: Number(reset) * 1000 };
}
