/** B-195: the dashboard session of this tab, and its 12 h bound (the server ends the session on its own clock too). */
const SESSION_KEY = 'nerv.session';
const SESSION_MS = 12 * 3600 * 1000;

/** sessionStorage of this tab, or undefined where the browser blocks it. */
type TabStorage = () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined;

/** A dashboard session rides this tab until it closes or the 12 h pass. False where storage is blocked. */
export function keepTabSession(storage: TabStorage, token: string): boolean {
  try {
    const tab = storage();
    tab?.setItem(SESSION_KEY, JSON.stringify({ token, expires: Date.now() + SESSION_MS }));
    return !!tab;
  } catch {
    return false;
  }
}

/** This tab's unexpired dashboard session token, dropping an expired or broken entry. */
export function keptTabSession(storage: TabStorage): string {
  let raw: string | null;
  try {
    raw = storage()?.getItem(SESSION_KEY) ?? null;
  } catch {
    return '';
  }
  if (!raw) return '';
  try {
    const v = JSON.parse(raw) as { token?: unknown; expires?: unknown };
    if (typeof v.token === 'string' && typeof v.expires === 'number' && v.expires > Date.now()) return v.token;
  } catch {
    /* broken entry: cleared below */
  }
  dropTabSession(storage);
  return '';
}

export function dropTabSession(storage: TabStorage): void {
  try {
    storage()?.removeItem(SESSION_KEY);
  } catch {
    /* storage blocked: the token is gone from memory, which is what ends it */
  }
}
