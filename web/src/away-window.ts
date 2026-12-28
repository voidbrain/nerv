import { Component, computed, inject, input, output } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { Language } from './language.ts';

/** F-174-T45: what stands in a window's place on the Coding page while it is open in its own browser window. */
@Component({
  selector: 'nerv-away-window',
  imports: [BxButton],
  template: `
    <div class="away" data-testid="ow-away">
      <p class="here">{{ here() }}</p>
      <p>{{ t().owGoesOn }}</p>
      <div class="actions">
        <bx-button size="sm" variant="primary" data-testid="ow-back" (pressed)="back.emit()">{{
          t().owBack
        }}</bx-button>
        <bx-button size="sm" variant="secondary" data-testid="ow-show" (pressed)="show.emit()">{{
          t().owShow
        }}</bx-button>
      </div>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      box-sizing: border-box;
      height: 100%;
      min-height: 120px;
      padding: 16px;
      background: var(--panel);
      color: var(--text);
    }
    .away {
      display: grid;
      gap: 12px;
      place-content: center;
      justify-items: center;
      padding: 12px;
      border: 1px dashed var(--border);
      border-radius: 8px;
      text-align: center;
    }
    p {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .here {
      font-size: 14px;
      font-weight: 600;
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
  /** The window's title; what stands before the place it is in names it. */
  readonly name = input.required<string>();
  protected readonly here = computed(() => this.t().owHere.replace('{name}', () => this.name().split(' · ')[0]!));
  readonly show = output<void>();
  readonly back = output<void>();
}
