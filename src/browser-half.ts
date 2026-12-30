// F-130-T59 (docs/decisions/browser-sign-in.md): the page's half of a browser's sign-in, for every page of NERV: the
// workspace's Session and, built into a plain script (tools/build-dashboard-dates.mjs), the older dashboard. Nothing is
// imported here for that reason. The half is a part that stays (32 characters), then a count (8) and random bits (32)
// that each renewal replaces.
type Place = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined;
type Kept = () => Place;
export type Renewal =
  /** `page`: the new half, when it was replaced. */
  | { kind: 'yes'; token: string; expiresInMs: number; page?: string }
  /** `old`: an outdated half came back, so NERV ended the sign-in. */
  | { kind: 'no'; old: boolean }
  /** NERV did not say. */
  | { kind: 'later' };

const KEY = 'nerv.browser';
/** What the page asked for and has no answer to yet: it is kept before it is sent, so the same can be asked again. */
const NEXT_KEY = 'nerv.browser.next';
const STAYS = 32;
/** A browser writes what a page keeps to disk within this time; then the page tells NERV that it keeps the new half. */
export const KEPT_AFTER_MS = 2 * 60_000;

function read(kept: Kept, key: string): string {
  try {
    return kept()?.getItem(key) ?? '';
  } catch {
    return '';
  }
}

export const browserHalf = (kept: Kept): string => read(kept, KEY);

/** Keeps a new half, or none; what was asked for with the one before is over. */
export function keepBrowserHalf(kept: Kept, page: string): void {
  try {
    if (page) kept()?.setItem(KEY, page);
    else kept()?.removeItem(KEY);
    kept()?.removeItem(NEXT_KEY);
  } catch {
    /* storage blocked: this tab only */
  }
}

const countOf = (part: string) => parseInt(part.slice(0, 8), 16) || 0;

/** What a renewal of `page` asks for: the one that got no answer before, else a new one. */
export function nextPart(kept: Kept, page: string): { next: string; again: boolean } {
  const count = countOf(page.slice(STAYS)) + 1;
  const waiting = read(kept, NEXT_KEY);
  if (/^[a-f0-9]{40}$/.test(waiting) && countOf(waiting) === count) return { next: waiting, again: true };
  const random = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0'));
  const next = count.toString(16).padStart(8, '0') + random.join('');
  try {
    kept()?.setItem(NEXT_KEY, next);
  } catch {
    /* storage blocked */
  }
  return { next, again: false };
}

async function once(
  kept: Kept,
  post: (body: { page: string; next: string }) => Promise<Response>,
): Promise<{ answer: Renewal; again: boolean }> {
  const page = browserHalf(kept);
  if (!page) return { answer: { kind: 'no', old: false }, again: false };
  const { next, again } = nextPart(kept, page);
  let status: number;
  let said: { token?: unknown; expiresInMs?: unknown; turned?: unknown; old?: unknown };
  try {
    const response = await post({ page, next });
    status = response.status;
    said = (await response.json()) as typeof said;
  } catch {
    return { answer: { kind: 'later' }, again };
  }
  if (status >= 500 || status === 429) return { answer: { kind: 'later' }, again };
  const now = browserHalf(kept);
  if (status !== 200 || typeof said.token !== 'string') {
    // Another tab got a newer half meanwhile.
    if (status === 401 && now && now !== page) return once(kept, post);
    if (status === 401) keepBrowserHalf(kept, '');
    return { answer: { kind: 'no', old: said.old === true }, again };
  }
  // Signed out meanwhile, in another tab.
  if (!now) return { answer: { kind: 'no', old: false }, again };
  const renewed = page.slice(0, STAYS) + next;
  // An answer that comes late never goes over a newer half, or over a new sign-in, of another tab.
  const sameSignIn = now.slice(0, STAYS) === page.slice(0, STAYS);
  const mine = said.turned === true && sameSignIn && countOf(now.slice(STAYS)) <= countOf(next);
  if (mine) keepBrowserHalf(kept, renewed);
  else if (read(kept, NEXT_KEY) === next)
    try {
      kept()?.removeItem(NEXT_KEY);
    } catch {
      /* storage blocked */
    }
  const lasts = typeof said.expiresInMs === 'number' ? said.expiresInMs : 0;
  return {
    answer: { kind: 'yes', token: said.token, expiresInMs: lasts, ...(mine && { page: renewed }) },
    again: again && said.turned === true,
  };
}

/**
 * The browser's next session. After a request that had no answer the half is replaced once more: what that request
 * carried is then over.
 */
export async function renewBrowser(
  kept: Kept,
  post: (body: { page: string; next: string }) => Promise<Response>,
): Promise<Renewal> {
  const first = await once(kept, post);
  if (first.answer.kind !== 'yes' || !first.again) return first.answer;
  const second = await once(kept, post);
  return second.answer.kind === 'later' ? first.answer : second.answer;
}
