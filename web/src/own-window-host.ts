import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import {
  INITIAL_OWN_WINDOWS,
  TokenHandoff,
  applyChannelToPage,
  clearNotice,
  markHere,
  openOwnWindow,
  openOwnWindowChannel,
  signOutCheck,
  windowPlaceState,
  type OwnWindowMessage,
  type OwnWindowPageState,
  type PopupWindow,
} from './own-window.ts';
import { Session } from './session.ts';

/** How long Bring back waits for the own window's gone notice before restoring the place by itself. */
const BRING_BACK_WAIT_MS = 150;
/** How long a window that said gone, but is still there, may take to load again, and how often to look. */
const RELOAD_WAIT_MS = 5000;
const RELOAD_LOOK_MS = 100;
/** Backup poll for popups closed by the OS without firing pagehide; runs only while this tab holds open popups. */
const CLOSED_POLL_MS = 1000;

export interface OwnWindowAttachment {
  readonly id: () => string;
  readonly isSignedIn: () => boolean;
  readonly onShow: () => void;
  readonly onBringBack: () => void;
}

/**
 * F-174-T45: coordinates the Coding page and its standalone browser windows over one same-origin BroadcastChannel,
 * keeps popup window references for Show it / Bring back / sign-out, and handles one-time admin-token handoff.
 */
@Injectable({ providedIn: 'root' })
export class OwnWindowHost {
  private readonly session = inject(Session);
  private readonly state = signal<OwnWindowPageState>(INITIAL_OWN_WINDOWS);
  readonly notice = computed(() => this.state().notice);
  /** Updated when an own window closes itself via its Close button so the Coding page removes it and refreshes. */
  readonly closedWindow = signal<{ id: string; seq: number } | null>(null);
  private readonly verifySignOut = signOutCheck(this.session);
  private readonly refs = new Map<string, PopupWindow>();
  private readonly returning = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly handoff = new TokenHandoff(typeof location === 'undefined' ? '' : location.origin);
  private readonly channel = openOwnWindowChannel((message) => this.hear(message));
  private ownWindow: OwnWindowAttachment | null = null;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private closedSeq = 0;

  constructor() {
    const offSignOut = this.session.onSignOut(() => this.onLocalSignOut());
    const onMessage = (event: MessageEvent<unknown>) => {
      this.handoff.handleMessage(event, () => (this.session.memoryOnly() ? this.session.token() || null : null));
    };
    const onVisible = () => this.checkClosed();
    if (typeof window !== 'undefined') {
      window.addEventListener('message', onMessage);
      window.addEventListener('focus', onVisible);
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => {
      offSignOut();
      if (typeof window !== 'undefined') {
        window.removeEventListener('message', onMessage);
        window.removeEventListener('focus', onVisible);
      }
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      this.stopPolling();
      for (const timer of this.returning.values()) clearTimeout(timer);
      this.returning.clear();
      this.handoff.revokeAll();
      this.channel.close();
    });
  }

  /** Asks any open standalone windows to announce themselves again (for example after a reload of Coding). */
  announcePage(): void {
    this.channel.post({ kind: 'who' });
  }

  post(message: OwnWindowMessage): void {
    this.channel.post(message);
  }

  attachOwnWindow(attachment: OwnWindowAttachment): () => void {
    this.ownWindow = attachment;
    return () => {
      if (this.ownWindow === attachment) this.ownWindow = null;
    };
  }

  isAway(id: string): boolean {
    return windowPlaceState(this.state(), id) === 'away';
  }

  clearNotice(id?: string): void {
    this.state.update((s) => clearNotice(s, id));
  }

  /** Opens `id` in its own browser window synchronously inside a click; returns false when refused or blocked. */
  popOut(id: string, unsaved: boolean): boolean {
    const opened = openOwnWindow(this.state(), id, {
      unsaved,
      open: (url, target, features) => window.open(url, target, features),
    });
    this.state.set(opened.state);
    if (!opened.popup) return false;
    this.cancelReturn(id);
    this.refs.set(id, opened.popup);
    this.startPolling();
    if (this.session.memoryOnly() && this.session.token()) this.handoff.offer(opened.popup, id);
    return true;
  }

  showIt(id: string): void {
    const ref = this.refs.get(id);
    if (ref && !ref.closed) ref.focus();
    this.channel.post({ kind: 'show', id });
  }

  bringBack(id: string): void {
    const ref = this.refs.get(id);
    if (ref?.closed) {
      this.dropRef(id);
      this.finishReturn(id);
      return;
    }
    this.channel.post({ kind: 'bring-back', id });
    // Wait briefly for the own window to reply gone (or stay if it holds text), else close and restore.
    this.cancelReturn(id);
    const timer = setTimeout(() => {
      const current = this.refs.get(id);
      if (current && !current.closed) current.close();
      this.dropRef(id);
      this.finishReturn(id);
    }, BRING_BACK_WAIT_MS);
    this.returning.set(id, timer);
  }

  /** Closes an away window because its Close button was pressed on the Coding page. */
  closeAway(id: string): void {
    if (!this.isAway(id) && !this.refs.has(id)) return;
    this.channel.post({ kind: 'bring-back', id });
    this.dropRef(id);
    this.finishReturn(id);
  }

  private hear(message: OwnWindowMessage): void {
    if (message.kind === 'signed-out') {
      void this.verifySignOut();
      return;
    }
    const own = this.ownWindow;
    if (own) {
      const ownId = own.id();
      if (message.kind === 'who' && own.isSignedIn() && ownId) this.channel.post({ kind: 'showing', id: ownId });
      else if (message.kind === 'show' && message.id === ownId) own.onShow();
      else if (message.kind === 'bring-back' && message.id === ownId) own.onBringBack();
      return;
    }
    if (message.kind === 'showing') {
      this.cancelReturn(message.id);
      this.handoff.revokeWindow(message.id);
      this.state.update((s) => applyChannelToPage(s, message));
    } else if (message.kind === 'gone') {
      // Bring back's own wait closes the window and restores the place.
      if (this.returning.has(message.id)) return;
      if (this.refs.has(message.id)) this.awaitReload(message.id);
      else this.state.update((s) => applyChannelToPage(s, message));
    } else if (message.kind === 'stay') {
      this.cancelReturn(message.id);
      this.state.update((s) => applyChannelToPage(s, message));
    } else if (message.kind === 'closed') {
      this.cancelReturn(message.id);
      this.dropRef(message.id);
      this.state.update((s) => applyChannelToPage(s, message));
      this.closedWindow.set({ id: message.id, seq: ++this.closedSeq });
    }
  }

  /** A window that says gone may only be loading again: its place comes back when it is closed or stays silent. */
  private awaitReload(id: string): void {
    const until = Date.now() + RELOAD_WAIT_MS;
    const look = () => {
      if (this.refs.get(id)?.closed !== false) {
        this.dropRef(id);
        this.finishReturn(id);
      } else if (Date.now() >= until) this.finishReturn(id);
      else this.returning.set(id, setTimeout(look, RELOAD_LOOK_MS));
    };
    this.returning.set(id, setTimeout(look, RELOAD_LOOK_MS));
  }

  private onLocalSignOut(): void {
    this.channel.post({ kind: 'signed-out' });
    this.resetPopups();
  }

  private resetPopups(): void {
    this.handoff.revokeAll();
    for (const timer of this.returning.values()) clearTimeout(timer);
    this.returning.clear();
    for (const ref of this.refs.values()) if (!ref.closed) ref.close();
    this.refs.clear();
    this.stopPolling();
    this.state.set(INITIAL_OWN_WINDOWS);
  }

  private dropRef(id: string): void {
    const ref = this.refs.get(id);
    if (!ref) return;
    this.handoff.revoke(ref);
    this.refs.delete(id);
    if (!this.refs.size) this.stopPolling();
  }

  private cancelReturn(id: string): void {
    const timer = this.returning.get(id);
    if (!timer) return;
    clearTimeout(timer);
    this.returning.delete(id);
  }

  private finishReturn(id: string): void {
    this.cancelReturn(id);
    this.state.update((s) => markHere(s, id));
  }

  private checkClosed(): void {
    for (const [id, ref] of [...this.refs.entries()]) {
      if (!ref.closed) continue;
      this.dropRef(id);
      this.finishReturn(id);
    }
  }

  private startPolling(): void {
    if (this.pollTimer !== undefined) return;
    this.pollTimer = setInterval(() => this.checkClosed(), CLOSED_POLL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer === undefined) return;
    clearInterval(this.pollTimer);
    this.pollTimer = undefined;
  }
}
