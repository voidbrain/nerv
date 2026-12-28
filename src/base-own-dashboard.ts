import type { HttpsGap } from './address-gap.ts';
import { phoneBaseResolver, servedBase, type TailscaleRun } from './pairing-qr.ts';

/**
 * F-163-T01: the dashboard origin this base announces to the others: config phone.url, else its tailnet name while
 * Tailscale serves NERV there (B-644: a tap on an address nothing answers opens nothing). The heartbeat reads it
 * synchronously, so the resolver, cached for a minute, is asked in the background and its last answer is used.
 */
export function ownDashboard(sources: {
  configured: () => string | undefined;
  port: number;
  run?: TailscaleRun;
  clock?: () => number;
}): { origin: () => string | undefined; gap: () => HttpsGap | undefined } {
  let origin: string | undefined;
  let gap: HttpsGap | undefined;
  const resolve = phoneBaseResolver({
    configured: sources.configured,
    tailnet: async () => {
      const served = await servedBase(sources.port, sources.run);
      gap = served.gap;
      return served.origin;
    },
    ...(sources.clock ? { clock: sources.clock } : {}),
  });
  let asks = 0;
  const ask = () => {
    const turn = ++asks;
    // An older answer never replaces a newer one.
    void resolve().then(
      (v) => {
        if (turn === asks) origin = v;
      },
      () => {},
    );
  };
  ask();
  return {
    origin: () => {
      ask();
      return origin;
    },
    gap: () => (origin ? undefined : gap),
  };
}
