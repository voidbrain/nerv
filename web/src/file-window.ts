import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { BxBadge } from '@voidbrain/bricks/components';
import { BxCodeView } from '@voidbrain/bricks/code-view';
import type { FileRead } from '../../src/files-view.ts';
import { CODE_THEME } from './code-theme.ts';
import { filesProblem, hostOf } from './files-window.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** F-174-T13: one file of the Files window, read-only, in its own window. */
@Component({
  selector: 'nerv-file-window',
  imports: [BxBadge, BxCodeView],
  template: `
    <div class="bar">
      <bx-badge appearance="outline" tone="neutral">{{ t().tmReadOnly }}</bx-badge>
      <span class="path" data-testid="fv-path" [title]="path()">{{ path() }}</span>
    </div>
    @if (note()) {
      <p class="note" role="status" data-testid="fv-note">{{ note() }}</p>
    }
    @if (text(); as x) {
      <bx-code-view data-testid="fv-code" [label]="path()" [fileName]="x.name" [code]="x.text" />
    }
  `,
  styles: [
    CODE_THEME,
    `
      :host {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        background: var(--panel2);
      }
      .bar {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 8px;
        font-size: 12px;
        color: var(--muted);
        border-bottom: 1px solid var(--border);
      }
      .path {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .note {
        margin: 0;
        padding: 8px;
        font-size: 13px;
        color: var(--muted);
      }
      bx-code-view {
        flex: 1;
        min-height: 0;
        border: 0;
        border-radius: 0;
      }
    `,
  ],
})
export class FileWindow {
  private readonly session = inject(Session);
  protected readonly t = inject(Language).t;
  readonly place = input.required<string>();
  readonly path = input.required<string>();
  private readonly read = signal<FileRead | null>(null);
  private readonly problem = signal<unknown>(null);
  protected readonly text = computed(() => {
    const r = this.read();
    return r && 'text' in r ? r : null;
  });
  protected readonly note = computed(() => {
    const t = this.t();
    const r = this.read();
    if (this.problem()) return filesProblem(this.problem(), t, { place: this.place(), path: this.path() });
    if (!r) return t.jcReading;
    if ('text' in r) return r.hidden ? t.jcHiddenHere : '';
    if (r.missing === 'binary') return t.fwBinary;
    return hostOf(this.place()) ? t.fwLargeThere : t.fwLarge;
  });

  constructor() {
    effect((clean) => {
      const body = JSON.stringify({ place: this.place(), path: this.path() });
      let here = true;
      clean(() => (here = false));
      this.read.set(null);
      this.problem.set(null);
      this.session.request('files/read', { method: 'POST', body }).then(
        (r) => here && this.read.set(r as FileRead),
        (e: unknown) => here && this.problem.set(e),
      );
    });
  }
}
