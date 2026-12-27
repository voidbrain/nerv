/**
 * F-130-T45: a scanned pairing QR opens `/#pair=XXXX-XXXX&until=<ms>`. The fragment never reaches the server; it is
 * taken out of the address and history at once, so Add to Home Screen saves the clean address and the installed app
 * keeps no code. The page only shows the code: it never pairs.
 */
export interface PairFragment {
  code: string;
  until: number;
}

/** The code read from the address at start, for the page that shows it (set once by main.ts). */
export const pairHandOver: { value: PairFragment | null } = { value: null };

export function takePairFragment(win: {
  location: Pick<Location, 'hash' | 'pathname' | 'search'>;
  history: Pick<History, 'replaceState'>;
}): PairFragment | null {
  const match = /^#pair=([A-Z2-9]{4}-[A-Z2-9]{4})&until=(\d{1,15})$/.exec(win.location.hash);
  if (!match) return null;
  win.history.replaceState(null, '', win.location.pathname + win.location.search);
  return { code: match[1]!, until: Number(match[2]) };
}

/** Whole minutes the code is still valid (rounded up); 0 when it ran out. */
export function pairLeft(until: number, now: number): number {
  return now >= until ? 0 : Math.ceil((until - now) / 60_000);
}
