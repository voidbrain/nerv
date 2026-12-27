import { Component, computed, inject, input, output } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { Language } from './language.ts';

/** F-174-T73: what a terminal without the guard can reach, said before one opens. */
@Component({
  selector: 'nerv-terminal-unguard',
  imports: [BxButton],
  template: `
    <p role="status" data-testid="tm-unguard-why">{{ ask() }}</p>
    <div>
      <bx-button size="sm" data-testid="tm-unguard-open" [disabled]="shut()" (click)="opens.emit()">{{
        t().tmUnguardOpen
      }}</bx-button>
      <bx-button size="sm" variant="ghost" data-testid="tm-unguard-no" (click)="cancels.emit()">{{
        t().tmUnguardNo
      }}</bx-button>
    </div>
  `,
  styles: `
    p {
      margin: 0 0 8px;
      font-size: 12px;
      color: var(--warn);
    }
    div {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
  `,
})
export class TerminalUnguard {
  protected readonly t = inject(Language).t;
  /** The folder's name, as the page says it. */
  readonly folder = input.required<string>();
  readonly shut = input.required<boolean>();
  readonly opens = output<void>();
  readonly cancels = output<void>();
  protected readonly ask = computed(() => this.t().tmUnguardAsk.replace('{folder}', () => this.folder()));
}
