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
import { Session, type EndedBy } from './session.ts';

/** How long Bring back waits for the own window's gone notice before restoring the place by itself. */
const BRING_BACK_WAIT_MS = 150;
/** The same for Close, which a slow window with unsaved text must be able to refuse. */
const CLOSE_WAIT_MS = 1000;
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

/** What the Coding page does when an own window changed something of it. */
export interface CodingAttachment {
  readonly closed: (id: string) => void;
  readonly became: (id: string, to: string) => void;
  readonly changed: (id: string) => void;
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
  private readonly verifySignOut = signOutCheck(this.session);
  private readonly refs = new Map<string, PopupWindow>();
  private readonly returning = new Map<string, ReturnType<typeof setTimeout>>();
  /** Closing waits for these own windows to say whether they go. */
  private readonly asked = new Map<string, (goes: boolean) => void>();
  private readonly handoff = new TokenHandoff(typeof location === 'undefined' ? '' : location.origin);
  private readonly channel = openOwnWindowChannel((message) => this.hear(message));
  private ownWindow: OwnWindowAttachment | null = null;
  private coding: CodingAttachment | null = null;
  private pollTimer: ReturnType<typeof setInterval> | undefined;

  constructor() {
    const offSignOut = this.session.onSignOut((by) => this.onLocalSignOut(by));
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

  attachCoding(attachment: CodingAttachment): () => void {
    this.coding = attachment;
    return () => {
      if (this.coding === attachment) this.coding = null;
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

  bringBack(id: string, wait = BRING_BACK_WAIT_MS): void {
    const ref = this.refs.get(id);
    if (ref?.closed) {
      this.dropRef(id);
      this.finishReturn(id);
      return;
    }
    this.channel.post({ kind: 'bring-back', id });
    // Wait briefly for the own window to reply gone (or stay if it holds text), else close and restore.
    this.cancelReturn(id);
    this.returning.set(
      id,
      setTimeout(() => this.restore(id), wait),
    );
  }

  /** Close was pressed on the Coding page; false when the own window stays, for it holds unsaved text. */
  closeAway(id: string): Promise<boolean> {
    if (!this.isAway(id) && !this.refs.has(id)) return Promise.resolve(true);
    return new Promise((done) => {
      this.answer(id, false);
      this.asked.set(id, done);
      this.bringBack(id, CLOSE_WAIT_MS);
    });
  }
  private answer(id: string, goes: boolean): void {
    this.asked.get(id)?.(goes);
    this.asked.delete(id);
  }

  private restore(id: string): void {
    const ref = this.refs.get(id);
    if (ref && !ref.closed) ref.close();
    this.dropRef(id);
    this.finishReturn(id);
  }

  private hear(message: OwnWindowMessage): void {
    if (message.kind === 'signed-out') {
      void this.verifySignOut();
      return;
    }
    if (message.kind === 'sign-out') {
      // A paired app is a device of its own.
      if (this.session.token() && !this.session.paired()) this.session.end('elsewhere');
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
      this.answer(message.id, false);
      this.handoff.revokeWindow(message.id);
      this.state.update((s) => applyChannelToPage(s, message));
    } else if (message.kind === 'gone') {
      // Bring back's own wait closes the window and restores the place; Close goes on at once.
      if (this.asked.has(message.id)) this.restore(message.id);
      if (this.returning.has(message.id)) return;
      if (this.refs.has(message.id)) this.awaitReload(message.id);
      else this.state.update((s) => applyChannelToPage(s, message));
    } else if (message.kind === 'left') {
      // A whole Coding page now, so nothing here may close it.
      this.dropRef(message.id);
      this.finishReturn(message.id);
    } else if (message.kind === 'became') {
      this.cancelReturn(message.id);
      this.answer(message.id, false);
      const ref = this.refs.get(message.id);
      if (ref) this.refs.set(message.to, ref);
      this.refs.delete(message.id);
      this.state.update((s) => applyChannelToPage(s, message));
      this.coding?.became(message.id, message.to);
    } else if (message.kind === 'changed') {
      this.coding?.changed(message.id);
    } else if (message.kind === 'stay') {
      this.cancelReturn(message.id);
      this.answer(message.id, false);
      this.state.update((s) => applyChannelToPage(s, message));
    } else if (message.kind === 'closed') {
      this.cancelReturn(message.id);
      this.dropRef(message.id);
      this.state.update((s) => applyChannelToPage(s, message));
      this.answer(message.id, true);
      this.coding?.closed(message.id);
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

  private onLocalSignOut(by: EndedBy): void {
    if (by !== 'elsewhere') this.channel.post({ kind: by === 'owner' ? 'sign-out' : 'signed-out' });
    this.resetPopups();
  }

  private resetPopups(): void {
    this.handoff.revokeAll();
    for (const timer of this.returning.values()) clearTimeout(timer);
    this.returning.clear();
    for (const id of [...this.asked.keys()]) this.answer(id, false);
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
    this.answer(id, true);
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
