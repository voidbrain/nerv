import { Component, effect, ElementRef, inject, input, output } from '@angular/core';

/**
 * F-205-T02: at the end of a list that draws a part of its rows: asks for more while the reader is less than about two
 * screens from its end. The list is its positioned parent. Nothing to see or to press.
 */
@Component({
  selector: 'nerv-more-rows',
  template: '',
  host: { 'aria-hidden': 'true' },
  styles: `
    :host {
      position: absolute;
      inset: auto 0 0;
      height: min(100%, 1600px);
      visibility: hidden;
      pointer-events: none;
    }
  `,
})
export class MoreRows {
  /** How many rows are drawn now: with each change it looks again. */
  readonly drawn = input.required<number>();
  readonly near = output();

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    effect((cleanup) => {
      this.drawn();
      if (typeof IntersectionObserver !== 'function') return;
      const watch = new IntersectionObserver((seen) => {
        if (seen.some((s) => s.isIntersecting)) this.near.emit();
      });
      watch.observe(host);
      cleanup(() => watch.disconnect());
    });
  }
}
