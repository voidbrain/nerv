import { afterRenderEffect } from '@angular/core';
import { cardOrder, type NeedCard } from '../../src/needs-view.ts';

/** How long cards that have just moved take no press, counted from the moment they were drawn. */
const SETTLE_MS = 700;

/**
 * B-599: which press may decide a card. When a card goes, the next one moves under the pointer, so a second press meant
 * for the first would decide it. A press counts when it began on the card it decides, and that card has stood in its
 * place for a moment since the list was drawn; each press that does not count starts the moment again.
 */
export class SteadyCards {
  private order: readonly string[] = [];
  private movedAt = -Infinity;
  private press: { card: string | undefined; at: number } | null = null;

  /** Made in a component's constructor or fields: it follows what that component draws. */
  constructor(cards: () => readonly NeedCard[]) {
    afterRenderEffect(() => {
      const order = cardOrder(cards());
      if (this.order.some((id, i) => order[i] !== id)) this.movedAt = performance.now();
      this.order = order;
    });
  }

  /** A pointer went down: on which card, and when. A click with no pointer (Enter, a screen reader) begins as it comes. */
  began(e: PointerEvent): void {
    const card = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-card]')?.dataset['card'];
    this.press = { card, at: e.timeStamp };
  }

  /** Whether the press that has just ended may decide this card. */
  takes(card: string | undefined): boolean {
    const press = this.press ?? { card, at: performance.now() };
    this.press = null;
    return press.card === card && this.settled(press.at);
  }

  /** Whether the cards stood still when a press began. */
  settled(at: number): boolean {
    if (at - this.movedAt >= SETTLE_MS) return true;
    this.movedAt = Math.max(this.movedAt, at);
    return false;
  }
}
