import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { BxCodeView } from '@voidbrain/bricks/code-view';
import { BxButton, BxFileTree, BxIcon, BxSpinner, BxTabs } from '@voidbrain/bricks/components';
import type { CodingJobChanges } from '../../src/coding-job-changes.ts';
import type { ChangedFile, FileText } from '../../src/file-texts.ts';
import { fileTree, fileViews, missingWords, sizeWords, viewHeight, viewOf } from '../../src/job-changes.ts';
import { ChangeExplains, type ExplainQuestion, type ShownAnswer } from './change-explains.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** The owner's chosen view, the same for every file on this device. */
const VIEW_KEY = 'nerv.code.view';
/** Two texts beside each other need this much room, in px. */
const WIDE = 800;

interface Shown {
  before: string;
  after: string;
  /** Secret values are hidden in either text. */
  hidden: boolean;
}

/**
 * F-216-T04 (docs/design/F-216/job-panel-v4-changes-1440.png): what a job changed: its files, each opening to the code
 * (🧱 Bricks' code view, loaded with the first one), then the changed documents and the files of its folder.
 */
@Component({
  selector: 'nerv-job-changes',
  imports: [BxButton, BxCodeView, BxFileTree, BxIcon, BxSpinner, BxTabs, NgTemplateOutlet],
  template: `
    <ng-template #explained let-file>
      @if (explanation(file); as e) {
        <div class="explained" data-testid="jc-explained">
          @if (e.state === 'working') {
            <p class="by work">
              <bx-spinner [label]="e.writing ? t().jcExplaining : t().jcExplainTurn" />
              <span role="timer">{{ seconds(e.ms) }}</span>
            </p>
          }
          <div role="status">
            @if (e.state === 'working' && e.unstopped) {
              <p>{{ t().jcExplainUnstopped }}</p>
            } @else if (e.state === 'failed') {
              <p>{{ failure(e.reason, file) }}</p>
            } @else if (e.state === 'ready') {
              <p class="text">{{ e.text }}</p>
              @if (e.left.length) {
                <p class="by">{{ leftOut(e.left) }}</p>
              }
              <p class="by">{{ (e.goal ? t().jcExplainBy : t().jcExplainByNoGoal).replace('{model}', e.model) }}</p>
            }
          </div>
          @if (e.state === 'working' || (e.state === 'failed' && e.reason !== 'large')) {
            <bx-button variant="secondary" size="sm" (pressed)="e.state === 'working' ? stopExplaining(file) : explain(file)">{{ e.state === 'working' ? t().cjStop : t().jcAgain }}</bx-button>
          }
        </div>
      }
    </ng-template>
    @if (failed()) {
      <p class="sum" role="alert">{{ t().jcFailed }} <bx-button variant="secondary" size="sm" (pressed)="read()">{{ t().jcAgain }}</bx-button></p>
    } @else if (changes(); as c) {
      @if (c.files.length) {
        <div class="head">
        <p class="sum" data-testid="jc-sum">
          {{ c.files.length === 1 ? t().jcFile : t().jcFiles.replace('{n}', '' + c.files.length) }} · <span class="plus">+{{ sum().added }}</span>&ngsp;<span class="minus">−{{ sum().removed }}</span>
          @if (hidden()) {
            · <span data-testid="cj-hidden">{{ hidden() }}</span>
          }
        </p>
        <bx-button variant="secondary" size="sm" data-testid="jc-explain-all" [disabled]="explanation(null)?.state === 'working'" (pressed)="explain(null)">{{ t().jcExplainAll }}</bx-button>
        </div>
        <ng-container [ngTemplateOutlet]="explained" [ngTemplateOutletContext]="{ $implicit: null }" />
        <ul class="files" data-testid="jc-files">
          @for (f of c.files; track $index) {
            @let on = opened() === $index;
            <li>
              <button type="button" class="file" [attr.aria-expanded]="on" (click)="toggle($index)">
                <bx-icon [name]="on ? 'chevron-down' : 'chevron-right'" />
                <span class="path">{{ f.path }}</span>
                @if (word(f)) {
                  <span class="word">{{ word(f) }}</span>
                }
                @if (f.added !== undefined) {
                  <span class="plus">+{{ f.added }}</span><span class="minus">−{{ f.removed }}</span>
                }
              </button>
              @if (on) {
                @if (note()) {
                  <p class="note" role="status">
                    {{ note() }}
                    @if (prUrl()) {
                      <a [href]="prUrl() + '/files'" target="_blank" rel="noopener">{{ t().jcOnGitHub }}</a>
                    }
                  </p>
                } @else if (shown(); as s) {
                  <div class="bar">
                    <bx-tabs #bar [tablistOnly]="true" [label]="t().jcView" [tabs]="viewTabs()" [selected]="view()" (selectedChange)="choose($event)" />
                    <bx-button variant="secondary" size="sm" [ariaLabel]="t().jcExplain + ' · ' + f.path" [disabled]="explanation($index)?.state === 'working'" (pressed)="explain($index)">{{ t().jcExplain }}</bx-button>
                  </div>
                  <ng-container [ngTemplateOutlet]="explained" [ngTemplateOutletContext]="{ $implicit: $index }" />
                  @if (s.hidden) {
                    <p class="note">{{ t().jcHiddenHere }}</p>
                  }
                  <div role="tabpanel" [id]="codeId()" [attr.aria-labelledby]="bar.tabId(view())">
                  @switch (view()) {
                    @case ('original') {
                      <bx-code-view [label]="f.path + ', ' + t().jcOriginal" [fileName]="f.from ?? f.path" [code]="s.before" [style.block-size.px]="height()" />
                    }
                    @case ('modified') {
                      <bx-code-view [label]="f.path + ', ' + t().jcModified" [fileName]="f.path" [code]="s.after" [style.block-size.px]="height()" />
                    }
                    @default {
                      <bx-code-view [label]="f.path" [fileName]="f.path" [original]="s.before" [code]="s.after" [diffLayout]="view() === 'side' ? 'side-by-side' : 'inline'" [style.block-size.px]="height()" />
                    }
                  }
                  </div>
                } @else {
                  <p class="note" role="status">{{ t().jcReading }}</p>
                }
              }
            </li>
          }
        </ul>
      } @else {
        <p class="sum" data-testid="jc-none">{{ running() ? t().jcNoneYet : t().jcNone }}</p>
      }
    } @else {
      <p class="sum" role="status">{{ t().jcReading }}</p>
    }
    @for (d of docs(); track $index) {
      <section class="doc" [attr.aria-label]="d.path">
        <p class="name">{{ d.path }}</p>
        <div [innerHTML]="d.html"></div>
      </section>
    }
    @if (tree().length) {
      <p class="name">{{ t().jcFolder }}</p>
      <bx-file-tree [label]="t().jcFolder" [entries]="tree()" />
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
      --bx-focus: var(--accent);
      display: block;
      min-width: 0;
    }
    .sum {
      margin: 0 0 8px;
      font-size: 13px;
      color: var(--muted);
    }
    .plus {
      color: var(--ok);
      font-variant-numeric: tabular-nums;
    }
    .minus {
      color: var(--danger);
      font-variant-numeric: tabular-nums;
    }
    .files {
      list-style: none;
      margin: 0 0 12px;
      padding: 0;
      border: 1px solid var(--border);
      border-radius: 6px;
      overflow: hidden;
    }
    .files li + li {
      border-top: 1px solid var(--border);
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
    .file[aria-expanded='true'] {
      background: var(--panel2);
    }
    .file:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: -3px;
    }
    .path {
      flex: 1 1 auto;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .word {
      color: var(--muted);
      font-size: 12px;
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
    .head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 12px;
      margin-bottom: 8px;
    }
    .head .sum {
      margin: 0;
    }
    .explained {
      margin: 0 12px 12px;
      padding: 8px 12px;
      border: 1px solid var(--border);
      border-inline-start: 3px solid var(--accent);
      border-radius: 6px;
      font-size: 13px;
      color: var(--text);
    }
    .head + .explained {
      margin-inline: 0;
    }
    .explained p {
      margin: 0 0 4px;
      overflow-wrap: anywhere;
    }
    .explained .work {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .explained .text {
      color: var(--text);
      white-space: pre-line;
    }
    .explained .by {
      font-size: 12px;
      color: var(--muted);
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
    .name {
      margin: 12px 0 4px;
      font-size: 13px;
      font-weight: 600;
      color: var(--muted);
    }
    a {
      color: var(--accent);
    }
    .doc ::ng-deep :is(p, ul, h1, h2, h3, h4) {
      font-size: 13px;
      color: var(--text);
      margin: 0 0 4px;
      letter-spacing: normal;
    }
    .doc ::ng-deep a {
      color: var(--accent);
    }
  `,
})
export class JobChanges {
  /** The job's folder: a follow-up run goes on in the same one. */
  readonly jobId = input.required<string>();
  readonly running = input(false);
  readonly docs = input<readonly { path: string; html: string }[]>([]);
  readonly files = input<readonly string[]>([]);
  readonly prUrl = input('');
  /** B-565: how many secret values the changes hide, in words. */
  readonly hidden = input('');

  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;

  protected readonly changes = signal<CodingJobChanges | null>(null);
  protected readonly failed = signal(false);
  protected readonly opened = signal<number | null>(null);
  protected readonly note = signal('');
  protected readonly shown = signal<Shown | null>(null);
  private readonly explains = inject(ChangeExplains);
  private readonly wide = signal(false);
  private readonly kept = signal(localStorage.getItem(VIEW_KEY));

  protected readonly sum = computed(() => {
    const files = this.changes()?.files ?? [];
    return {
      added: files.reduce((n, f) => n + (f.added ?? 0), 0),
      removed: files.reduce((n, f) => n + (f.removed ?? 0), 0),
    };
  });
  protected readonly tree = computed(() => fileTree(this.files()));
  protected readonly views = computed(() => {
    const file = this.changes()?.files[this.opened() ?? -1];
    return file ? fileViews(file.state, this.wide()) : [];
  });
  protected readonly view = computed(() => viewOf(this.kept(), this.views()));
  protected readonly codeId = computed(() => `jc-code-${this.jobId()}`);
  protected readonly viewTabs = computed(() => {
    const t = this.t();
    const words = { side: t.jcSide, inline: t.jcInline, original: t.jcOriginal, modified: t.jcModified };
    return this.views().map((id) => ({ id, label: words[id], controls: this.codeId() }));
  });
  protected readonly height = computed(() => {
    const s = this.shown();
    if (!s) return 0;
    const view = this.view();
    const texts = view === 'original' ? [s.before] : view === 'modified' ? [s.after] : [s.before, s.after];
    return viewHeight(texts, view, this.changes()?.files[this.opened() ?? -1]?.removed);
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const sized = new ResizeObserver(() => this.wide.set(host.clientWidth >= WIDE));
    sized.observe(host);
    inject(DestroyRef).onDestroy(() => sized.disconnect());
    // Read when the tab opens, and again when the job ends: its commits reach its branch then.
    effect(() => {
      this.jobId();
      this.running();
      untracked(() => void this.read());
    });
  }

  protected async read(): Promise<void> {
    const jobId = this.jobId();
    this.failed.set(false);
    try {
      const changes = (await this.session.request(this.path(jobId))) as CodingJobChanges;
      if (jobId !== this.jobId()) return;
      if (changes.head !== this.changes()?.head) this.opened.set(null);
      this.changes.set(changes);
    } catch {
      if (jobId === this.jobId()) this.failed.set(true);
    }
  }

  protected toggle(n: number): void {
    const open = this.opened() !== n;
    this.opened.set(open ? n : null);
    this.note.set('');
    this.shown.set(null);
    if (open) void this.readFile(n);
  }

  /** F-216-T13: Explain of a file by its place in the list, null for all of them. */
  private question(file: number | null): ExplainQuestion {
    return { jobId: this.jobId(), head: this.changes()!.head, file, language: this.language.lang() };
  }

  protected explanation(file: number | null): ShownAnswer | undefined {
    return this.explains.of(this.question(file));
  }

  protected async explain(file: number | null): Promise<void> {
    if (!(await this.explains.ask(this.question(file)))) void this.read();
  }

  protected stopExplaining(file: number | null): void {
    void this.explains.stop(this.question(file));
  }

  protected seconds(ms: number): string {
    return `${Math.floor(ms / 1000)} s`;
  }

  protected failure(reason: Extract<ShownAnswer, { state: 'failed' }>['reason'], file: number | null): string {
    const t = this.t();
    const large = file === null ? t.jcExplainLarge : t.jcExplainLargeFile;
    const { jcExplainSlow: slow, jcExplainFailed: model, jcExplainStopped: stopped, jcExplainLost: lost } = t;
    return { large, slow, model, stopped, lost }[reason];
  }

  protected leftOut(files: string[]): string {
    const t = this.t();
    const named = files.slice(0, 5).join(', ');
    const rest = files.length - 5;
    const all = rest > 0 ? t.jcExplainMore.replace('{files}', () => named).replace('{n}', '' + rest) : named;
    return t.jcExplainLeft.replace('{files}', () => all);
  }

  protected choose(view: string): void {
    this.kept.set(view);
    localStorage.setItem(VIEW_KEY, view);
  }

  protected word(f: ChangedFile): string {
    const t = this.t();
    const state = { added: t.jcNew, deleted: t.jcDeleted, renamed: `${t.jcFrom} ${f.from}`, modified: '' }[f.state];
    const turned = f.turned && { program: t.jcProgram, plain: t.jcPlain, link: t.jcLink, file: t.jcNoLink }[f.turned];
    const why = f.missing && { binary: t.jcBinary, large: t.jcLarge, name: t.jcName }[f.missing];
    const size = sizeWords(f, this.language.lang());
    const hides = f.hides === 1 ? t.jcHides : f.hides && t.jcHidesMany.replace('{n}', String(f.hides));
    return [state, turned, why, size, hides].filter(Boolean).join(' · ');
  }

  private path(jobId: string): string {
    return `coding/jobs/${encodeURIComponent(jobId)}/changes`;
  }

  private async readFile(n: number): Promise<void> {
    const changes = this.changes();
    // Read again meanwhile, the list is the same as long as the job's commit is.
    const current = () => this.opened() === n && this.changes()?.head === changes?.head;
    try {
      const file = (await this.session.request(`${this.path(this.jobId())}/${n}?head=${changes!.head}`)) as {
        before: FileText;
        after: FileText;
      };
      if (!current()) return;
      const sides = [file.before, file.after];
      const missing = sides.find((side) => 'missing' in side && side.missing !== 'absent');
      if (missing && 'missing' in missing) return this.note.set(missingWords(missing, this.language.lang()));
      const [before, after] = sides.map((side) => ('text' in side ? side.text : ''));
      const hidden = sides.some((side) => 'text' in side && side.hidden);
      this.shown.set({ before: before!, after: after!, hidden });
    } catch {
      if (!current()) return;
      this.note.set(this.t().jcFileFailed);
      // The job may have a newer commit: its list is read again.
      void this.read();
    }
  }
}
