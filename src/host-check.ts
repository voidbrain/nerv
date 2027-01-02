// B-287: the API listener answers only the Host names it serves. A DNS-rebinding page (a foreign name that resolves to
// 127.0.0.1) is same-origin with the listener, so the JSON-only rule of #700 no longer stops it; its Host header still
// names the foreign name, and is refused before routing.
import { isIP } from 'node:net';

/** The names this base serves besides loopback, read when a request names a host that is neither loopback nor an IP. */
export type HostNames = () => Promise<string[]>;

const bare = (name: string) => name.toLowerCase().replace(/\.$/, '');

/**
 * Whether a Host header names this listener: localhost, an IP literal (no name, so nothing to rebind; the listener binds
 * 127.0.0.1 and tailscale serve keeps the address the client used) or one of the served names, with any valid port.
 */
export function servesHost(host: string | undefined, names: readonly string[]): boolean {
  if (!host || !/^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?$/i.test(host)) return false;
  let hostname: string;
  try {
    const url = new URL(`http://${host}`);
    hostname = url.hostname;
  } catch {
    return false;
  }
  const name = bare(hostname.replace(/^\[(.*)\]$/, '$1'));
  if (name === 'localhost' || isIP(name)) return true;
  return names.some((n) => bare(n) === name);
}

/** Whether the page that asks is of the very address it asks, port included. */
export const ownOrigin = (host: string | undefined, origin: string | undefined): boolean =>
  !!host && (origin === `http://${host}` || origin === `https://${host}`);

/** The host name of an http(s) address, or undefined. */
const hostOf = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && url.hostname ? bare(url.hostname) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * This base's served names: the configured phone address (config phone.url, read each time) and the tailnet name with
 * its short MagicDNS name, looked up at most once per ttlMs so a stream of foreign Hosts cannot keep Tailscale busy.
 */
export function servedHostNames(sources: {
  configured: () => string | undefined;
  tailnet: () => Promise<string | undefined>;
  ttlMs?: number;
  clock?: () => number;
}): HostNames {
  const ttl = sources.ttlMs ?? 60_000;
  const now = sources.clock ?? Date.now;
  let cached: { at: number; value: Promise<string[]> } | undefined;
  return async () => {
    let configured: string | undefined;
    try {
      configured = hostOf(sources.configured());
    } catch {
      configured = undefined;
    }
    if (!cached || now() - cached.at >= ttl)
      cached = {
        at: now(),
        value: sources.tailnet().then(
          (base) => {
            const name = hostOf(base);
            return name ? [name, name.split('.')[0]!] : [];
          },
          () => [],
        ),
      };
    const tailnet = await cached.value;
    return [...new Set([...(configured ? [configured] : []), ...tailnet])];
  };
}
