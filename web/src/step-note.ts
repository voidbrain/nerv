import { Component, inject, input, output } from '@angular/core';
import { BxComposer } from '@voidbrain/bricks/components';
import { Language } from './language.ts';

/**
 * F-169-T02: the owner's note on a step, in the task panel: the note as saved, a field to write or replace it, and a
 * button to remove it. The Workshop saves it in NERV (`/api/live-index/notes`).
 */
@Component({
  selector: 'nerv-step-note',
  imports: [BxComposer],
  template: `
    <section class="note" data-testid="wg-note" [attr.aria-label]="t().wgNote">
      <strong>{{ t().wgNote }}</strong>
      @if (note()) {
        <p class="text" data-testid="wg-note-text">{{ note() }}</p>
        <button type="button" class="remove" data-testid="wg-note-remove" (click)="remove.emit()">
          {{ t().wgNoteRemove }}
        </button>
      }
      <bx-composer
        [label]="t().wgNote"
        [placeholder]="t().wgNoteHint"
        [sendLabel]="t().wgNoteSave"
        [maxLength]="2000"
        (send)="save.emit($event)"
      />
    </section>
  `,
  styles: `
    :host {
      display: block;
      --bx-control-border: var(--border);
      --bx-control-fg: var(--text);
      --bx-control-bg: var(--bg);
      --bx-text-muted: var(--muted);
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
    .remove {
      justify-self: start;
      padding: 4px 10px;
      border: 1px solid var(--border);
      background: transparent;
      color: var(--text);
      font-size: var(--control-font);
    }
  `,
})
export class StepNote {
  readonly note = input('');
  readonly save = output<string>();
  readonly remove = output<void>();
  protected readonly t = inject(Language).t;
}
