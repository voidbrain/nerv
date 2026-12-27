import { Component, computed, inject, input, output } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import type { TerminalList, TerminalView } from '../../src/terminal-view.ts';
import { Language } from './language.ts';

/**
 * F-174-T72: the terminals that go on but cannot be shown: those of a terminal host from before an update, those
 * without the guard when this page is not on their Mac (F-174-T73), and those that NERV did not open. Each is named, with Close only.
 */
@Component({
  selector: 'nerv-held-terminals',
  imports: [BxButton],
  template: `
    @for (g of groups(); track g.why) {
      <p class="why" [id]="'tm-held-' + g.id">{{ g.why }}</p>
      <ul [attr.aria-labelledby]="'tm-held-' + g.id" [attr.data-testid]="'tm-' + g.id">
        @for (x of g.terminals; track x.id) {
          <li>
            <span>{{ x.name }}</span>
            <bx-button
              size="sm"
              data-testid="tm-held-close"
              [ariaLabel]="t().tmClose + ' · ' + x.name"
              (click)="closed.emit(x.id)"
              >{{ t().tmClose }}</bx-button
            >
          </li>
        }
      </ul>
    }
  `,
  styles: `
    .why {
      margin: 0;
      font-size: 12px;
      color: var(--warn);
    }
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 4px 0;
      font-size: 12px;
      color: var(--text);
    }
    span {
      min-width: 0;
      overflow-wrap: anywhere;
    }
  `,
})
export class HeldTerminals {
  readonly list = input.required<TerminalList>();
  readonly closed = output<string>();
  protected readonly t = inject(Language).t;
  protected readonly groups = computed(() => {
    const { terminals } = this.list();
    // The database has the agent's name in the label.
    const name = (x: TerminalView) => x.label.replace(/~$/, () => this.t().tmHome);
    const unknown = terminals.filter((x) => x.unknown);
    const older = terminals.filter((x) => x.otherProtocol && !x.unknown);
    const elsewhere = terminals.filter((x) => x.elsewhere && !held({ ...x, elsewhere: undefined }));
    return [
      {
        id: 'elsewhere',
        why: this.t().tmElsewhere,
        terminals: elsewhere.map((x) => ({ id: x.id, name: name(x) })),
      },
      { id: 'older', why: this.t().tmOlder, terminals: older.map((x) => ({ id: x.id, name: name(x) })) },
      {
        id: 'unknown',
        why: this.t().tmUnknown,
        terminals: unknown.map((x, n) => ({ id: x.id, name: `${this.t().tmOne} ${n + 1}` })),
      },
    ].filter((g) => g.terminals.length);
  });
}

/** Whether a terminal goes on without a window. */
export const held = (x: TerminalView): boolean => Boolean(x.unknown || x.otherProtocol || x.elsewhere);
