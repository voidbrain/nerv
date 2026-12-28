import { Component, computed, inject, input, output } from '@angular/core';
import { BxButton, BxToggle } from '@voidbrain/bricks/components';
import type { CloudCategories } from '../../src/cloud-categories.ts';
import { cloudCodeRow } from '../../src/model-settings-view.ts';
import { Language } from './language.ts';
import { LOCAL_MEANS } from './local-means.ts';

/**
 * F-216-T18: cloud route on/off and the `code` cloud privacy switch (denied by default) for ModelsPanel; a switch
 * shows what is saved, so it moves only once the change is. Uses Bricks controls and bilingual copy from src/model-settings-view.ts.
 */
@Component({
  selector: 'nerv-cloud-route',
  imports: [BxButton, BxToggle],
  template: `
    <div class="cloud-row" data-setting="cloud">
      <p class="field-label">
        {{ t().mdlCloudRoute }}: {{ enabled() ? t().mdlOn : t().mdlOff }} ·
        {{ hasKey() ? t().mdlKeySaved : t().mdlKeyMissing }}
      </p>
      <bx-button
        size="sm"
        variant="secondary"
        [ariaLabel]="(enabled() ? t().mdlTurnOff : t().mdlTurnOn) + ': ' + t().mdlCloudRoute"
        [disabled]="disabled()"
        (pressed)="toggleEnabled.emit(!enabled())"
        >{{ enabled() ? t().mdlTurnOff : t().mdlTurnOn }}</bx-button
      >
      @if (!hasKey()) {
        <p class="meta">{{ t().mdlKeyHow }} <code>nerv models key</code></p>
      }
    </div>
    <div class="categories" data-setting="cloud-categories">
      <div class="cat-row" [attr.data-cloud-category]="codeRow().id">
        <bx-toggle
          #kind
          [checked]="codeRow().allowed"
          [disabled]="disabled()"
          (checkedChange)="changeCode(kind, $event)"
          >{{ codeRow().label }}</bx-toggle
        >
        <p class="meta">{{ codeRow().description }}</p>
      </div>
      <p class="meta" data-testid="local-means">{{ localMeans() }}</p>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
      min-width: 0;
    }
    .cloud-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .categories {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
      min-width: 0;
      padding-top: 8px;
      border-top: 1px solid var(--border);
    }
    .cat-row {
      min-width: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 2px;
    }
    .field-label {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .meta {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
  `,
})
export class CloudRouteSection {
  readonly enabled = input.required<boolean>();
  readonly hasKey = input.required<boolean>();
  readonly categories = input<CloudCategories | undefined>(undefined);
  readonly disabled = input(false);

  readonly toggleEnabled = output<boolean>();
  readonly toggleCode = output<boolean>();

  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly codeRow = computed(() => cloudCodeRow(this.categories(), this.language.lang()));

  protected readonly localMeans = computed(() => LOCAL_MEANS[this.language.lang()]);

  /** Asks for the change once and shows what is saved until it is; putting the switch back tells of a change too. */
  protected changeCode(kind: BxToggle, allow: boolean): void {
    const { allowed } = this.codeRow();
    if (allow === allowed) return;
    kind.checked.set(allowed);
    this.toggleCode.emit(allow);
  }
}
