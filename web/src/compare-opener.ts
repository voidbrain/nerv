import { DOCUMENT, Injectable, inject, signal } from '@angular/core';

/** F-174-T33: between the Compare button in the row of the launch buttons and its window below the page's columns. */
@Injectable({ providedIn: 'root' })
export class CompareOpener {
  readonly open = signal(false);
  /** The button, which gets the focus back when the window closes. */
  button: HTMLElement | undefined;
  /** How far down the page was when the button was pressed. */
  from = 0;
  private readonly page = inject(DOCUMENT);
  /** Enter is down. Held, it presses again and again whatever has the focus. */
  private held = false;

  constructor() {
    this.page.addEventListener('keydown', (e) => (this.held = e.key === 'Enter'), true);
    // A press of the pointer too: the key may have come up in another window.
    for (const up of ['keyup', 'pointerdown']) this.page.addEventListener(up, () => (this.held = false), true);
  }

  /** Runs once Enter is up, so that a held one does not press what gets the focus now. */
  released(then: () => void): void {
    if (this.held) this.page.addEventListener('keyup', then, { once: true });
    else then();
  }
}
