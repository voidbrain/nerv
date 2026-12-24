import { Component, DestroyRef, ElementRef, computed, inject, input, signal } from '@angular/core';
import { BxCodeView } from '@voidbrain/bricks/code-view';
import { BxTabs } from '@voidbrain/bricks/components';
import type { ChangedFile } from '../../src/file-texts.ts';
import { fileViews, plainName, viewHeight, viewOf, type ShownTexts } from '../../src/job-changes.ts';
import { Language } from './language.ts';

/** The owner's chosen view, the same for every file on this device. */
const VIEW_KEY = 'nerv.code.view';
/** Two texts beside each other need this much room, in px. */
const WIDE = 800;

// Comparing two texts can take the editor its limit of 5 s: in a worker, so that the page goes on meanwhile. The path is
// relative because Angular's build only takes such a one.
Object.assign(globalThis, {
  MonacoEnvironment: {
    getWorker: () =>
      new Worker(new URL('../../node_modules/monaco-editor/esm/vs/editor/editor.worker.js', import.meta.url), {
        type: 'module',
      }),
  },
});

/**
 * F-216-T04, F-174-T33: a changed file's two texts in 🧱 Bricks' code view, loaded with the first one: beside each other,
 * inline, or one of them. The Changes tab of a job and the compare window show their files here.
 */
@Component({
  selector: 'nerv-file-view',
  imports: [BxCodeView, BxTabs],
  template: `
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
            <bx-code-view [label]="name() + ', ' + t().jcOriginal" [fileName]="f.from ?? f.path" [code]="s.before" [style.block-size.px]="height()" />
          }
          @case ('modified') {
            <bx-code-view [label]="name() + ', ' + t().jcModified" [fileName]="f.path" [code]="s.after" [style.block-size.px]="height()" />
          }
          @default {
            <bx-code-view [label]="name()" [fileName]="f.path" [original]="s.before" [code]="s.after" [diffLayout]="view() === 'side' ? 'side-by-side' : 'inline'" [style.block-size.px]="height()" />
          }
        }
      </div>
    }
  `,
  styles: `
    :host {
      --bx-code-bg: var(--panel2);
      --bx-code-fg: var(--text);
      --bx-code-muted: var(--muted);
      --bx-code-cursor: var(--accent);
      /* The strongest tints on which every code colour stays readable (4.5:1) in each theme, mode and accent. */
      --bx-code-keyword: color-mix(in srgb, var(--accent) 60%, var(--text));
      --bx-code-string: color-mix(in srgb, var(--ok) 60%, var(--text));
      --bx-code-type: color-mix(in srgb, var(--blue) 60%, var(--text));
      --bx-code-number: color-mix(in srgb, var(--warn) 60%, var(--text));
      --bx-code-comment: color-mix(in srgb, var(--muted) 60%, var(--text));
      --bx-code-added: color-mix(in srgb, var(--ok) 15%, transparent);
      --bx-code-removed: color-mix(in srgb, var(--danger) 15%, transparent);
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
    /* On Linux Monaco dims the number of an empty last line below what can be read; Bricks does not set it yet. */
    bx-code-view ::ng-deep .monaco-editor .line-numbers.dimmed-line-number {
      color: var(--bx-code-muted);
    }
  `,
})
export class FileView {
  readonly file = input.required<Pick<ChangedFile, 'path' | 'from' | 'state' | 'removed'>>();
  readonly texts = input.required<ShownTexts>();
  /** The id of the code's panel, for the tabs. */
  readonly viewId = input.required<string>();
  /** What the texts do not show by themselves. */
  readonly note = input('');

  protected readonly t = inject(Language).t;
  protected readonly name = computed(() => plainName(this.file().path));
  /** Null until the first measure: the editor is not made for a width it does not have. */
  protected readonly wide = signal<boolean | null>(null);
  private readonly kept = signal(localStorage.getItem(VIEW_KEY));
  private readonly views = computed(() => fileViews(this.file().state, this.wide() === true));
  protected readonly view = computed(() => viewOf(this.kept(), this.views()));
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

  protected choose(view: string): void {
    this.kept.set(view);
    localStorage.setItem(VIEW_KEY, view);
  }
}
