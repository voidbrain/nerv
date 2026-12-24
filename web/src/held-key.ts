import { Service } from '@angular/core';

/**
 * F-130-T33: a key held down is one press. The browser clicks a focused button again and again while Enter is down, so on
 * Home the repeats do nothing, and `whenUp` moves the focus to a button only once Enter is up. Space clicks when it is
 * let go. Home's page provides it and tells it the keys.
 */
@Service({ autoProvided: false })
export class HeldKey {
  private down = false;
  private waiting: (() => void) | null = null;

  pressed(e: KeyboardEvent): void {
    if (e.key !== 'Enter') return;
    this.down = true;
    if (e.repeat && (e.target as Element).closest('button, input')) e.preventDefault();
  }

  up(): void {
    const then = this.waiting;
    this.down = false;
    this.waiting = null;
    then?.();
  }

  whenUp(then: () => void): void {
    if (this.down) this.waiting = then;
    else then();
  }
}
