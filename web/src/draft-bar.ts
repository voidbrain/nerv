import { Component, input, output } from '@angular/core';

export type DraftBarState = 'idle' | 'saving' | 'waiting' | 'done' | 'error';

/**
 * F-184-T07: one Commit, Drop, Re-apply (conflict) and PR-status bar component shared by every
 * owner draft surface (work graph toolbar, arrange positions panel, legacy solution order).
 */
@Component({
  selector: 'nerv-draft-bar',
  template: `
    @if (compact()) {
      @if (hasDraft() || state() !== 'idle') {
        <span class="draft-bar compact" [attr.data-testid]="barTestId()" role="status">
          @switch (state()) {
            @case ('saving') {
              <span>{{ savingText() }}</span>
            }
            @case ('waiting') {
              <span>{{ waitingText() }}</span>
            }
            @case ('done') {
              @for (url of prUrls(); track url) {
                <a [href]="url" target="_blank" rel="noopener">{{ prLabel() }}</a>
              }
            }
            @case ('error') {
              <span class="warn">{{ errorText() }}</span>
            }
          }
          @if (hasDraft() && !busy()) {
            @if (draftText()) {
              <span>{{ draftText() }}</span>
            }
            <button
              type="button"
              class="btn"
              [attr.data-testid]="commitTestId()"
              [disabled]="commitDisabled()"
              (click)="commit.emit()"
            >
              {{ commitLabel() }}
            </button>
            <button type="button" class="btn" [attr.data-testid]="dropTestId()" (click)="drop.emit()">
              {{ dropLabel() }}
            </button>
          }
        </span>
      }
    } @else {
      @if (hasDraft() && draftText() && !conflict()) {
        <p class="meta" [attr.data-testid]="draftTestId()">{{ draftText() }}</p>
      }
      @if (showActions()) {
        <div class="actions">
          @if (conflict()) {
            <button type="button" class="btn" [attr.data-testid]="reapplyTestId()" (click)="reapply.emit()">
              {{ reapplyLabel() }}
            </button>
          } @else {
            <button
              type="button"
              class="btn primary"
              [attr.data-testid]="commitTestId()"
              [disabled]="commitDisabled()"
              (click)="commit.emit()"
            >
              {{ commitLabel() }}
            </button>
          }
          @if (hasDraft()) {
            <button type="button" class="btn" [attr.data-testid]="dropTestId()" (click)="drop.emit()">
              {{ dropLabel() }}
            </button>
          }
        </div>
      }
      <div class="note" role="status" aria-live="polite" [attr.data-testid]="noteTestId()">
        @switch (state()) {
          @case ('saving') {
            <p class="meta">{{ savingText() }}</p>
          }
          @case ('waiting') {
            <p class="meta">{{ waitingText() }}</p>
          }
          @case ('done') {
            @for (url of prUrls(); track url) {
              <p>
                <a [attr.data-testid]="prTestId()" [href]="url" target="_blank" rel="noopener">{{ prLabel() }}</a>
              </p>
            }
          }
          @case ('error') {
            @if (errorAlert()) {
              <p class="warn" role="alert" [attr.data-testid]="errorTestId()">{{ errorText() }}</p>
            } @else {
              <p class="warn" [attr.data-testid]="errorTestId()">{{ errorText() }}</p>
            }
          }
          @case ('idle') {
            @if (idleNote() && !conflict()) {
              <p class="meta">{{ idleNote() }}</p>
            }
          }
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    .draft-bar.compact {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--bx-space-1, 4px);
      font-size: var(--bx-font-size-xs, 12px);
      color: var(--bx-text-muted);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-2, 8px);
      margin-top: var(--bx-space-2, 8px);
    }
    .btn {
      padding: var(--bx-space-1, 4px) var(--bx-space-2, 8px);
      border: 1px solid var(--bx-border);
      border-radius: var(--bx-radius-sm, 4px);
      background: var(--bx-surface-raised);
      color: var(--bx-text);
      font: inherit;
      font-size: var(--bx-font-size-xs, 12px);
      cursor: pointer;
    }
    .btn.primary {
      border-color: var(--bx-accent);
      color: var(--bx-accent);
    }
    .btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .meta {
      margin: var(--bx-space-1, 4px) 0 0;
      font-size: var(--bx-font-size-xs, 12px);
      color: var(--bx-text-muted);
    }
    .warn {
      margin: var(--bx-space-1, 4px) 0 0;
      font-size: var(--bx-font-size-xs, 12px);
      color: var(--bx-danger);
    }
    .note a,
    .draft-bar a {
      color: var(--bx-accent);
    }
  `,
})
export class DraftBar {
  readonly compact = input(false);
  readonly hasDraft = input(false);
  readonly showActions = input(true);
  readonly busy = input(false);
  readonly conflict = input(false);
  readonly commitDisabled = input(false);
  readonly state = input<DraftBarState>('idle');
  readonly draftText = input('');
  readonly commitLabel = input('Commit');
  readonly dropLabel = input('Drop draft');
  readonly reapplyLabel = input('Re-apply draft');
  readonly savingText = input('');
  readonly waitingText = input('');
  readonly prUrls = input<readonly string[]>([]);
  readonly prLabel = input('');
  readonly errorText = input('');
  readonly errorAlert = input(false);
  readonly idleNote = input('');
  readonly barTestId = input<string | null>(null);
  readonly draftTestId = input<string | null>(null);
  readonly commitTestId = input<string | null>(null);
  readonly dropTestId = input<string | null>(null);
  readonly reapplyTestId = input<string | null>(null);
  readonly noteTestId = input<string | null>(null);
  readonly prTestId = input<string | null>(null);
  readonly errorTestId = input<string | null>(null);

  readonly commit = output<void>();
  readonly drop = output<void>();
  readonly reapply = output<void>();
}
