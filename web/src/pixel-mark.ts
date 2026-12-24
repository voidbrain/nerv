import { Component, computed, input, signal } from '@angular/core';
import { pixelMark, type MarkKey } from '../../src/pixel-mark.ts';

/**
 * A crew member's or EVA unit's picture under Eva: the owner's file where there is one, else the old page's drawn mark
 * (src/pixel-mark.ts), in its colour with a border of the same colour. Decorative: the name stands beside it. Where it
 * is used gives it its width and height.
 */
@Component({
  selector: 'nerv-pixel-mark',
  host: { 'aria-hidden': 'true', '[style.color]': 'mark().colour' },
  template: `
    <svg [attr.viewBox]="'0 0 ' + mark().width + ' ' + mark().height" shape-rendering="crispEdges">
      <path class="pattern" [attr.d]="mark().pattern" />
      <path [attr.d]="mark().glyph" />
    </svg>
    <img alt="" [src]="mark().picture" [class.there]="there() === key()" (load)="there.set(key())" />
  `,
  styles: `
    :host {
      display: inline-block;
      position: relative;
      flex: none;
      box-sizing: border-box;
      width: 20px;
      height: 20px;
      border: 1px solid currentColor;
      background: var(--bg);
    }
    svg,
    img {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      fill: currentColor;
      image-rendering: pixelated;
    }
    .pattern {
      opacity: 0.28;
    }
    img:not(.there) {
      visibility: hidden;
    }
  `,
})
export class PixelMark {
  readonly key = input.required<MarkKey>();
  protected readonly mark = computed(() => pixelMark(this.key()));
  /** The key whose picture loaded: the build has none. */
  protected readonly there = signal('');
}
