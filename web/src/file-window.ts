import { Component, computed, DestroyRef, effect, inject, input, linkedSignal, output, signal } from '@angular/core';
import { BxBadge, BxButton, BxTabs } from '@voidbrain/bricks/components';
import { BxCodeView, type CodeSelection } from '@voidbrain/bricks/code-view';
import { ofFile } from '../../src/code-selected.ts';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { shownName, isHtml, isMarkdown, isPicture, jobWorksIn, type FileRead } from '../../src/files-view.ts';
import { hostOf } from '../../src/terminal-windows.ts';
import { FilePage } from './file-page.ts';
import { filesProblem, type FileAt } from './files-window.ts';
import { Language } from './language.ts';
import { SelectionSend } from './selection-send.ts';
import { SELECTION_WORDS } from './selection-words.ts';
import { notReached, RequestError, Session } from './session.ts';
import { UnsavedText } from './unsaved-text.ts';

type WordKey = 'jcHiddenHere' | Extract<keyof ReturnType<Language['t']>, `fe${string}`>;
/** Why a file is not edited here, or was not saved, by the base's word for it. */
const WHY: Partial<Record<string, WordKey>> = {
  'read-only': 'feReadOnly',
  'packages': 'fePackages',
  'protected': 'feProtected',
  'line-ends': 'feLineEnds',
  'hidden': 'jcHiddenHere',
  'not-text': 'feNotText',
  'too-big': 'feTooBig',
  'saving': 'feSaving',
  'unsaved': 'feUnsaved',
  'silent': 'feMaybe',
};

/**
 * F-174-T13: one file of the Files window in its own window, read-only. F-174-T15: in a repository's worktree it is edited
 * and saved. The base says which files can be (src/files.ts).
 */
@Component({
  selector: 'nerv-file-window',
  host: { '(window:beforeunload)': 'stays($event)' },
  imports: [BxBadge, BxButton, BxCodeView, BxTabs, FilePage, SelectionSend],
  template: `
    <div class="bar">
      @if (!editing()) {
        <bx-badge appearance="outline" tone="neutral">{{ t().tmReadOnly }}</bx-badge>
      }
      <span class="path" data-testid="fv-path" [title]="named()">{{ named() }}</span>
      @if (paged() && !editing()) {
        <bx-tabs #how data-testid="fv-how" [tablistOnly]="true" [label]="t().fpHow" [tabs]="ways()" [selected]="way()" (selectedChange)="way.set($event)" />
      }
      @if (editing()) {
        <bx-button size="sm" variant="primary" data-testid="fv-save" [disabled]="saving() || !unsaved()" (pressed)="save(false)">{{ t().feSave }}</bx-button>
        <bx-button size="sm" variant="secondary" data-testid="fv-cancel" [disabled]="saving()" (pressed)="stop()">{{ t().feCancel }}</bx-button>
      } @else if (canEdit()) {
        <bx-button size="sm" variant="secondary" data-testid="fv-edit" (pressed)="edit()">{{ t().feEdit }}</bx-button>
      }
    </div>
    @if (note()) {
      <p class="note" role="status" data-testid="fv-note">{{ note() }}</p>
    }
    @if (text()?.tools && !text()?.locked) {
      <p class="note" data-testid="fv-tools">{{ t().feTools }}</p>
    }
    @if (leaving()) {
      <p class="note" role="alert" data-testid="fv-leave">{{ t().feLeave }}</p>
      <div class="bar">
        <bx-button size="sm" variant="primary" data-testid="fv-stay" (pressed)="leaving.set(null)">{{ t().feStay }}</bx-button>
        <bx-button size="sm" variant="secondary" data-testid="fv-drop" (pressed)="drop()">{{ t().feDrop }}</bx-button>
      </div>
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
        <bx-button size="sm" variant="primary" data-testid="fv-overwrite" [disabled]="saving()" (pressed)="save(true)">{{ t().feOverwrite }}</bx-button>
        <bx-button size="sm" variant="secondary" data-testid="fv-reload" [disabled]="saving()" (pressed)="reload()">{{ t().feReload }}</bx-button>
      </div>
    }
    @if (isDatabase()) {
      <div class="offer">
        <bx-button size="sm" data-testid="fv-database" (click)="database.emit({ place: place(), path: path() })">{{ t().fwOpenDatabase }}</bx-button>
      </div>
    }
    <ng-template #send let-lines>
      <nerv-selection-send [code]="selected(lines)" />
    </ng-template>
    @if (picture()) {
      <nerv-file-page [place]="place()" [path]="path()" />
    } @else if (text(); as x) {
      <div class="as" [attr.id]="paged() ? viewId() : null" [attr.role]="paged() ? 'tabpanel' : null" [attr.aria-label]="paged() ? path() : null">
      @if (paged() && !editing() && way() === 'page') {
        <nerv-file-page [place]="place()" [path]="path()" [text]="x.text" (open)="open.emit($event)" />
      } @else if (editing()) {
        <bx-code-view data-testid="fv-editor" [label]="t().feCode + ': ' + path()" [fileName]="x.name" [code]="start()" [editable]="!saving()" [selectionBar]="send" [labels]="barName()" (codeChange)="draft.set($event)" />
      } @else {
        <bx-code-view data-testid="fv-code" [label]="path()" [fileName]="x.name" [code]="x.text" [line]="line()" [selectionBar]="send" [labels]="barName()" />
      }
      </div>
    }
  `,
  styles: [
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
      .offer {
        padding: 0 8px 8px;
      }
      .as {
        display: flex;
        flex-direction: column;
      }
      .as,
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
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly barName = computed(() => ({ selectedLines: SELECTION_WORDS[this.language.lang()].selected }));
  readonly place = input.required<string>();
  readonly path = input.required<string>();
  /** F-216-T15: line to reveal and mark when opened from a failure place; null otherwise. */
  readonly line = input<number | null>(null);
  /** The window it stands in, which asks here before it takes the file away. */
  readonly window = input('');
  /** F-174-T86: this file, to be opened in the Database window. */
  readonly database = output<FileAt>();
  /** B-647-T06: a file that a link in this one leads to. */
  readonly open = output<FileAt & { line: number | null }>();
  /** It asks about unsaved text, so its window comes to the front. */
  readonly asks = output();
  private readonly read = signal<FileRead | null>(null);
  private readonly problem = signal<unknown>(null);
  private readonly notSaved = signal<unknown>(null);
  protected readonly editing = signal(false);
  protected readonly asking = signal(false);
  protected readonly conflict = signal(false);
  protected readonly saving = signal(false);
  /** What waits until the owner says whether the changes may go. */
  protected readonly leaving = signal<(() => void) | null>(null);
  /** The text when the editor opened, which the editor starts from. */
  protected readonly start = signal('');
  protected readonly draft = signal('');
  private readonly saved = signal(false);
  readonly unsaved = computed(() => this.editing() && this.draft() !== this.start());
  /** Goes up with each file shown, so an answer about the one before it is not taken for this one's. */
  private turn = 0;
  protected readonly text = computed(() => {
    const r = this.read();
    return r && 'text' in r ? r : null;
  });
  /** B-647-T06: Markdown and HTML show as a page first, but for a line that was asked for. */
  protected readonly paged = computed(
    () => !!this.text() && (isMarkdown(this.path()) || (isHtml(this.path()) && !hostOf(this.place()))),
  );
  protected readonly named = computed(() => shownName(this.path()));
  protected readonly picture = computed(() => isPicture(this.path()) && !hostOf(this.place()));
  protected readonly way = linkedSignal<string>(() => (this.path() && this.line() === null ? 'page' : 'text'));
  protected readonly viewId = computed(() => `fv-as-${this.window()}`);
  protected readonly ways = computed(() => [
    { id: 'page', label: this.t().fpPage, controls: this.viewId() },
    { id: 'text', label: this.t().fpText, controls: this.viewId() },
  ]);
  protected readonly canEdit = computed(() => !!this.text()?.version);
  protected readonly isDatabase = computed(() => {
    const r = this.read();
    return !!r && 'missing' in r && r.missing === 'database';
  });
  protected readonly note = computed(() => {
    const t = this.t();
    const r = this.read();
    if (this.picture()) return '';
    if (this.problem()) return filesProblem(this.problem(), t, { place: this.place(), path: this.path() });
    if (!r) return t.jcReading;
    if (this.notSaved()) return this.why(this.notSaved());
    if ('text' in r) {
      if (r.hidden) return t.jcHiddenHere;
      if (this.saved()) return t.feSaved;
      return r.locked ? t[WHY[r.locked]!] : '';
    }
    if (r.missing === 'database') return t.fwDatabase;
    if (r.missing === 'binary') return t.fwBinary;
    return hostOf(this.place()) ? t.fwLargeThere : t.fwLarge;
  });

  constructor() {
    inject(DestroyRef).onDestroy(inject(UnsavedText).add(this));
    effect((clean) => {
      this.place();
      this.path();
      clean(() => this.turn++);
      this.asking.set(false);
      this.saved.set(false);
      this.reload();
    });
  }

  protected selected(lines: CodeSelection) {
    return ofFile(lines, { ...this.at, unsaved: this.unsaved() });
  }
  private get at() {
    return { place: this.place(), path: this.path() };
  }
  private why(e: unknown): string {
    const t = this.t();
    if (!(e instanceof RequestError)) return t.feUnsaved;
    const key = notReached(e.status) ? 'feMaybe' : WHY[e.code ?? ''];
    return key ? t[key] : filesProblem(e, t, this.at);
  }
  private post(what: 'read' | 'write', body: object): Promise<FileRead> {
    return this.session.request(`files/${what}`, { method: 'POST', body: JSON.stringify(body) }) as Promise<FileRead>;
  }

  protected async edit(): Promise<void> {
    const { turn } = this;
    if (/\/job-[^/]+$/.test(this.place()) && (await this.jobRuns())) {
      if (turn === this.turn) this.asking.set(true);
    } else if (turn === this.turn) this.begin();
  }
  /** Asked at each press, since a job starts and ends while the file is open. One that nobody could tell of may run. */
  private async jobRuns(): Promise<boolean> {
    try {
      const { jobs } = (await this.session.request('coding/jobs')) as { jobs: CodingJobSummary[] };
      return jobWorksIn(jobs, this.place());
    } catch {
      return true;
    }
  }

  protected begin(): void {
    const x = this.text();
    if (!x) return;
    this.asking.set(false);
    this.saved.set(false);
    this.notSaved.set(null);
    this.start.set(x.text);
    this.draft.set(x.text);
    this.editing.set(true);
  }

  protected stop(): void {
    this.editing.set(false);
    this.conflict.set(false);
    this.leaving.set(null);
    this.notSaved.set(null);
  }

  /** The browser asks before the page goes. Returns nothing: Angular takes a false for "prevent it". */
  protected stays(event: Event): void {
    if (this.unsaved()) event.preventDefault();
  }

  /** Does `then` at once, or once the owner lets the unsaved changes go. */
  leave(then: () => void): void {
    if (!this.unsaved()) return then();
    this.leaving.set(then);
    this.asks.emit();
  }
  protected drop(): void {
    const then = this.leaving();
    this.stop();
    then?.();
  }

  /** Reads the file again, and leaves the editor: what is on disk now is what is shown. */
  protected reload(): void {
    const { turn } = this;
    this.stop();
    this.read.set(null);
    this.problem.set(null);
    if (this.picture()) return;
    this.post('read', this.at).then(
      (r) => turn === this.turn && this.read.set(r),
      (e: unknown) => turn === this.turn && this.problem.set(e),
    );
  }

  /** `over`: the file changed on disk and the owner chose to write over it: over what is there now, and nothing later. */
  protected async save(over: boolean): Promise<void> {
    const { turn, at } = this;
    this.saving.set(true);
    this.notSaved.set(null);
    this.conflict.set(false);
    try {
      let version = this.text()!.version;
      if (over) {
        const now = await this.post('read', at);
        if (!('text' in now) || !now.version) {
          const code = 'text' in now ? (now.locked ?? 'hidden') : 'unsaved';
          throw new RequestError(403, '', false, false, code);
        }
        version = now.version;
      }
      const saved = await this.post('write', { ...at, text: this.draft(), version });
      if (turn !== this.turn) return;
      this.stop();
      this.read.set(saved);
      this.saved.set(true);
    } catch (e) {
      if (turn !== this.turn) return;
      if (e instanceof RequestError && e.code === 'changed') this.conflict.set(true);
      else this.notSaved.set(e);
    } finally {
      this.saving.set(false);
    }
  }
}
