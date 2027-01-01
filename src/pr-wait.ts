import type { IncomingMessage, ServerResponse } from 'node:http';
import { readConfig } from './config.ts';
import type { StoreApi } from './runtime.ts';

/** F-173-T07: where the lander (Harness `landing.waitService`) asks NERV to wait on PR events. */
export const PR_WAIT_PATH = '/api/pr-events/wait';

const CHECK_MS = 2000;
const LEASE_MS = 30_000;
/** Waits at once: more than NERV's landers need, and few enough that no local program can keep it busy. */
export const MAX_WAITS = 8;
let waits = 0;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const FORWARDED = ['x-forwarded-for', 'forwarded', 'tailscale-user-login'];

/** The lander holds no token: only a request that comes from this machine itself, not through a proxy, may ask. */
export function isOwnMachine(req: IncomingMessage): boolean {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  return (
    LOOPBACK.has(req.socket.remoteAddress ?? '') &&
    LOCAL_HOSTS.has(host) &&
    !FORWARDED.some((h) => req.headers[h] !== undefined)
  );
}

/**
 * B-653: a landing's two questions are answered after minutes, and the server closes a connection silent for 15 seconds:
 * every lander then read GitHub each minute instead. This is more than the longest wait below, 600 seconds.
 */
export function answersLate(req: IncomingMessage, res: ServerResponse): void {
  req.setTimeout(605_000);
  res.once('finish', () => req.socket.setTimeout(15_000));
}

function valid(b: Record<string, unknown>): b is { repo: string; prs: number[]; timeoutSeconds: number } {
  return (
    Object.keys(b).every((k) => ['repo', 'prs', 'timeoutSeconds'].includes(k)) &&
    typeof b.repo === 'string' &&
    /^[\w.-]+\/[\w.-]+$/.test(b.repo) &&
    Array.isArray(b.prs) &&
    b.prs.length >= 1 &&
    b.prs.length <= 50 &&
    b.prs.every((n) => Number.isInteger(n) && n >= 1) &&
    typeof b.timeoutSeconds === 'number' &&
    b.timeoutSeconds >= 1 &&
    b.timeoutSeconds <= 600
  );
}

/**
 * The lander's wait: answers `{ woken: true }` once one of the PRs gets an event on its thread, `{ woken: false }` at
 * the timeout. It renews a short lease on the PRs while it waits, so the poller stays on its short interval. It ends
 * when the lander is `gone`.
 */
export async function waitForPrEvent(
  store: StoreApi,
  body: Record<string, unknown>,
  gone: () => boolean = () => false,
): Promise<{ status: number; value: unknown }> {
  if (!valid(body) || !store.prWatch)
    return { status: 400, value: { error: 'Send { repo: "owner/name", prs: [numbers], timeoutSeconds: 1 to 600 }.' } };
  if (waits >= MAX_WAITS) return { status: 429, value: { error: 'Too many waits on PR events: poll GitHub.' } };
  waits++;
  try {
    const end = Date.now() + body.timeoutSeconds * 1000;
    const first = await store.prWatch(body.repo, body.prs, LEASE_MS);
    for (;;) {
      const left = end - Date.now();
      if (left <= 0 || gone()) return { status: 200, value: { woken: false } };
      await new Promise((r) => setTimeout(r, Math.min(CHECK_MS, left)));
      if (gone()) continue;
      if ((await store.prWatch(body.repo, body.prs, LEASE_MS)) !== first)
        return { status: 200, value: { woken: true } };
    }
  } finally {
    waits--;
  }
}

/**
 * The service's half of the wait: the nervous process leases the PRs (PrThreads.leasePrs). Who asks holds no token and a
 * thread is read from GitHub until its PR ends, so only the repositories NERV works in may be named.
 */
export function prWatchOf(service: {
  home: string | undefined;
  nervous: { call(method: string, params?: unknown): Promise<unknown> };
}) {
  return async (repo: string, prs: number[], ttlMs: number): Promise<string> => {
    const own = service.home ? (readConfig(service.home).codingRepos ?? []) : [];
    if (!own.some((r) => `voidbrain/${r.id}` === repo)) throw new Error(`${repo} is not one of codingRepos.`);
    return (await service.nervous.call('prs.watch', { repo, prs, ttlMs })) as string;
  };
}
