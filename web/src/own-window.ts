/**
 * F-174-T45: pure state, message validation and memory-only admin-token handoff for opening a Coding page window in its
 * own browser window. Plain TypeScript with no Angular imports so unit tests run it directly in Node.
 */
import { DATABASE_ID, GIT_ID } from '../../src/terminal-windows.ts';
import { oneAtATime } from './one-at-a-time.ts';
import { RequestError, type Session } from './session.ts';

export const OWN_WINDOW_CHANNEL = 'nerv-coding-windows';
export const COMPARE_WINDOW_ID = 'compare';
export const OWN_WINDOW_FEATURES = 'popup,width=1000,height=760';
export const AUTH_ASK_KIND = 'nerv-own-window-auth-ask';
export const AUTH_TOKEN_KIND = 'nerv-own-window-auth-token';
/** How long a newly opened window may ask its opener for an in-memory admin token before the offer lapses. */
export const HANDOFF_TTL_MS = 15_000;

const WINDOW_UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const SAFE_ORIGIN = /^https?:\/\/[^/\s?#]+$/;

export interface PopupWindow {
  readonly closed: boolean;
  focus(): void;
  close(): void;
  postMessage(message: unknown, targetOrigin: string): void;
}

/** Messages on the same-origin BroadcastChannel: window ids only, never terminal text, tokens or paths. */
export type OwnWindowMessage =
  | { readonly kind: 'who' }
  | { readonly kind: 'showing'; readonly id: string }
  | { readonly kind: 'gone'; readonly id: string }
  | { readonly kind: 'show'; readonly id: string }
  | { readonly kind: 'bring-back'; readonly id: string }
  | { readonly kind: 'stay'; readonly id: string }
  | { readonly kind: 'closed'; readonly id: string }
  /** It shows another terminal now, one that was opened again. */
  | { readonly kind: 'became'; readonly id: string; readonly to: string }
  /** What it stored of itself changed, such as its folder. */
  | { readonly kind: 'changed'; readonly id: string }
  /** It is no own window any more: its page went on to the whole of Coding. */
  | { readonly kind: 'left'; readonly id: string }
  /** A credential was refused: each tab asks about its own. */
  | { readonly kind: 'signed-out' }
  /** F-130-T59: the owner pressed Sign out: every tab of this browser ends. */
  | { readonly kind: 'sign-out' };

export type WindowPlaceState = 'here' | 'away';

export interface OwnWindowPageState {
  readonly away: ReadonlySet<string>;
  readonly notice: { readonly id: string; readonly kind: 'popup-blocked' | 'unsaved' } | null;
}

export const INITIAL_OWN_WINDOWS: OwnWindowPageState = {
  away: new Set(),
  notice: null,
};

export interface AuthAskMessage {
  readonly kind: typeof AUTH_ASK_KIND;
  readonly id: string;
}

export interface AuthTokenMessage {
  readonly kind: typeof AUTH_TOKEN_KIND;
  readonly id: string;
  readonly token: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isOwnWindowId(value: unknown): value is string {
  return typeof value === 'string' && (value === COMPARE_WINDOW_ID || WINDOW_UUID.test(value));
}

export function parseOwnWindowId(value: unknown): string | null {
  return isOwnWindowId(value) ? value : null;
}

/** Address of a single Coding window: one parameter holding only the validated window id. */
export function ownWindowUrl(id: string): string {
  if (!isOwnWindowId(id)) throw new Error('Invalid window id.');
  return `/coding?window=${id}`;
}

export function isSafeOrigin(origin: unknown): origin is string {
  return typeof origin === 'string' && SAFE_ORIGIN.test(origin);
}

export function isOwnWindowMessage(value: unknown): value is OwnWindowMessage {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  const { kind, id } = value;
  if (kind === 'who' || kind === 'signed-out' || kind === 'sign-out') return keys.length === 1;
  if (kind === 'became') return keys.length === 3 && isOwnWindowId(id) && isOwnWindowId(value['to']);
  if (
    kind === 'showing' ||
    kind === 'gone' ||
    kind === 'show' ||
    kind === 'bring-back' ||
    kind === 'stay' ||
    kind === 'closed' ||
    kind === 'changed' ||
    kind === 'left'
  )
    return keys.length === 2 && isOwnWindowId(id);
  return false;
}

export function windowPlaceState(state: OwnWindowPageState, id: string): WindowPlaceState {
  return state.away.has(id) ? 'away' : 'here';
}

export function markAway(state: OwnWindowPageState, id: string): OwnWindowPageState {
  if (!isOwnWindowId(id)) return state;
  const away = new Set(state.away);
  away.add(id);
  return { away, notice: state.notice?.id === id ? null : state.notice };
}

export function markHere(state: OwnWindowPageState, id: string): OwnWindowPageState {
  if (!state.away.has(id) && state.notice?.id !== id) return state;
  const away = new Set(state.away);
  away.delete(id);
  return { away, notice: state.notice?.id === id ? null : state.notice };
}

export function markRefused(
  state: OwnWindowPageState,
  id: string,
  kind: 'popup-blocked' | 'unsaved',
): OwnWindowPageState {
  if (!isOwnWindowId(id)) return state;
  return { away: state.away, notice: { id, kind } };
}

export function clearNotice(state: OwnWindowPageState, id?: string): OwnWindowPageState {
  if (!state.notice || (id !== undefined && state.notice.id !== id)) return state;
  return { away: state.away, notice: null };
}

export function applyChannelToPage(state: OwnWindowPageState, message: OwnWindowMessage): OwnWindowPageState {
  switch (message.kind) {
    case 'showing':
      return markAway(state, message.id);
    case 'gone':
    case 'closed':
    case 'left':
      return markHere(state, message.id);
    case 'became':
      return markAway(markHere(state, message.id), message.to);
    case 'stay':
      return markRefused(state, message.id, 'unsaved');
    default:
      return state;
  }
}

/** Whether moving `id` between the Coding page and its own browser window would lose unsaved or typed text. */
export function windowHoldsText(
  id: string,
  held: { readonly fileUnsaved: boolean; readonly commitMessage: string; readonly sql: string },
): boolean {
  if (id === GIT_ID) return held.commitMessage.trim().length > 0;
  if (id === DATABASE_ID) return held.sql.trim().length > 0;
  return held.fileUnsaved;
}

/**
 * Asks the service once with this tab's own credential after a remote signed-out hint; only its own 401 ends the
 * session, network errors end nothing, and concurrent hints share one check.
 */
export function signOutCheck(session: Pick<Session, 'token' | 'request' | 'end'>): () => Promise<void> {
  return oneAtATime(async () => {
    const token = session.token();
    if (!token) return;
    try {
      await session.request('update/status', { method: 'GET' });
    } catch (e) {
      if (e instanceof RequestError && e.status === 401 && session.token() === token) session.end();
    }
  });
}

/**
 * Opens a window in its own browser window synchronously inside a click. An editor with unsaved text stays in the page
 * without opening a window; a blocked popup (null return) leaves the window in the page with a notice.
 */
export function openOwnWindow(
  state: OwnWindowPageState,
  id: string,
  options: {
    unsaved: boolean;
    open: (url: string, target: string, features: string) => PopupWindow | null;
  },
): { state: OwnWindowPageState; popup: PopupWindow | null } {
  if (!isOwnWindowId(id)) return { state, popup: null };
  if (options.unsaved) return { state: markRefused(state, id, 'unsaved'), popup: null };
  // Empty window name so nothing is placed in window.name; no noopener so sessionStorage copies and source matches.
  const popup = options.open(ownWindowUrl(id), '', OWN_WINDOW_FEATURES);
  if (!popup) return { state: markRefused(state, id, 'popup-blocked'), popup: null };
  return { state: markAway(state, id), popup };
}

export function isAuthAsk(value: unknown): value is AuthAskMessage {
  if (!isPlainObject(value)) return false;
  return Object.keys(value).length === 2 && value['kind'] === AUTH_ASK_KIND && isOwnWindowId(value['id']);
}

export function isAuthToken(value: unknown): value is AuthTokenMessage {
  if (!isPlainObject(value)) return false;
  return (
    Object.keys(value).length === 3 &&
    value['kind'] === AUTH_TOKEN_KIND &&
    isOwnWindowId(value['id']) &&
    typeof value['token'] === 'string' &&
    value['token'].length > 0
  );
}

/**
 * One-time postMessage handoff of a pasted in-memory admin token from the Coding page to the exact popup window
 * reference it opened, pinned to this page's own origin and revoked as soon as the child signs in, closes, or lapses.
 */
export class TokenHandoff {
  private readonly ownOrigin: string;
  private readonly now: () => number;
  private readonly pending = new Map<PopupWindow, { id: string; expiresAt: number }>();

  constructor(ownOrigin: string, now: () => number = () => Date.now()) {
    this.ownOrigin = ownOrigin;
    this.now = now;
  }

  offer(popup: PopupWindow, id: string): void {
    if (!isSafeOrigin(this.ownOrigin) || !isOwnWindowId(id) || popup.closed) return;
    this.prune();
    this.pending.set(popup, { id, expiresAt: this.now() + HANDOFF_TTL_MS });
  }

  revoke(popup: PopupWindow): void {
    this.pending.delete(popup);
  }

  revokeWindow(id: string): void {
    for (const [popup, entry] of this.pending) if (entry.id === id) this.pending.delete(popup);
  }

  revokeAll(): void {
    this.pending.clear();
  }

  size(): number {
    this.prune();
    return this.pending.size;
  }

  handleMessage(
    event: { readonly origin: string; readonly source: unknown; readonly data: unknown },
    memoryToken: () => string | null,
  ): boolean {
    this.prune();
    if (!isSafeOrigin(this.ownOrigin) || event.origin !== this.ownOrigin) return false;
    if (!isAuthAsk(event.data)) return false;
    const popup = event.source as PopupWindow;
    const entry = this.pending.get(popup);
    if (!entry) return false;
    if (entry.id !== event.data.id || popup.closed || this.now() > entry.expiresAt) {
      if (popup.closed || this.now() > entry.expiresAt) this.pending.delete(popup);
      return false;
    }
    // Consume before sending so the token can never be handed over twice.
    this.pending.delete(popup);
    const token = memoryToken();
    if (!token) return false;
    popup.postMessage({ kind: AUTH_TOKEN_KIND, id: entry.id, token } satisfies AuthTokenMessage, this.ownOrigin);
    return true;
  }

  private prune(): void {
    const now = this.now();
    for (const [popup, entry] of this.pending) if (popup.closed || now > entry.expiresAt) this.pending.delete(popup);
  }
}

/**
 * Child side of the one-time handoff: accepts a memory token only from window.opener at our own origin while unsigned.
 */
export function acceptAuthToken(
  event: { readonly origin: string; readonly source: unknown; readonly data: unknown },
  expected: {
    readonly ownOrigin: string;
    readonly opener: unknown;
    readonly id: string;
    readonly alreadySignedIn: boolean;
  },
): string | null {
  if (expected.alreadySignedIn) return null;
  if (!isSafeOrigin(expected.ownOrigin) || event.origin !== expected.ownOrigin) return null;
  if (!expected.opener || event.source !== expected.opener) return null;
  if (!isAuthToken(event.data) || event.data.id !== expected.id) return null;
  return event.data.token;
}

export interface OwnWindowChannel {
  post(message: OwnWindowMessage): void;
  close(): void;
}

/** Same-origin BroadcastChannel that drops any message whose shape does not match OwnWindowMessage. */
export function openOwnWindowChannel(onMessage: (message: OwnWindowMessage) => void): OwnWindowChannel {
  if (typeof BroadcastChannel !== 'function') return { post: () => {}, close: () => {} };
  const channel = new BroadcastChannel(OWN_WINDOW_CHANNEL);
  channel.onmessage = (event: MessageEvent<unknown>) => {
    if (isOwnWindowMessage(event.data)) onMessage(event.data);
  };
  return {
    post(message: OwnWindowMessage) {
      try {
        channel.postMessage(message);
      } catch {
        /* channel closed */
      }
    },
    close() {
      channel.close();
    },
  };
}
