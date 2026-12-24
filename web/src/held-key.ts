import { Service } from '@angular/core';

/**
 * B-607: a key held down is one press, on every page. The browser clicks a focused button again and again while Enter
 * is down, so the repeats do nothing on a button, on a heading that folds or in a one-line field; every other key, and
 * Enter in a text area, repeats as ever. The app's root starts it. F-130-T33: `whenUp` moves the focus to a button only
 * once Enter is up. Space clicks when it is let go.
 */
@Service()
export class HeldKey {
  private down = false;
  private waiting: (() => void) | null = null;
  private fresh = false;

  constructor() {
    // Before any part of the page hears the key.
    document.addEventListener('keydown', (e) => this.pressed(e), true);
    document.addEventListener('keyup', () => this.up(), true);
    window.addEventListener('blur', () => this.up());
    for (const type of ['click', 'keydown', 'change', 'submit', 'pointerup', 'drop'])
      document.addEventListener(type, () => this.press(), true);
  }

  /** B-607-T02: what runs now comes from a press, not from a timer or an answer. */
  pressing(): boolean {
    return this.fresh;
  }

  whenUp(then: () => void): void {
    if (this.down) this.waiting = then;
    else then();
  }

  private press(): void {
    this.fresh = true;
    setTimeout(() => (this.fresh = false));
  }

  private pressed(e: KeyboardEvent): void {
    if (e.key !== 'Enter') return;
    this.down = true;
    if (e.repeat && e.target instanceof Element && e.target.closest('button, input, summary')) e.preventDefault();
  }

  private up(): void {
    const then = this.waiting;
    this.down = false;
    this.waiting = null;
    then?.();
  }
}
