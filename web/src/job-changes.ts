import { NgTemplateOutlet } from '@angular/common';
import { Component, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { BxButton, BxFileTree, BxSpinner } from '@voidbrain/bricks/components';
import { ofJob, type SelectedLines } from '../../src/code-selected.ts';
import type { CodingJobChanges } from '../../src/coding-job-changes.ts';
import type { FileText } from '../../src/file-texts.ts';
import {
  EXPLAIN_CLOUD_WORDS,
  explainByLine,
  fileTree,
  shownTexts,
  type FileView as FileViewKind,
  type ShownTexts,
} from '../../src/job-changes.ts';
import { ChangeExplains, type ExplainQuestion, type ShownAnswer } from './change-explains.ts';
import { ChangedFileLine } from './changed-file.ts';
import { FileView } from './file-view.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** F-216-T15: a request from a failure link to open one changed file on a chosen side. */
export interface JobChangesPick {
  index: number;
  path: string;
  view: FileViewKind;
  line: number;
  seq: number;
}

/**
 * F-216-T04 (docs/design/F-216/job-panel-v4-changes-1440.png): what a job changed: its files, each opening to the code
 * (🧱 Bricks' code view, loaded with the first one), then the changed documents and the files of its folder.
 */
@Component({
  selector: 'nerv-job-changes',
  imports: [BxButton, BxFileTree, BxSpinner, ChangedFileLine, FileView, NgTemplateOutlet],
  template: `
    <ng-template #explained let-file>
      @if (explanation(file); as e) {
        <div class="explained" data-testid="jc-explained">
          @if (e.state === 'working') {
            <p class="by work">
              <bx-spinner [label]="workingLabel(e)" />
              <span role="timer">{{ seconds(e.ms) }}</span>
            </p>
          }
          <div role="status">
            @if (e.state === 'working' && e.unstopped) {
              <p>{{ t().jcExplainUnstopped }}</p>
            } @else if (e.state === 'failed') {
              <p>{{ failure(e, file) }}</p>
            } @else if (e.state === 'ready') {
              <p class="text">{{ e.text }}</p>
              @if (e.left.length) {
                <p class="by">{{ leftOut(e.left) }}</p>
              }
              <p class="by">{{ byLine(e) }}</p>
            }
          </div>
          @if (e.state === 'working' || (e.state === 'failed' && e.reason !== 'large' && e.reason !== 'denied')) {
            <bx-button variant="secondary" size="sm" (pressed)="e.state === 'working' ? stopExplaining(file) : explain(file, e.cloud ? 'cloud' : undefined)">{{ e.state === 'working' ? t().cjStop : t().jcAgain }}</bx-button>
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
        @if (cloudAllowed()) {
          <bx-button variant="secondary" size="sm" data-testid="jc-explain-all-cloud" [disabled]="explanation(null)?.state === 'working'" (pressed)="explain(null, 'cloud')">{{ cw().all }}</bx-button>
        }
        </div>
        <ng-container [ngTemplateOutlet]="explained" [ngTemplateOutletContext]="{ $implicit: null }" />
        <ul class="files" data-testid="jc-files">
          @for (f of c.files; track $index) {
            @let on = opened() === $index;
            <li>
              <nerv-changed-file [file]="f" [open]="on" (pressed)="toggle($index)" />
              @if (on) {
                @if (note()) {
                  <p class="note" role="status">
                    {{ note() }}
                    @if (prUrl()) {
                      <a [href]="prUrl() + '/files'" target="_blank" rel="noopener">{{ t().jcOnGitHub }}</a>
                    }
                  </p>
                } @else if (shown(); as s) {
                  <nerv-file-view [viewId]="codeId()" [file]="f" [texts]="s" [note]="s.hidden ? t().jcHiddenHere : ''" [forceView]="forcedView()" [line]="pickedLine()" [sends]="sends">
                    <span bar class="bar-actions">
                      <bx-button variant="secondary" size="sm" [ariaLabel]="t().jcExplain + ' · ' + f.path" [disabled]="explanation($index)?.state === 'working'" (pressed)="explain($index)">{{ t().jcExplain }}</bx-button>
                      @if (cloudAllowed()) {
                        <bx-button variant="secondary" size="sm" data-testid="jc-explain-cloud" [ariaLabel]="cw().one + ' · ' + f.path" [disabled]="explanation($index)?.state === 'working'" (pressed)="explain($index, 'cloud')">{{ cw().one }}</bx-button>
                      }
                    </span>
                    <ng-container [ngTemplateOutlet]="explained" [ngTemplateOutletContext]="{ $implicit: $index }" />
                  </nerv-file-view>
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
    .note {
      margin: 0;
      padding: 8px 12px 12px 32px;
      font-size: 13px;
      color: var(--muted);
      overflow-wrap: anywhere;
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
    .bar-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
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
  /** F-216-T15: opens this changed file on the requested side once the list is ready. */
  readonly pick = input<JobChangesPick | null>(null);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;

  protected readonly changes = signal<CodingJobChanges | null>(null);
  protected readonly failed = signal(false);
  protected readonly opened = signal<number | null>(null);
  protected readonly forcedView = signal<{ view: FileViewKind; seq: number } | null>(null);
  protected readonly pickedLine = signal<number | null>(null);
  protected readonly note = signal('');
  protected readonly shown = signal<ShownTexts | null>(null);
  protected readonly sends = (lines: SelectedLines) => {
    const { files, base, head } = this.changes()!;
    return ofJob(lines, files[this.opened()!]!, { id: this.jobId(), base, head });
  };
  private readonly explains = inject(ChangeExplains);
  private handledPick = 0;
  protected readonly cloudAllowed = this.explains.cloudAllowed;
  protected readonly cw = computed(() => EXPLAIN_CLOUD_WORDS[this.language.lang()]);

  protected readonly sum = computed(() => {
    const files = this.changes()?.files ?? [];
    return {
      added: files.reduce((n, f) => n + (f.added ?? 0), 0),
      removed: files.reduce((n, f) => n + (f.removed ?? 0), 0),
    };
  });
  protected readonly tree = computed(() => fileTree(this.files()));
  protected readonly codeId = computed(() => `jc-code-${this.jobId()}`);

  constructor() {
    // Read when the tab opens, and again when the job ends: its commits reach its branch then.
    effect(() => {
      this.jobId();
      this.running();
      untracked(() => void this.read());
    });
    effect(() => {
      const pick = this.pick();
      const changes = this.changes();
      if (!pick || !changes || pick.seq === this.handledPick) return;
      const idx =
        changes.files[pick.index]?.path === pick.path
          ? pick.index
          : changes.files.findIndex((f) => f.path === pick.path);
      if (idx < 0) return;
      this.handledPick = pick.seq;
      untracked(() => this.openPicked(idx, pick.view, pick.line, pick.seq));
    });
  }

  private openPicked(n: number, view: FileViewKind, line: number, seq: number): void {
    this.forcedView.set({ view, seq });
    this.pickedLine.set(line);
    if (this.opened() !== n) {
      this.opened.set(n);
      this.note.set('');
      this.shown.set(null);
      void this.readFile(n);
    }
    setTimeout(() => this.host.querySelectorAll('.files > li')[n]?.scrollIntoView({ block: 'nearest' }));
  }

  protected async read(): Promise<void> {
    const jobId = this.jobId();
    this.failed.set(false);
    void this.explains.refreshCloud();
    try {
      const changes = (await this.session.request(this.path(jobId))) as CodingJobChanges;
      if (jobId !== this.jobId()) return;
      if (changes.head !== this.changes()?.head) {
        this.opened.set(null);
        this.pickedLine.set(null);
      }
      this.changes.set(changes);
    } catch {
      if (jobId === this.jobId()) this.failed.set(true);
    }
  }

  protected toggle(n: number): void {
    const open = this.opened() !== n;
    this.forcedView.set(null);
    this.pickedLine.set(null);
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

  protected async explain(file: number | null, route?: 'cloud'): Promise<void> {
    if (!(await this.explains.ask(this.question(file), route))) void this.read();
  }

  protected stopExplaining(file: number | null): void {
    void this.explains.stop(this.question(file));
  }

  protected seconds(ms: number): string {
    return `${Math.floor(ms / 1000)} s`;
  }

  protected workingLabel(e: Extract<ShownAnswer, { state: 'working' }>): string {
    if (e.cloud) return e.writing ? this.cw().writing : this.cw().turn;
    return e.writing ? this.t().jcExplaining : this.t().jcExplainTurn;
  }

  protected byLine(e: Extract<ShownAnswer, { state: 'ready' }>): string {
    const t = this.t();
    return explainByLine(e, this.language.lang(), { withGoal: t.jcExplainBy, noGoal: t.jcExplainByNoGoal });
  }

  protected failure(e: Extract<ShownAnswer, { state: 'failed' }>, file: number | null): string {
    const t = this.t();
    const cw = this.cw();
    const large = file === null ? t.jcExplainLarge : t.jcExplainLargeFile;
    const slow = e.cloud ? cw.slow : t.jcExplainSlow;
    const model = e.cloud ? cw.failed : t.jcExplainFailed;
    const { jcExplainStopped: stopped, jcExplainLost: lost } = t;
    const { denied, limit } = cw;
    return { large, slow, model, stopped, lost, denied, limit }[e.reason];
  }

  protected leftOut(files: string[]): string {
    const t = this.t();
    const named = files.slice(0, 5).join(', ');
    const rest = files.length - 5;
    const all = rest > 0 ? t.jcExplainMore.replace('{files}', () => named).replace('{n}', '' + rest) : named;
    return t.jcExplainLeft.replace('{files}', () => all);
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
      const texts = shownTexts(file, this.language.lang());
      if (typeof texts === 'string') this.note.set(texts);
      else this.shown.set(texts);
    } catch {
      if (!current()) return;
      this.note.set(this.t().jcFileFailed);
      // The job may have a newer commit: its list is read again.
      void this.read();
    }
  }
}
