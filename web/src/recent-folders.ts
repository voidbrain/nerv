type Kept = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** F-174-T92: the places used last on the Coding page, on this device. */
const RECENT_KEY = 'nerv.coding.folders';

export function readRecent(storage: Kept = localStorage): string[] {
  try {
    const kept: unknown = JSON.parse(storage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveRecent(recent: readonly string[], storage: Kept = localStorage): void {
  try {
    storage.setItem(RECENT_KEY, JSON.stringify(recent));
  } catch {
    // The browser keeps nothing: the page still knows while it is open.
  }
}

/** F-174-T93: they are names of the owner's projects, so they go with the sign-in. */
export function forgetRecent(storage: Pick<Kept, 'removeItem'> | undefined): void {
  try {
    storage?.removeItem(RECENT_KEY);
  } catch {
    // Nothing kept.
  }
}
