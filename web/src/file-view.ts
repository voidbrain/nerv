import { Component, DestroyRef, ElementRef, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { BxCodeView, type CodeSelection } from '@voidbrain/bricks/code-view';
import { BxTabs } from '@voidbrain/bricks/components';
import type { SelectedLines } from '../../src/code-selected.ts';
import type { ChangedFile } from '../../src/file-texts.ts';
import {
  fileViews,
  plainName,
  viewHeight,
  viewOf,
  type FileView as FileViewKind,
  type ShownTexts,
} from '../../src/job-changes.ts';
import type { SelectedCode } from '../../src/terminal-view.ts';
import './code-worker.ts';
import { Language } from './language.ts';
import { SelectionSend } from './selection-send.ts';
import { SELECTION_WORDS } from './selection-words.ts';

/** The owner's chosen view, the same for every file on this device. */
const VIEW_KEY = 'nerv.code.view';
/** Two texts beside each other need this much room, in px. */
const WIDE = 800;

/**
 * F-216-T04, F-174-T33: a changed file's two texts in 🧱 Bricks' code view, loaded with the first one: beside each other,
 * inline, or one of them. The Changes tab of a job and the compare window show their files here.
 */
@Component({
  selector: 'nerv-file-view',
  imports: [BxCodeView, BxTabs, SelectionSend],
  template: `
    <ng-template #send let-lines>
      @if (sent(lines); as code) {
        <nerv-selection-send [code]="code" />
      }
    </ng-template>
    @let f = file();
    @let s = texts();
    @if (wide() !== null) {
      <div class="bar">
        <bx-tabs #bar [tablistOnly]="true" [label]="t().jcView" [tabs]="viewTabs()" [selected]="view()" (selectedChange)="choose($event)" />
        <ng-content select="[bar]" />
      </div>
      <ng-content />
      @if (note()) {
        <p class="note">{{ note() }}</p>
      }
      <div role="tabpanel" [id]="viewId()" [attr.aria-labelledby]="bar.tabId(view())">
        @switch (view()) {
          @case ('original') {
            <bx-code-view [label]="name() + ', ' + t().jcOriginal" [fileName]="f.from ?? f.path" [code]="s.before" [line]="null" [selectionBar]="sends() ? send : null" [labels]="barName()" [style.block-size.px]="height()" />
          }
          @case ('modified') {
            <bx-code-view [label]="name() + ', ' + t().jcModified" [fileName]="f.path" [code]="s.after" [line]="line()" [selectionBar]="sends() ? send : null" [labels]="barName()" [style.block-size.px]="height()" />
          }
          @default {
            <bx-code-view [label]="name()" [fileName]="f.path" [original]="s.before" [code]="s.after" [line]="null" [diffLayout]="view() === 'side' ? 'side-by-side' : 'inline'" [selectionBar]="sends() ? send : null" [labels]="barName()" [style.block-size.px]="height()" />
          }
        }
      </div>
    }
  `,
  styles: [
    `
    :host {
      display: block;
      min-width: 0;
    }
    .note {
      margin: 0;
      padding: 8px 12px 12px 32px;
      font-size: 13px;
      color: var(--muted);
    }
    .bar {
      --bx-tabs-gap: 6px;
      --bx-tabs-tab-padding: 4px 8px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-top: 1px solid var(--border);
    }
    bx-code-view {
      border-inline: 0;
      border-block-end: 0;
      border-radius: 0;
    }
  `,
  ],
})
export class FileView {
  readonly file = input.required<Pick<ChangedFile, 'path' | 'from' | 'state' | 'removed'>>();
  readonly texts = input.required<ShownTexts>();
  /** The id of the code's panel, for the tabs. */
  readonly viewId = input.required<string>();
  /** What the texts do not show by themselves. */
  readonly note = input('');
  /** F-216-T15: opens on a specific view (such as modified) without changing the device's kept choice. */
  readonly forceView = input<{ view: FileViewKind; seq: number } | null>(null);
  /** F-216-T15: line to reveal and mark when opened from a failure place; null otherwise. */
  readonly line = input<number | null>(null);

  /** F-174-T39: what selected lines are for an agent; without it none can be sent. */
  readonly sends = input<((lines: SelectedLines) => SelectedCode) | null>(null);

  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly barName = computed(() => ({ selectedLines: SELECTION_WORDS[this.language.lang()].selected }));
  protected readonly name = computed(() => plainName(this.file().path));
  /** Null until the first measure: the editor is not made for a width it does not have. */
  protected readonly wide = signal<boolean | null>(null);
  private readonly kept = signal(localStorage.getItem(VIEW_KEY));
  private readonly override = linkedSignal(() => this.forceView()?.view ?? null);
  private readonly views = computed(() => fileViews(this.file().state, this.wide() === true));
  protected readonly view = computed(() => viewOf(this.override() ?? this.kept(), this.views()));
  protected readonly viewTabs = computed(() => {
    const t = this.t();
    const words = { side: t.jcSide, inline: t.jcInline, original: t.jcOriginal, modified: t.jcModified };
    return this.views().map((id) => ({ id, label: words[id], controls: this.viewId() }));
  });
  protected readonly height = computed(() => {
    const { before, after } = this.texts();
    const view = this.view();
    const texts = view === 'original' ? [before] : view === 'modified' ? [after] : [before, after];
    return viewHeight(texts, view, this.file().removed);
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const sized = new ResizeObserver(() => this.wide.set(host.clientWidth >= WIDE));
    sized.observe(host);
    inject(DestroyRef).onDestroy(() => sized.disconnect());
  }

  /** One text alone has no side of its own. */
  protected sent(lines: CodeSelection): SelectedCode | undefined {
    const alone = this.view() === 'original' ? 'before' : 'after';
    return this.sends()?.({ ...lines, side: lines.side ?? alone });
  }

  protected choose(view: string): void {
    this.override.set(null);
    this.kept.set(view);
    localStorage.setItem(VIEW_KEY, view);
  }
}
