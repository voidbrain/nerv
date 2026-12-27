import { Component, computed, inject, input, output } from '@angular/core';
import { BxApprovalCard } from '@voidbrain/bricks/patterns';
import type { WriteCard } from '../../src/database-view.ts';
import { Language } from './language.ts';

/**
 * F-174-T82: what a statement that writes would do, before it does it. The base made the card and runs only its statement
 * (src/database-write.ts); this draws it and tells which button was pressed.
 */
@Component({
  selector: 'nerv-database-write-card',
  imports: [BxApprovalCard],
  template: `
    <bx-approval-card
      data-testid="db-card"
      [heading]="t().dbCard"
      [headingLevel]="3"
      [effect]="effect()"
      [approveLabel]="t().dbCardRun"
      [rejectLabel]="t().dbCardNo"
      (approved)="run.emit()"
      (rejected)="leave.emit()"
    >
      <p data-testid="db-card-where">{{ card().database }}</p>
      <pre data-testid="db-card-sql" tabindex="0" role="region" [attr.aria-label]="t().dbCardSql">{{ card().sql }}</pre>
      @if (card().heavy) {
        <p class="heavy" data-testid="db-card-heavy">{{ t().dbCardHeavy }}</p>
      }
      @if (card().replaces) {
        <p class="heavy" data-testid="db-card-replaces">{{ t().dbCardReplaces }}</p>
      }
    </bx-approval-card>
  `,
  styles: `
    :host {
      display: block;
      padding: 0 8px 8px;
    }
    p {
      margin: 0 0 8px;
      overflow-wrap: anywhere;
    }
    pre {
      max-height: 160px;
      margin: 0 0 8px;
      padding: 8px;
      overflow: auto;
      border: 1px solid var(--border);
      background: var(--panel2);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .heavy {
      color: var(--danger);
      font-weight: 600;
    }
  `,
})
export class DatabaseWriteCard {
  readonly card = input.required<WriteCard>();
  readonly run = output();
  readonly leave = output();
  protected readonly t = inject(Language).t;
  /** What it does and to how many rows, for example "DELETE part, DELETE photo. 12 rows would change." */
  protected readonly effect = computed(() => {
    const t = this.t();
    const { acts, moreActs, rows } = this.card();
    const does = [
      ...acts.map((a) => `${a.act} ${a.on}`),
      ...(moreActs ? [t.dbCardMore.replace('{n}', String(moreActs))] : []),
    ].join(', ');
    const many =
      rows === undefined ? t.dbCardUnknown : rows === 1 ? t.dbCardOne : t.dbCardRows.replace('{n}', String(rows));
    return does ? `${does}. ${many}` : many;
  });
}
