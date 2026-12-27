import { Component, DestroyRef, ElementRef, Injector, afterNextRender, effect, inject } from '@angular/core';
import { codingScroll, CompareOpener } from './compare-opener.ts';
import { HeldKey } from './held-key.ts';
import { CompareView } from './compare-view.ts';

/**
 * F-174-T33: the compare window on the Coding page, below the jobs and the terminals and as wide as both: two texts
 * side by side need the width. Its button stands at the top of the page (compare-button.ts): opened, the window comes
 * into view with the focus on its title; closed, the page goes back to where it was and the focus to the button.
 */
@Component({
  selector: 'nerv-compare-panel',
  imports: [CompareView],
  template: `
    <div id="coding-compare" [hidden]="!opener.open()">
      @if (opener.open()) {
        <nerv-compare-view (closed)="close()" />
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    /* A screen high from the start, so its title reaches the top before the files are read. It is the last thing on the
       page: at its end the chat button (48px, 16px from the edge) stands below the last row. */
    #coding-compare:not([hidden]) {
      box-sizing: border-box;
      min-height: 100dvh;
      padding-bottom: 72px;
    }
  `,
})
export class ComparePanel {
  protected readonly opener = inject(CompareOpener);
  private readonly heldKey = inject(HeldKey);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    effect(() => {
      if (this.opener.open()) this.drawn(() => this.show());
    });
    inject(DestroyRef).onDestroy(() => this.opener.open.set(false));
  }

  private show(): void {
    this.host.scrollIntoView({ block: 'start' });
    this.host.querySelector<HTMLElement>('#vc-title')?.focus({ preventScroll: true });
  }

  protected close(): void {
    this.opener.open.set(false);
    this.drawn(() => {
      codingScroll().scrollTo(0, this.opener.from);
      this.heldKey.whenUp(() => {
        // Not when the owner opened it again or went on elsewhere meanwhile.
        if (!this.opener.open() && document.activeElement === document.body)
          this.opener.button?.focus({ preventScroll: true });
      });
    });
  }

  private drawn(then: () => void): void {
    afterNextRender(then, { injector: this.injector });
  }
}
