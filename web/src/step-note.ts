import { Component, inject, input, output } from '@angular/core';
import { BxButton, BxComposer } from '@voidbrain/bricks/components';
import { Language } from './language.ts';

/**
 * F-169-T02: the owner's note on a step, in the task panel: the note as saved, a field to write or replace it, and a
 * button to remove it. The Workshop saves it in NERV (`/api/live-index/notes`). F-169-T04: a button sends every note
 * into its step's record, one PR per repository behind the owner's card.
 */
@Component({
  selector: 'nerv-step-note',
  imports: [BxButton, BxComposer],
  template: `
    <section class="note" data-testid="wg-note" [attr.aria-label]="t().wgNote">
      <strong>{{ t().wgNote }}</strong>
      @if (note()) {
        <p class="text" data-testid="wg-note-text">{{ note() }}</p>
        <bx-button class="remove" size="sm" data-testid="wg-note-remove" (pressed)="remove.emit()">
          {{ t().wgNoteRemove }}
        </bx-button>
      }
      <bx-composer
        [label]="t().wgNote"
        [placeholder]="t().wgNoteHint"
        [sendLabel]="t().wgNoteSave"
        [maxLength]="2000"
        (send)="save.emit($event)"
      />
      @if (count()) {
        <bx-button class="remove" size="sm" data-testid="wg-notes-commit" [disabled]="!!waits()" (pressed)="commit.emit()">
          {{ t().wgNotesCommit.replace('{n}', '' + count()) }}
        </bx-button>
      }
      <p class="state" role="status" aria-live="polite" data-testid="wg-notes-state">{{ waits() || commitState() }}</p>
    </section>
  `,
  styles: `
    :host {
      display: block;
    }
    /* A phone or touch screen reads 16 px in every field, so iOS does not zoom in. */
    @media (max-width: 850px), (pointer: coarse) {
      :host {
        --bx-font-size-md: var(--control-font);
      }
    }
    .note {
      display: grid;
      gap: 6px;
      margin: 10px 0;
    }
    .text {
      margin: 0;
      color: var(--text);
      white-space: pre-wrap;
    }
    .state {
      margin: 0;
      font-size: 0.8rem;
      color: var(--muted);
    }
    .remove {
      justify-self: start;
      --bx-button-bg: transparent;
      --bx-control-border: var(--border);
      --bx-control-height-sm: 0;
      --bx-control-letter-spacing: normal;
      --bx-control-padding-sm: 4px 10px;
      --bx-control-radius: 5px;
      --bx-font-size-sm: var(--control-font);
      --bx-font-weight-medium: 600;
      --bx-line-height-tight: normal;
    }
  `,
})
export class StepNote {
  readonly note = input('');
  readonly save = output<string>();
  readonly remove = output<void>();
  /** F-169-T04: how many notes NERV holds, the sending's state in words, and the request to send them. */
  readonly count = input(0);
  readonly commitState = input('');
  /** F-196-T02: why the notes PR waits (the index shown is stale), else empty. */
  readonly waits = input('');
  readonly commit = output<void>();
  protected readonly t = inject(Language).t;
}
