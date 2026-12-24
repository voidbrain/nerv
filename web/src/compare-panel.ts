import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { CompareView } from './compare-view.ts';
import { Language } from './language.ts';

/**
 * F-174-T33: Compare on the Coding page, below the jobs and the terminals and as wide as both: two texts side by side
 * need the width.
 */
@Component({
  selector: 'nerv-compare-panel',
  imports: [BxButton, CompareView],
  template: `
    <bx-button #opener size="sm" variant="secondary" data-testid="vc-open" controls="coding-compare" [expanded]="open()" (pressed)="open.set(!open())">{{ t().vcOpen }}</bx-button>
    <div id="coding-compare" [hidden]="!open()">
      @if (open()) {
        <nerv-compare-view (closed)="close()" />
      }
    </div>
  `,
  styles: `
    :host {
      --bx-text: var(--text);
      --bx-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-focus: var(--accent);
      display: block;
      min-width: 0;
      /* The last thing on the page: at its end the chat button (48px, 16px from the edge) stands below the last row. */
      margin-bottom: 72px;
    }
    nerv-compare-view {
      margin-top: 8px;
    }
  `,
})
export class ComparePanel {
  protected readonly t = inject(Language).t;
  protected readonly open = signal(false);
  private readonly opener = viewChild.required<string, ElementRef<HTMLElement>>('opener', { read: ElementRef });

  protected close(): void {
    this.open.set(false);
    this.opener().nativeElement.querySelector('button')?.focus();
  }
}
