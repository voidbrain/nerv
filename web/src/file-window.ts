import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { BxBadge, BxButton } from '@voidbrain/bricks/components';
import { BxCodeView } from '@voidbrain/bricks/code-view';
import type { FilePlace, FileRead } from '../../src/files-view.ts';
import { CODE_THEME } from './code-theme.ts';
import { filesProblem, hostOf } from './files-window.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/**
 * F-174-T13: one file of the Files window in its own window, read-only. F-174-T15: in a repository's worktree it is edited
 * and saved; a primary checkout, a file with secrets hidden and a place outside the projects stay read-only.
 */
@Component({
  selector: 'nerv-file-window',
  imports: [BxBadge, BxButton, BxCodeView],
  template: `
    <div class="bar">
      @if (!editing()) {
        <bx-badge appearance="outline" tone="neutral">{{ t().tmReadOnly }}</bx-badge>
      }
      <span class="path" data-testid="fv-path" [title]="path()">{{ path() }}</span>
      @if (editing()) {
        <bx-button size="sm" variant="primary" data-testid="fv-save" [disabled]="saving() || draft() === start()" (pressed)="save(false)">{{ t().feSave }}</bx-button>
        <bx-button size="sm" variant="secondary" data-testid="fv-cancel" [disabled]="saving()" (pressed)="stop()">{{ t().feCancel }}</bx-button>
      } @else if (canEdit()) {
        <bx-button size="sm" variant="secondary" data-testid="fv-edit" (pressed)="edit()">{{ t().feEdit }}</bx-button>
      }
    </div>
    @if (note()) {
      <p class="note" role="status" data-testid="fv-note">{{ note() }}</p>
    }
    @if (asking()) {
      <p class="note" role="alert" data-testid="fv-job">{{ t().feJob }}</p>
      <div class="bar">
        <bx-button size="sm" variant="primary" data-testid="fv-job-yes" (pressed)="begin()">{{ t().feJobYes }}</bx-button>
        <bx-button size="sm" variant="secondary" (pressed)="asking.set(false)">{{ t().feCancel }}</bx-button>
      </div>
    }
    @if (conflict()) {
      <p class="note" role="alert" data-testid="fv-changed">{{ t().feChanged }}</p>
      <div class="bar">
        <bx-button size="sm" variant="primary" data-testid="fv-overwrite" (pressed)="save(true)">{{ t().feOverwrite }}</bx-button>
        <bx-button size="sm" variant="secondary" data-testid="fv-reload" (pressed)="reload()">{{ t().feReload }}</bx-button>
      </div>
    }
    @if (text(); as x) {
      @if (editing()) {
        <bx-code-view data-testid="fv-editor" [label]="t().feCode + ': ' + path()" [fileName]="x.name" [code]="start()" [editable]="true" (codeChange)="draft.set($event)" />
      } @else {
        <bx-code-view data-testid="fv-code" [label]="path()" [fileName]="x.name" [code]="x.text" />
      }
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
        flex: 1;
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
  private readonly places = signal<FilePlace[]>([]);
  protected readonly editing = signal(false);
  protected readonly asking = signal(false);
  protected readonly conflict = signal(false);
  protected readonly saving = signal(false);
  /** The text when the editor opened, which the editor starts from and the base compares against. */
  protected readonly start = signal('');
  protected readonly draft = signal('');
  private readonly saved = signal(false);
  private readonly where = computed(() => this.places().find((p) => p.id === this.place()));
  protected readonly text = computed(() => {
    const r = this.read();
    return r && 'text' in r ? r : null;
  });
  protected readonly canEdit = computed(() => {
    const x = this.text();
    return !!x && !x.hidden && !!this.where() && !this.where()!.readOnly;
  });
  protected readonly note = computed(() => {
    const t = this.t();
    const r = this.read();
    if (this.problem()) return filesProblem(this.problem(), t, { place: this.place(), path: this.path() });
    if (!r) return t.jcReading;
    if ('text' in r) {
      if (r.hidden) return t.jcHiddenHere;
      if (this.saved()) return t.feSaved;
      return this.where()?.readOnly ? t.feReadOnly : '';
    }
    if (r.missing === 'binary') return t.fwBinary;
    return hostOf(this.place()) ? t.fwLargeThere : t.fwLarge;
  });

  constructor() {
    effect((clean) => {
      this.place();
      this.path();
      let here = true;
      clean(() => (here = false));
      this.editing.set(false);
      this.asking.set(false);
      this.conflict.set(false);
      this.saved.set(false);
      this.read.set(null);
      this.problem.set(null);
      this.load(() => here);
    });
    this.session.request('files').then(
      (r) => this.places.set((r as { places: FilePlace[] }).places),
      () => undefined,
    );
  }

  private load(live: () => boolean): void {
    const body = JSON.stringify({ place: this.place(), path: this.path() });
    this.session.request('files/read', { method: 'POST', body }).then(
      (r) => live() && this.read.set(r as FileRead),
      (e: unknown) => live() && this.problem.set(e),
    );
  }

  protected edit(): void {
    if (this.where()?.job) this.asking.set(true);
    else this.begin();
  }

  protected begin(): void {
    const x = this.text();
    if (!x) return;
    this.asking.set(false);
    this.saved.set(false);
    this.start.set(x.text);
    this.draft.set(x.text);
    this.editing.set(true);
  }

  protected stop(): void {
    this.editing.set(false);
    this.conflict.set(false);
  }

  /** Reads the file again, and leaves the editor: what is on disk now is what is shown. */
  protected reload(): void {
    this.stop();
    this.read.set(null);
    this.load(() => true);
  }

  /** `over`: the file changed on disk and the owner chose to write over it, so what is there now is what it is saved over. */
  protected async save(over: boolean): Promise<void> {
    this.saving.set(true);
    this.problem.set(null);
    try {
      let before = this.start();
      if (over) {
        const body = JSON.stringify({ place: this.place(), path: this.path() });
        const now = (await this.session.request('files/read', { method: 'POST', body })) as FileRead;
        if (!('text' in now) || now.hidden) throw new RequestError(403, '');
        before = now.text;
      }
      const body = JSON.stringify({ place: this.place(), path: this.path(), text: this.draft(), before });
      await this.session.request('files/write', { method: 'POST', body });
      this.read.set({ name: this.text()!.name, text: this.draft(), hidden: false });
      this.conflict.set(false);
      this.editing.set(false);
      this.saved.set(true);
    } catch (e) {
      if (e instanceof RequestError && e.status === 409) this.conflict.set(true);
      else this.problem.set(e);
    } finally {
      this.saving.set(false);
    }
  }
}
