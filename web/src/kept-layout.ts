import { DestroyRef, computed, effect, inject, untracked, type WritableSignal } from '@angular/core';
import type { SavedWindow } from '../../src/terminal-view.ts';
import { placed } from '../../src/terminal-windows.ts';
import type { OwnWindowHost } from './own-window-host.ts';
import { changeWindow, readLayout, saveCoding, withId, withStored } from './own-window-layout.ts';
import { atKeptPlaces, screenSet, withOwn } from './screen-set.ts';
import type { Session } from './session.ts';

const SAVE_AFTER_MS = 1000;

interface Parts {
  session: Session;
  own: OwnWindowHost;
  windows: WritableSignal<SavedWindow[]>;
  failed: (e: unknown) => void;
}

/**
 * F-174-T03, F-174-T46: keeps where the Coding page's windows stand, for the set of screens the page is on. When the
 * page comes to another set, by a cable or by its browser window, the open windows take the places kept for that one.
 */
export class KeptLayout {
  private readonly parts: Parts;
  /** Whether the kept layout arrived: before, saving would replace it with less. */
  private known = false;
  /** The set that `windows` belong to. */
  private screens = screenSet();
  private saving: ReturnType<typeof setTimeout> | undefined;
  /** Own windows that changed what is stored of them, until it is read here. */
  private readonly taking = new Set<string>();

  constructor(parts: Parts) {
    this.parts = parts;
    const away = computed(() => new Set(parts.windows().flatMap((w) => (parts.own.isAway(w.id) ? w.id : []))));
    let was: ReadonlySet<string> = new Set();
    effect(() => {
      const now = away();
      untracked(() => {
        // Signing out closes the own windows; the next visit offers them again.
        if (!parts.session.token()) return;
        const windows = withOwn(parts.windows(), now, was);
        was = now;
        if (windows !== parts.windows()) this.change(windows);
      });
    });
    const follow = () => void this.follow();
    // Chrome tells a change of the screens on `screen`; elsewhere the browser window changes its size with them.
    const screen = globalThis.screen as Partial<EventTarget> | undefined;
    screen?.addEventListener?.('change', follow);
    window.addEventListener('resize', follow);
    inject(DestroyRef).onDestroy(() => {
      screen?.removeEventListener?.('change', follow);
      window.removeEventListener('resize', follow);
      this.flush();
    });
  }

  /** Reads the layout once; the windows opened meanwhile stay. */
  async load(): Promise<void> {
    if (this.known) return;
    this.screens = screenSet();
    const windows = await readLayout(this.parts.session, { screens: this.screens });
    if (!this.known) this.parts.windows.set(windows);
    this.known = true;
  }

  change(windows: SavedWindow[]): void {
    this.parts.windows.set(windows);
    clearTimeout(this.saving);
    this.saving = setTimeout(() => {
      this.saving = undefined;
      // On other screens by now, whose layout is still to be read: it is not replaced unseen.
      void (screenSet() === this.screens ? this.save() : this.follow());
    }, SAVE_AFTER_MS);
  }

  /** Saves at once what waits to be saved. */
  flush(): void {
    if (this.saving) void this.save();
  }

  /** The terminal of the window `from` is now `to`, in every set of screens. */
  became(from: string, to: string, conversation?: string): void {
    this.change(withId(this.parts.windows(), from, to, conversation));
    const as = this.parts.windows().find((w) => w.id === to);
    if (as) changeWindow(this.parts.session, from, as).catch(this.parts.failed);
  }

  /** Reads what an own window stored of itself. */
  async takes(id: string): Promise<void> {
    this.taking.add(id);
    try {
      const stored = await readLayout(this.parts.session, { screens: this.screens });
      this.parts.windows.update((mine) => withStored(mine, stored, [id]));
    } catch (e) {
      this.parts.failed(e);
    } finally {
      this.taking.delete(id);
    }
  }

  private async save(): Promise<void> {
    clearTimeout(this.saving);
    this.saving = undefined;
    // Each at its own place, trimmed: a layout kept from before F-174-T65 may end a hair outside the area.
    const mine = placed(this.parts.windows(), this.parts.windows());
    const theirs = mine.map((w) => w.id).filter((id) => this.parts.own.isAway(id) || this.taking.has(id));
    try {
      await saveCoding(this.parts.session, mine, theirs, this.screens);
    } catch (e) {
      this.parts.failed(e);
    }
  }

  private async follow(): Promise<void> {
    const now = screenSet();
    if (now === this.screens || !this.known) return;
    this.flush();
    try {
      const kept = await readLayout(this.parts.session, { screens: now, exact: true });
      if (screenSet() !== now) return;
      this.screens = now;
      // Without one for this set they stay as they stand: the last layout.
      this.change(atKeptPlaces(this.parts.windows(), kept));
    } catch (e) {
      this.parts.failed(e);
    }
  }
}
