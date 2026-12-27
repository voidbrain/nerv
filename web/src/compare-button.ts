import { Component, ElementRef, inject } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { codingScroll, CompareOpener } from './compare-opener.ts';
import { Language } from './language.ts';

/** F-174-T33: opens and closes the compare window (compare-panel.ts), which stands below the page's columns. */
@Component({
  selector: 'nerv-compare-button',
  imports: [BxButton],
  template: `
    <bx-button size="sm" variant="secondary" data-testid="vc-open" controls="coding-compare" [expanded]="opener.open()" (pressed)="press()">{{ t().vcOpen }}</bx-button>
  `,
})
export class CompareButton {
  protected readonly t = inject(Language).t;
  protected readonly opener = inject(CompareOpener);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected press(): void {
    this.opener.button = this.host.querySelector('button') ?? undefined;
    this.opener.from = codingScroll().scrollTop;
    this.opener.open.update((open) => !open);
  }
}
