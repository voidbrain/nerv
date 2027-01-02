import { afterRenderEffect, DestroyRef, ElementRef, inject } from '@angular/core';
import type { NeedCard } from '../../src/needs-view.ts';

/** How long cards that have just changed take no press, counted from the moment they were drawn or free again. */
const SETTLE_MS = 700;
/** How often the places of the cards are looked at: what stands above them moves them with no new list. */
const LOOK_MS = 200;

/**
 * B-599: which press may decide a card. When a card goes, another stands under the pointer, so a second press meant for
 * the first would decide it. A press counts when it began on the card it decides, and that card has stood there,
 * unchanged, for a moment: since a card last came, went or changed (also where no card stood), since a decision's answer
 * freed the buttons, and since it last changed its place. Each press that does not count starts the moment again.
 */
export class SteadyCards {
  /** What the list last showed; `null` until its first card, which follows no other. */
  private seen: string | null = null;
  private movedAt = -Infinity;
  private resting = false;
  private press: { card: string | undefined; at: number } | null = null;
  private readonly places = new Map<string, { y: number; at: number }>();

  /** Made in a component's constructor or fields: it follows what that component draws, and `busy`, its decision. */
  constructor(cards: () => readonly NeedCard[], busy: () => boolean) {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    afterRenderEffect(() => {
      const now = cards().length ? JSON.stringify(cards()) : '';
      const resting = busy();
      if ((this.seen !== null && now !== this.seen) || (this.resting && !resting)) this.movedAt = performance.now();
      if (now || this.seen !== null) this.seen = now;
      this.resting = resting;
    });
    const look = setInterval(
      () => host.querySelectorAll<HTMLElement>('[data-card]').forEach((c) => this.placed(c)),
      LOOK_MS,
    );
    inject(DestroyRef).onDestroy(() => clearInterval(look));
  }

  /** A pointer went down: on which card, and when. A click with no pointer (Enter, a screen reader) begins as it comes. */
  began(e: PointerEvent): void {
    const card = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-card]');
    if (card) this.placed(card);
    this.press = { card: card?.dataset['card'], at: e.timeStamp };
  }

  /** Whether the press that has just ended may decide this card. */
  takes(card: string | undefined): boolean {
    const press = this.press ?? { card, at: performance.now() };
    this.press = null;
    const there = press.at - (this.places.get(card ?? '')?.at ?? -Infinity) >= SETTLE_MS;
    return press.card === card && there && this.settled(press.at);
  }

  /** Whether the list stood still when a press began. */
  settled(at: number): boolean {
    if (at - this.movedAt >= SETTLE_MS) return true;
    this.movedAt = Math.max(this.movedAt, at);
    return false;
  }

  /** Where this card stands in the page, however far it is scrolled, and since when. */
  private placed(card: HTMLElement): void {
    let y = 0;
    for (let e: HTMLElement | null = card; e; e = e.offsetParent as HTMLElement | null) y += e.offsetTop;
    const id = card.dataset['card'] ?? '';
    const was = this.places.get(id);
    if (was?.y !== y) this.places.set(id, { y, at: was ? performance.now() : -Infinity });
  }
}
