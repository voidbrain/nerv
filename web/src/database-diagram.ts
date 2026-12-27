import { Component, ElementRef, computed, inject, input, output } from '@angular/core';
import { BxIconButton, BxSchemaDiagram, type SchemaDiagramLabels } from '@voidbrain/bricks/components';
import { schemaTables, type DatabaseTable } from '../../src/database-view.ts';
import { Language } from './language.ts';

/**
 * F-174-T19: the schema diagram inside the Database window. Renders only the tables already read by `/tables` through
 * Bricks' `bx-schema-diagram`, with a close button like the terminal windows and Escape support.
 */
@Component({
  selector: 'nerv-database-diagram',
  imports: [BxIconButton, BxSchemaDiagram],
  host: { '(document:keydown.escape)': 'onEscape($event)' },
  template: `
    <div class="head">
      <span class="title">{{ t().dbDiagram }}</span>
      <bx-icon-button
        icon="close"
        size="sm"
        data-testid="db-diagram-close"
        [label]="t().tmClose + ' · ' + t().dbDiagram"
        (pressed)="close()"
      />
    </div>
    <bx-schema-diagram
      data-testid="db-schema"
      [label]="t().dbDiagram"
      [tables]="drawn()"
      [labels]="labels()"
      (picked)="picked.emit($event)"
    />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 8px;
      gap: 8px;
    }
    .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .title {
      font-weight: 600;
      color: var(--text);
    }
    bx-schema-diagram {
      flex: 1;
      min-height: 0;
    }
  `,
})
export class DatabaseDiagram {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly t = inject(Language).t;
  readonly tables = input.required<readonly DatabaseTable[]>();
  readonly picked = output<string>();
  readonly closed = output();

  protected readonly drawn = computed(() => schemaTables(this.tables()));
  protected readonly labels = computed<SchemaDiagramLabels>(() => {
    const t = this.t();
    return {
      empty: t.dbDiagramEmpty,
      primaryKey: t.dbPrimaryKey,
      foreignKey: t.dbForeignKey,
      references: t.dbReferences,
    };
  });

  protected close(): void {
    const inside = this.host.contains(document.activeElement);
    const back = inside
      ? this.host.closest('nerv-database-window')?.querySelector<HTMLElement>('[data-testid="db-diagram"] button')
      : null;
    this.closed.emit();
    back?.focus();
  }

  /** Closes on Escape unless another control in the window (combobox, active FK, tooltip) used Escape first. */
  protected onEscape(event: Event): void {
    if (event.defaultPrevented) return;
    const win = this.host.closest('nerv-database-window');
    const target = event.target instanceof Element ? event.target : null;
    if (!win || !target || !win.contains(target)) return;
    if (target.closest('.bx-sd-col-active')) return;
    if (target.closest('bx-icon-button')?.querySelector('.bx-icon-button-tip:not([hidden])')) return;
    event.preventDefault();
    this.close();
  }
}
