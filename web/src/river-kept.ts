// What the River keeps on this device: the cards and pool groups left open, and the wide plan.

/**
 * F-238-T07 (compact-1440.png): the cards opened on this device, batches by their label ("Q-01·14"), landers and trains
 * by their River id; every other card is compact.
 */
export const OPEN_CARDS_KEY = 'nerv.river.openCards';
/** F-181-T26: the plan column widened on this device. */
export const PLAN_WIDE_KEY = 'nerv.river.planWide';
/** F-181-T28: the pool groups and milestones open on this device, by id (bx-river's openGroups). */
export const OPEN_GROUPS_KEY = 'nerv.river.openGroups';

/** F-181-T28: the open pool groups and milestones kept on this device; null before any fold, bx-river's default. */
export function storedOpenGroups(): string[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_GROUPS_KEY) ?? 'null') as unknown;
    return Array.isArray(v) ? v.filter((g): g is string => typeof g === 'string') : null;
  } catch {
    return null;
  }
}

export function storedOpenCards(): string[] {
  try {
    // The choices kept before the River opened compact: they said which cards were folded.
    localStorage.removeItem('nerv.river.folded');
    const v = JSON.parse(localStorage.getItem(OPEN_CARDS_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function storedFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
}
