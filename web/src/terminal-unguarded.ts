import { Component, DestroyRef, inject, input, output, signal } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { macQuestion } from './terminal-ticket.ts';

/** F-174-T73: what a window of a terminal without the guard says, and the question for the person at the Mac. */
@Component({
  selector: 'nerv-terminal-unguarded',
  imports: [BxButton],
  template: `
    <p data-testid="tm-unguarded-say">{{ t().tmUnguardedSay }}</p>
    @if (locked()) {
      <div class="bar" role="status" data-testid="tm-state">
        @if (code(); as c) {
          <span>{{ t().tmConfirmNow.replace('{code}', c) }}</span>
        } @else {
          <span>{{ refused() || t().tmConfirmFirst }}</span>
          <bx-button size="sm" data-testid="tm-confirm" (click)="confirm()">{{ t().tmConfirm }}</bx-button>
        }
      </div>
    }
  `,
  styles: `
    p {
      margin: 0;
      padding: 4px 8px;
      font-size: 12px;
      color: var(--warn);
      border-bottom: 1px solid var(--border);
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 8px;
      font-size: 12px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
  `,
})
export class TerminalUnguarded {
  private readonly session = inject(Session);
  protected readonly t = inject(Language).t;
  readonly terminal = input.required<string>();
  /** The base wants the owner's yes before it shows this terminal. */
  readonly locked = input.required<boolean>();
  /** The key that the yes gives, which only this page holds. */
  readonly confirmed = output<string>();
  /** The code while the Mac asks; why it was a no. */
  protected readonly code = signal('');
  protected readonly refused = signal('');
  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
  }

  protected async confirm(): Promise<void> {
    this.refused.set('');
    try {
      const { question, code } = await macQuestion(this.session, { terminal: this.terminal() });
      if (this.gone) return;
      this.code.set(code);
      const path = `terminals/${this.terminal()}/confirm`;
      const body = JSON.stringify({ question });
      const { key } = (await this.session.request(path, { method: 'POST', body }, true)) as { key: string };
      if (!this.gone) this.confirmed.emit(key);
    } catch (e) {
      this.refused.set(e instanceof RequestError && e.status ? e.message : this.t().tmOffline);
    } finally {
      this.code.set('');
    }
  }
}
