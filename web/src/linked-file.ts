import { Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { BxFloatingPanel, BxIconButton } from '@voidbrain/bricks/components';
import { shownName } from '../../src/files-view.ts';
import { FileWindow } from './file-window.ts';
import { FilesWindow, type FileAt } from './files-window.ts';
import { Language } from './language.ts';
import { TerminalOpener } from './terminal-opener.ts';

/**
 * B-647-T06: what a link in a terminal leads to, over that terminal, where it stands alone in a browser window of its
 * own. On the Coding page the file has a window beside it instead (terminals-panel.ts).
 */
@Component({
  selector: 'nerv-linked-file',
  imports: [BxFloatingPanel, BxIconButton, FileWindow, FilesWindow],
  template: `
    @if (at(); as a) {
      <bx-floating-panel data-testid="lf-panel" [heading]="name()" [x]="8" [y]="8" [width]="width" [height]="height" resizable>
        <bx-icon-button bx-floating-panel-actions icon="close" size="sm" data-testid="lf-close" [label]="t().fpClose" (pressed)="close()" />
        @if (a.folder) {
          <nerv-files-window [folder]="a" [shut]="true" (open)="show($event)" />
        } @else {
          <nerv-file-window [place]="a.place" [path]="a.path" [line]="a.line" (open)="show($event, $event.line)" />
        }
      </bx-floating-panel>
    }
  `,
  styles: `
    :host {
      position: fixed;
      inset: 40px 0 0;
      z-index: 5;
      pointer-events: none;
    }
    bx-floating-panel {
      pointer-events: auto;
    }
  `,
})
export class LinkedFile {
  protected readonly t = inject(Language).t;
  private readonly opener = inject(TerminalOpener);
  private readonly editor = viewChild(FileWindow);
  protected readonly at = signal<(FileAt & { line: number | null; folder?: true }) | null>(null);
  protected readonly name = computed(() => shownName(this.at()?.path.split('/').at(-1) || this.at()?.place || ''));
  protected readonly width = Math.min(900, innerWidth - 16);
  protected readonly height = Math.max(240, innerHeight - 80);

  constructor() {
    effect(() => {
      const asked = this.opener.file();
      if (!asked) return;
      this.opener.file.set(null);
      untracked(() => this.after(() => this.at.set(asked)));
    });
  }

  protected show({ place, path }: FileAt, line: number | null = null): void {
    this.after(() => this.at.set({ place, path, line }));
  }
  protected close(): void {
    this.after(() => this.at.set(null));
  }
  /** Text that is not saved is asked about first. */
  private after(then: () => void): void {
    const editor = this.editor();
    if (editor) editor.leave(then);
    else then();
  }
}
