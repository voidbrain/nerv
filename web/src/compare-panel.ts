import { Component, DestroyRef, ElementRef, Injector, afterNextRender, effect, inject, signal } from '@angular/core';
import { BxIconButton } from '@voidbrain/bricks/components';
import { AwayWindow } from './away-window.ts';
import { codingScroll, CompareOpener } from './compare-opener.ts';
import { HeldKey } from './held-key.ts';
import { CompareView } from './compare-view.ts';
import { Language } from './language.ts';
import { COMPARE_WINDOW_ID } from './own-window.ts';
import { OwnWindowHost } from './own-window-host.ts';

/**
 * F-174-T33: the compare window on the Coding page, below the jobs and the terminals and as wide as both: two texts
 * side by side need the width. Its button stands at the top of the page (compare-button.ts): opened, the window comes
 * into view with the focus on its title; closed, the page goes back to where it was and the focus to the button.
 */
@Component({
  selector: 'nerv-compare-panel',
  imports: [AwayWindow, BxIconButton, CompareView],
  template: `
    <div id="coding-compare" [hidden]="!opener.open()">
      @if (opener.open()) {
        @if (own.isAway(compareId)) {
          <section class="away-box" aria-labelledby="vc-title">
            <header>
              <h2 id="vc-title" tabindex="-1">{{ t().vcTitle }}</h2>
              <bx-icon-button icon="close" size="sm" data-testid="vc-close" [label]="t().vcClose" (pressed)="close()" />
            </header>
            <nerv-away-window
              [name]="t().vcTitle"
              (show)="own.showIt(compareId)"
              (back)="own.bringBack(compareId)"
            />
          </section>
        } @else {
          @if (ownNote()) {
            <p class="own-note" role="status" data-testid="vc-own-note">{{ ownNote() }}</p>
          }
          <nerv-compare-view (closed)="close()" (poppedOut)="popOut()" />
        }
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
    .away-box {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      color: var(--text);
    }
    .away-box header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--border);
    }
    .away-box h2 {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      letter-spacing: normal;
      color: var(--text);
    }
    .own-note {
      margin: 0 0 8px;
      font-size: 12px;
      color: var(--muted);
    }
  `,
})
export class ComparePanel {
  protected readonly opener = inject(CompareOpener);
  protected readonly own = inject(OwnWindowHost);
  protected readonly t = inject(Language).t;
  protected readonly compareId = COMPARE_WINDOW_ID;
  protected readonly ownNote = signal('');
  private readonly heldKey = inject(HeldKey);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    this.own.announcePage();
    effect(() => {
      if (this.opener.open()) this.drawn(() => this.show());
    });
    inject(DestroyRef).onDestroy(() => this.opener.open.set(false));
  }

  protected popOut(): void {
    if (!this.own.popOut(COMPARE_WINDOW_ID, false)) this.ownNote.set(this.t().owPopupBlocked);
    else this.ownNote.set('');
  }

  private show(): void {
    this.host.scrollIntoView({ block: 'start' });
    this.host.querySelector<HTMLElement>('#vc-title')?.focus({ preventScroll: true });
  }

  protected close(): void {
    void this.own.closeAway(COMPARE_WINDOW_ID);
    this.ownNote.set('');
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
