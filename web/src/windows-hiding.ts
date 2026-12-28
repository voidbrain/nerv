import { afterNextRender, computed, signal, type Injector } from '@angular/core';
import type { SavedWindow } from '../../src/terminal-view.ts';
import { isHideWindowsKey, isTypingTarget, readWindowsHidden, saveWindowsHidden } from './windows-hidden.ts';

/** The part of the Coding page that hides its windows. */
interface Page {
  readonly host: HTMLElement;
  readonly injector: Injector;
  /** Whether terminals can be opened here. */
  on(): boolean;
  narrow(): boolean;
  windows(): readonly SavedWindow[];
}

/** F-174-T76: hides the windows of the Coding page and shows them again, with the focus where it was. */
export class WindowsHiding {
  private readonly page: Page;
  private readonly hidden = signal(readWindowsHidden());
  /** The compare window is open: it stands in the page, where the windows would cover it. Not kept. */
  private readonly aside = signal(false);
  readonly frozenWidth = signal<number | null>(null);
  readonly windowsHidden = computed(
    () => (this.hidden() || this.aside()) && !this.page.narrow() && this.page.windows().length > 0,
  );
  /** The window that held focus before hiding, so showing again puts focus back there. */
  private returnFocus: { id: string; el: HTMLElement } | null = null;
  /** Focus inside the windows captured on pointerdown, before a click moves it to the hide button. */
  private pointerFocus: { id: string | null; el: HTMLElement } | null = null;

  constructor(page: Page) {
    this.page = page;
  }

  onKey(event: KeyboardEvent): void {
    if (!this.page.on() || !this.page.windows().length || this.page.narrow()) return;
    if (!isHideWindowsKey(event) || isTypingTarget(event.target)) return;
    event.preventDefault();
    this.toggle(false);
  }

  rememberPointerFocus(): void {
    if (this.windowsHidden()) return;
    this.pointerFocus = this.findWindowFocus();
    const clear = () => setTimeout(() => (this.pointerFocus = null));
    window.addEventListener('pointerup', clear, { once: true });
    window.addEventListener('pointercancel', clear, { once: true });
  }

  /** The compare window opened or closed. */
  standAside(open: boolean): void {
    if (open && !this.windowsHidden() && !this.page.narrow()) this.freezeWidth();
    if (!open && !this.hidden()) this.frozenWidth.set(null);
    this.aside.set(open);
  }

  toggle(fromClick: boolean): void {
    const fromPointer = fromClick ? this.pointerFocus : null;
    this.pointerFocus = null;
    if (!this.page.windows().length || this.page.narrow()) return;
    if (this.windowsHidden()) {
      this.show(true);
      return;
    }
    this.freezeWidth();
    const wasIn = this.findWindowFocus() ?? fromPointer;
    this.returnFocus = wasIn?.id ? { id: wasIn.id, el: wasIn.el } : null;
    if (wasIn) {
      const button = this.page.host.querySelector<HTMLButtonElement>('[data-testid="tm-hide"] button');
      button?.focus({ preventScroll: true });
    }
    this.hidden.set(true);
    saveWindowsHidden(true);
  }

  /** Shows all windows; `restoreFocus` puts focus back in the window that had it before hiding. */
  show(restoreFocus: boolean): void {
    const back = restoreFocus ? this.returnFocus : null;
    this.returnFocus = null;
    this.frozenWidth.set(null);
    this.aside.set(false);
    if (this.hidden()) {
      this.hidden.set(false);
      saveWindowsHidden(false);
    }
    if (!back) return;
    afterNextRender(
      () => {
        if (this.windowsHidden() || !this.page.windows().some((w) => w.id === back.id)) return;
        const selector = `.bx-wl-window[data-window-id="${CSS.escape(back.id)}"]`;
        const frame = this.page.host.querySelector<HTMLElement>(selector);
        if (!frame) return;
        const target = back.el.isConnected && frame.contains(back.el) ? back.el : frame;
        target.focus({ preventScroll: true });
        if (document.activeElement !== target) frame.focus({ preventScroll: true });
      },
      { injector: this.page.injector },
    );
  }

  private freezeWidth(): void {
    const width = this.page.host.querySelector<HTMLElement>('#tm-windows')?.offsetWidth ?? 0;
    if (width > 0) this.frozenWidth.set(width);
  }

  private findWindowFocus(): { id: string | null; el: HTMLElement } | null {
    const active = document.activeElement;
    const area = this.page.host.querySelector<HTMLElement>('#tm-windows');
    if (!(active instanceof HTMLElement) || !area?.contains(active)) return null;
    const id = active.closest<HTMLElement>('.bx-wl-window')?.getAttribute('data-window-id') ?? null;
    return { id, el: active };
  }
}
