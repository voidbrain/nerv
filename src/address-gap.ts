/**
 * B-644: why a base has no https address in the Bases menu. A base says of itself `off` (Tailscale serves no NERV there)
 * or `unknown` (it could not ask Tailscale). The base that lists it adds `cannot-ask` (it could not ask Tailscale whose
 * the announced address is) and `refused` (the address is not that base's own). Plain TypeScript, shared with the pages.
 */
export type HttpsGap = 'off' | 'unknown';
export type AddressGap = HttpsGap | 'cannot-ask' | 'refused';

export const isHttpsGap = (value: unknown): value is HttpsGap => value === 'off' || value === 'unknown';
export const isAddressGap = (value: unknown): value is AddressGap =>
  isHttpsGap(value) || value === 'cannot-ask' || value === 'refused';
