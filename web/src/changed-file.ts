import { Component, computed, inject, input, output } from '@angular/core';
import { BxIcon } from '@voidbrain/bricks/components';
import { commitWords, plainName, sizeWords } from '../../src/job-changes.ts';
import type { ChangedFile } from '../../src/file-texts.ts';
import type { ComparedFile } from '../../src/version-compare.ts';
import { Language } from './language.ts';

/**
 * F-216-T04, F-174-T33: a changed file in a row of its list, of a coding job or of two versions: its path, what became
 * of it or why its text is not shown, and its lines. Pressing it opens the file.
 */
@Component({
  selector: 'nerv-changed-file',
  imports: [BxIcon],
  template: `
    <button type="button" class="file" [class.on]="open()" [attr.aria-expanded]="folds() ? open() : null" [attr.aria-current]="!folds() && open() ? 'true' : null" (click)="pressed.emit()">
      @if (folds()) {
        <bx-icon [name]="open() ? 'chevron-down' : 'chevron-right'" />
      }
      <span class="what">
        <span class="path">{{ plainName(file().path) }}</span>
        @if (word()) {
          <span class="word">{{ word() }}</span>
        }
      </span>
      @if (file().added !== undefined) {
        <span class="counts"><span class="plus">+{{ number(file().added) }}</span><span class="minus">−{{ number(file().removed) }}</span></span>
      }
    </button>
  `,
  styles: `
    :host {
      display: block;
    }
    .file {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      min-height: 32px;
      padding: 4px 8px;
      border: 0;
      background: none;
      color: var(--text);
      font: inherit;
      font-size: 13px;
      text-align: start;
    }
    .file.on {
      background: var(--panel2);
    }
    .file:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: -3px;
    }
    .file[aria-current] {
      box-shadow: inset 3px 0 0 var(--accent);
    }
    /* A long word goes below the path rather than breaking its name. */
    .what {
      display: flex;
      flex: 1 1 auto;
      flex-wrap: wrap;
      align-items: center;
      column-gap: 8px;
      min-width: 0;
    }
    .path {
      flex: 1 1 auto;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .word {
      color: var(--muted);
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    /* F-216-T19: on a phone the name has a line of its own, breaking at a slash first; its note and lines stand below. */
    @media (max-width: 600px) {
      .file {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 2px 0;
        align-items: start;
      }
      .file bx-icon {
        grid-column: 1;
        grid-row: 1;
        margin-inline-end: 8px;
      }
      .what {
        display: contents;
      }
      .path,
      .word,
      .counts {
        grid-column: 2;
      }
      .file:not(:has(bx-icon)) .path,
      .file:not(:has(bx-icon)) .word,
      .file:not(:has(bx-icon)) .counts {
        grid-column: 1 / -1;
      }
      .path {
        overflow-wrap: break-word;
      }
    }
    .plus,
    .minus {
      font-variant-numeric: tabular-nums;
    }
    .counts {
      display: inline-flex;
      gap: 8px;
    }
    .plus {
      color: var(--ok);
    }
    .minus {
      color: var(--danger);
    }
  `,
})
export class ChangedFileLine {
  readonly file = input.required<ChangedFile | ComparedFile>();
  readonly open = input(false);
  /** The file opens under its row; else it is shown beside the list. */
  readonly folds = input(true);
  readonly pressed = output<void>();
  protected readonly plainName = plainName;
  private readonly language = inject(Language);

  protected number(n = 0): string {
    return new Intl.NumberFormat(this.language.lang()).format(n);
  }

  protected readonly word = computed(() => {
    const t = this.language.t();
    const f = this.file();
    const compared: ComparedFile = f;
    const state = {
      added: compared.untracked ? t.vcUntracked : t.jcNew,
      deleted: t.jcDeleted,
      renamed: `${t.jcFrom} ${plainName(f.from ?? '')}`,
      modified: '',
    }[f.state];
    const turned = f.turned && { program: t.jcProgram, plain: t.jcPlain, link: t.jcLink, file: t.jcNoLink }[f.turned];
    const why =
      f.missing &&
      {
        binary: t.jcBinary,
        large: t.jcLarge,
        name: t.jcName,
        submodule: t.jcSubmodule,
        link: t.vcLink,
        filter: t.vcFilter,
        unread: t.vcUnread,
        assumed: t.vcAssumed,
        repository: t.vcRepository,
        unreadable: t.vcUnreadable,
        keys: t.vcKeys,
      }[f.missing];
    const size = f.missing && sizeWords(f, this.language.lang());
    const commits = commitWords(f.commits);
    const endings = compared.lineEndings && t.vcEndings;
    const hides =
      'hides' in f && (f.hides === 1 ? t.jcHides : f.hides && t.jcHidesMany.replace('{n}', String(f.hides)));
    return [state, turned, why, size, commits, endings, hides].filter(Boolean).join(' · ');
  });
}
