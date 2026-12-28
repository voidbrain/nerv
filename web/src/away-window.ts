import { Component, inject, output } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { Language } from './language.ts';

/** F-174-T45: placeholder left in a window's place on the Coding page while it is open in its own browser window. */
@Component({
  selector: 'nerv-away-window',
  imports: [BxButton],
  template: `
    <div class="away" data-testid="ow-away">
      <p>{{ t().owHere }}</p>
      <div class="actions">
        <bx-button size="sm" variant="primary" data-testid="ow-show" (pressed)="show.emit()">{{
          t().owShow
        }}</bx-button>
        <bx-button size="sm" variant="secondary" data-testid="ow-back" (pressed)="back.emit()">{{
          t().owBack
        }}</bx-button>
      </div>
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      height: 100%;
      min-height: 120px;
      padding: 16px;
      background: var(--panel);
      color: var(--text);
    }
    .away {
      display: grid;
      gap: 12px;
      justify-items: center;
      text-align: center;
      max-width: 28rem;
    }
    p {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 8px;
    }
  `,
})
export class AwayWindow {
  protected readonly t = inject(Language).t;
  readonly show = output<void>();
  readonly back = output<void>();
}
