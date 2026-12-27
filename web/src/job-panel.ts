import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import {
  BxBadge,
  BxButton,
  BxDialog,
  BxIcon,
  BxTabPanel,
  BxTabs,
  BxTimeline,
  BxTimelineDetail,
  BxTimelineTicks,
} from '@voidbrain/bricks/components';
import {
  NOT_KEPT_REASON,
  offersJobActions,
  type CodingJobSummary,
  type OutputRead,
} from '../../src/coding-job-output.ts';
import type { ResolvedFailurePlaces } from '../../src/failure-links.ts';
import { candidatePaths, type FailureLinkTarget } from '../../src/failure-places.ts';
import type { JobAction, JobActionsRead } from '../../src/job-events.ts';
import {
  canStop,
  jobLines,
  jobResultOf,
  jobRows,
  mergeActions,
  reviewWord,
  timelineWords,
} from '../../src/job-panel.ts';
import type { JobAsk } from '../../src/job-press.ts';
import { projectName } from '../../src/running-agents.ts';
import { resultOf, retryText, type jobOffers } from '../../src/job-page.ts';
import { FileWindow } from './file-window.ts';
import { JobChanges, type JobChangesPick } from './job-changes.ts';
import { JobPresser } from './job-press.ts';
import { followJob } from './job-stream.ts';
import { Language } from './language.ts';
import { LinkedText, type FailurePlaceOpen } from './linked-text.ts';
import { PrButtons } from './pr-buttons.ts';
import { Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';

/** F-090-T12: the job data the view shows (`GET /api/coding/jobs/<id>`, F-090-T11). */
interface JobView {
  jobId: string;
  branch: string;
  baseBranch: string;
  worktreePath: string;
  /** F-191-T19: the commit the diff describes; the Open PR card approves it. */
  head: string;
  pr: { number: number; state: string; url: string } | null;
  checks: { name: string; status: string; conclusion: string }[];
  comments: { author: string; state?: string; body: string }[];
  hidden: number;
  changedFiles: string[];
  files: string[];
  docs: { path: string; html: string }[];
}

/**
 * F-216-T03 (docs/design/F-216/job-panel-v2-1440.png): one coding job: its header, a tick per action, and tabs with the
 * actions as they happen (🧱 Bricks' action timeline), its changes, its PR (F-216-T04) and the raw output. It follows the job's own stream while it is
 * open, and adapts to its own width, so it can stand in a list, beside or inside a window. F-090-T12: the PR tab's actions
 * are each the owner's card.
 */
@Component({
  selector: 'nerv-job-panel',
  imports: [
    FileWindow,
    JobChanges,
    LinkedText,
    NgTemplateOutlet,
    BxBadge,
    BxButton,
    BxDialog,
    BxIcon,
    BxTabs,
    BxTabPanel,
    BxTimeline,
    BxTimelineDetail,
    BxTimelineTicks,
    PrButtons,
    RouterLink,
  ],
  template: `
    @let j = job();
    <div class="line">
      <h3 class="title">
        @if (icon()) {
          <span aria-hidden="true">{{ icon() }}</span>&ngsp;
        }
        @if (result() || j.external) {
          {{ name() }}
        } @else {
          <a [routerLink]="['/coding/jobs', j.jobId]">{{ name() }}</a>
        }
      </h3>
      @if (result(); as r) {
        <bx-badge class="state" [attr.data-state]="j.state" [tone]="r.tone"><bx-icon [name]="r.icon" /> {{ r.word }}</bx-badge>
      } @else {
        <bx-badge class="state" [attr.data-state]="j.state" [tone]="tone()">{{ stateWord() }}</bx-badge>
      }
      <ng-content select="[panel-pr]" />
      @if (canStop(j)) {
        <bx-button variant="secondary" size="sm" data-testid="cj-stop" [ariaLabel]="t().cjStop + ' · ' + name()" (pressed)="act('coding.stop_job', { jobId: j.worktreeJob, runId: j.jobId })">{{ t().cjStop }}</bx-button>
      }
      <!-- Its worktree is one of the terminals' folders until it is cleaned up. -->
      @if (opener.folders().has(folder())) {
        <bx-button variant="secondary" size="sm" data-testid="cj-terminal" [ariaLabel]="t().cjTerminal + ' · ' + name()" (pressed)="opener.asked.set(folder())">{{ t().cjTerminal }}</bx-button>
      }
      <!-- An agent outside NERV's runner is listed only: no output, stop or follow-up of its own. -->
      @if (!j.external && !result()) {
        <bx-button class="toggle" variant="ghost" size="sm" [expanded]="open()" [controls]="bodyId()" [ariaLabel]="(open() ? t().cjHide : t().cjShow) + ' · ' + name()" (pressed)="toggled.emit()">{{ open() ? t().cjHide : t().cjShow }}</bx-button>
      }
    </div>
    @if (j.title || j.what) {
      <p class="what">{{ j.title ?? j.what }}{{ j.pr && !result() ? ' · #' + j.pr : '' }}</p>
    }
    <p class="meta">{{ lines().who }}</p>
    @if (lines().cost) {
      <p class="meta">{{ lines().cost }}</p>
    }
    @if (actNote()) {
      <p class="meta" role="status" data-testid="cj-act-note">{{ actNote() }}</p>
    }
    @if (offers(); as o) {
      @if (o.retry || o.ask) {
        <div class="offers" data-testid="jg-offers">
          @if (o.retry) {
            <bx-button size="sm" variant="primary" data-testid="jg-retry" [disabled]="busy()" (pressed)="press({ again: j.jobId })">{{ t().jgRetry }}</bx-button>
            <span class="meta">{{ t().jgRetryWhat }}</span>
          }
          @if (o.ask) {
            <bx-button size="sm" variant="secondary" data-testid="jg-ask" [expanded]="asking()" [controls]="'cj-asking-' + j.jobId" (pressed)="ask()">{{ t().cjAskChanges }}</bx-button>
            <span class="meta">{{ t().jgAskWhat }}</span>
          }
        </div>
        @if (o.retry; as again) {
          <p class="meta">{{ t().jgRetryText }}</p>
          <pre class="out raw" role="region" tabindex="0" [attr.aria-label]="t().jgRetryText" data-testid="jg-retry-text">{{ retryText(again) }}</pre>
        }
        <div [id]="'cj-asking-' + j.jobId">
          @if (o.ask && asking()) {
            <ng-container [ngTemplateOutlet]="changes" />
          }
        </div>
      }
    }
    @if (open() && !j.external) {
      <div class="body" [id]="bodyId()">
        @if (refused()) {
          <p class="meta" role="status" data-testid="cj-refused">{{ t().jpRefused }}</p>
        }
        <ng-content />
        <bx-timeline-ticks [label]="actionsLabel()" [labels]="words()" [actions]="rows()" (picked)="reveal($event)" />
        <bx-tabs [label]="name()" [tabs]="tabs()" [(selected)]="tab">
          <ng-template bxTabPanel="actions">
            @if (gone()) {
              <p class="meta">{{ t().jpGone }}</p>
            } @else if (reason()) {
              <p class="meta" data-testid="cj-not-parsed">{{ t().jpNotParsed }}</p>
            } @else {
              @if (earlier()) {
                <p class="meta" data-testid="cj-earlier">{{ earlierText() }}</p>
              }
              @if (rows().length) {
                <bx-timeline [label]="actionsLabel()" [labels]="words()" [follow]="j.state === 'running'" [actions]="rows()">
                  <ng-template bxTimelineDetail let-row><pre class="out"><nerv-linked-text [text]="detail(row.id)" [places]="places()" (open)="openPlace($event)" /></pre></ng-template>
                </bx-timeline>
              } @else if (!refused()) {
                <p class="meta">{{ ended() ? t().jpNoActions : t().jpWaiting }}</p>
              }
            }
          </ng-template>
          <ng-template bxTabPanel="changes">
            <nerv-job-changes
              [jobId]="j.worktreeJob"
              [running]="j.state === 'running'"
              [docs]="view()?.docs ?? []"
              [files]="view()?.files ?? []"
              [prUrl]="view()?.pr?.url ?? ''"
              [hidden]="hiddenNote()"
              [pick]="pickFile()"
            />
          </ng-template>
          <ng-template bxTabPanel="pr">
            @if (j.leftover) {
              <p class="meta" data-testid="cj-leftover">{{ j.leftover }}</p>
            }
            @if (view(); as v) {
              <div data-testid="cj-view">
                <p class="pr" data-testid="cj-pr">
                  @if (v.pr) {
                    <a [href]="v.pr.url" target="_blank" rel="noopener">#{{ v.pr.number }}</a> · {{ prState(v.pr.state) }}
                  } @else {
                    {{ t().cjNoPr }}
                  }
                </p>
                @if (v.pr?.state === 'OPEN') {
                  <!-- Land, Add to train, Update, Rerun, or Send to an agent on a conflict. -->
                  <nerv-pr-buttons [repo]="j.repoId" [pr]="v.pr!.number" [about]="j.stepId ?? j.jobId" />
                }
                @if (v.checks.length) {
                  <h4>{{ t().cjChecks }}</h4>
                  <ul class="checks">
                    @for (c of v.checks; track $index) {
                      <li>{{ c.name }}: {{ checkWord(c) }}</li>
                    }
                  </ul>
                }
                @if (v.comments.length) {
                  <h4>{{ t().cjComments }}</h4>
                  @for (c of v.comments; track $index) {
                    <p class="comment"><strong>{{ c.author }}</strong>{{ c.state ? ' · ' + reviewWord(c.state) : '' }}: {{ c.body }}</p>
                  }
                }
                @if (offersJobActions(j.state)) {
                  <div class="actions" data-testid="cj-actions">
                    @if (!v.pr) {
                      <bx-button variant="secondary" size="sm" data-testid="cj-open-pr" (pressed)="openPr(v)">{{ t().cjOpenPr }}</bx-button>
                    } @else if (v.pr.state === 'OPEN') {
                      <bx-button variant="secondary" size="sm" data-testid="cj-approve" (pressed)="act('coding.approve_pr', { jobId: j.worktreeJob })">{{ t().cjApprove }}</bx-button>
                    }
                  </div>
                  @if (hiddenNote()) {
                    <p class="meta" data-testid="cj-hidden-pr">{{ hiddenNote() }}</p>
                  }
                }
              </div>
            }
            @if (offersJobActions(j.state)) {
              @if (!offers() && !j.noFolder && view()?.pr?.state !== 'MERGED') {
                <ng-container [ngTemplateOutlet]="changes" />
              }
            } @else if (!view()) {
              <p class="meta">{{ t().cjNoPr }}</p>
            }
          </ng-template>
          <ng-template bxTabPanel="raw">
            @if (reason() && !gone()) {
              <p class="meta" data-testid="cj-not-parsed">{{ t().jpNotParsed }}</p>
            }
            <pre class="out raw" role="log" tabindex="0" [attr.aria-label]="t().cjOutput + ' ' + name()" data-testid="cj-output"><nerv-linked-text [text]="text()" [places]="places()" (open)="openPlace($event)" /></pre>
            <p class="meta" role="status" data-testid="cj-live">
              @if (truncated()) {
                {{ t().cjTruncated }}
              }
              {{ ended() ? t().cjEnded : t().cjLive }}
            </p>
          </ng-template>
        </bx-tabs>
      </div>
    }
    @if (viewedFile(); as vf) {
      <bx-dialog [open]="true" [heading]="vf.heading" data-testid="fp-viewer" (closed)="viewedFile.set(null)">
        <div class="viewer-frame">
          <nerv-file-window [place]="vf.place" [path]="vf.path" />
        </div>
      </bx-dialog>
    }
    <ng-template #changes>
      <div class="changes">
        <label [for]="'cj-change-' + j.jobId">{{ t().cjChangesLabel }}</label>
        <textarea [id]="'cj-change-' + j.jobId" rows="2" data-testid="cj-change-text" #change></textarea>
        <bx-button
          variant="secondary"
          size="sm"
          data-testid="cj-ask-changes"
          [disabled]="busy()"
          (pressed)="change.value.trim() && press({ changes: { jobId: j.worktreeJob, prompt: change.value.trim() } })"
        >
          {{ offers() ? t().wcSend : t().cjAskChanges }}
        </bx-button>
      </div>
    </ng-template>
  `,
  styles: `
    :host {
      --bx-log-max-height: 360px;
      display: block;
      container-type: inline-size;
      min-width: 0;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      background: var(--panel);
    }
    .line {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .title {
      flex: 1 1 auto;
      min-width: 0;
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .title a {
      color: inherit;
      text-decoration-color: var(--muted);
      text-underline-offset: 3px;
    }
    .what {
      margin: 4px 0 0;
      font-size: 14px;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .meta {
      margin: 2px 0 0;
      font-size: 12px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .offers {
      display: grid;
      grid-template-columns: max-content 1fr;
      align-items: center;
      gap: 8px 24px;
      margin-top: 12px;
    }
    .offers .meta {
      margin: 0;
    }
    bx-timeline-ticks {
      margin-block: 8px 12px;
    }
    /* The tabs stay on one line in a narrow panel: Bricks' own spacing tokens, tighter. */
    @container (max-width: 440px) {
      /* The state and the buttons stand together under the name. */
      .title {
        flex-basis: 100%;
      }
      .offers {
        grid-template-columns: 1fr;
        justify-items: start;
        row-gap: 4px;
      }
      .offers .meta {
        margin-bottom: 8px;
      }
      .body {
        --bx-tabs-gap: 4px;
        --bx-tabs-tab-padding: 4px 8px;
      }
    }
    textarea:focus-visible,
    .out:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    .out {
      margin: 6px 0;
      padding: 8px;
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      font-size: 12px;
      line-height: 1.5;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .raw {
      max-height: 320px;
      overflow: auto;
    }
    .actions,
    .changes {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 8px;
      margin-top: 8px;
    }
    .actions:empty {
      display: none;
    }
    .changes label {
      flex-basis: 100%;
      font-size: 12px;
      color: var(--muted);
    }
    textarea {
      flex: 1 1 14rem;
      min-width: 0;
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      font: inherit;
      font-size: var(--control-font, 13px);
    }
    .pr {
      margin: 0 0 8px;
      font-size: 14px;
    }
    h4 {
      margin: 12px 0 4px;
      font-size: 13px;
      font-weight: 600;
      color: var(--muted);
    }
    .checks {
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: 13px;
    }
    .comment {
      margin: 0 0 4px;
      font-size: 13px;
      overflow-wrap: anywhere;
    }
    a {
      color: var(--accent);
    }
    .viewer-frame {
      height: min(70dvh, 520px);
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
  `,
})
export class JobPanel {
  readonly job = input.required<CodingJobSummary>();
  /** The project's icon, when it is known. */
  readonly icon = input('');
  readonly open = input(false);
  /** The time the header counts to. */
  readonly now = input.required<number>();
  /** What the job came to, on the job's own page (F-216-T10): the panel stays open there, with the page's own parts. */
  readonly result = input<ReturnType<typeof resultOf> | null>(null);
  /** F-216-T11: what the job can be asked, on its own page; its buttons stand under the header there. */
  readonly offers = input<ReturnType<typeof jobOffers> | null>(null);
  /** F-216-T15: extra summary text (such as the top result box on the job page) whose places are resolved together. */
  readonly extraText = input('');
  protected readonly retryText = retryText;
  readonly toggled = output<void>();
  /** The job's PR as GitHub has it, each time the panel read it. */
  readonly prRead = output<JobView['pr']>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly offersJobActions = offersJobActions;
  protected readonly canStop = canStop;
  protected readonly opener = inject(TerminalOpener);
  protected readonly folder = computed(() => `${this.job().repoId}/job-${this.job().worktreeJob}`);

  protected readonly name = computed(() => {
    const j = this.job();
    return `${projectName(j.repoId)} ${j.stepId ?? j.jobId}`;
  });
  protected readonly bodyId = computed(() => `cj-body-${this.job().jobId}`);
  protected readonly actionsLabel = computed(() => `${this.t().jpActionsOf} ${this.name()}`);
  protected readonly lines = computed(() => jobLines(this.job(), this.now(), this.language.lang()));
  protected readonly words = computed(() => timelineWords(this.language.lang()));
  protected readonly tone = computed(() => {
    const result = jobResultOf(this.job());
    return result === 'running' ? 'accent' : result === 'finished' ? 'ok' : result === 'failed' ? 'danger' : 'neutral';
  });
  protected readonly tabs = computed(() => [
    { id: 'actions', label: this.t().jpActions },
    { id: 'changes', label: this.t().jpChanges },
    { id: 'pr', label: this.t().cjPr },
    { id: 'raw', label: this.t().jpRaw },
  ]);
  protected readonly tab = signal('actions');

  private readonly actions = signal<readonly JobAction[]>([]);
  protected readonly earlier = signal(0);
  protected readonly reason = signal('');
  /** The actions were read once, or never kept: only the newest jobs have them. */
  protected readonly gone = computed(() => this.reason() === NOT_KEPT_REASON);
  protected readonly text = signal('');
  protected readonly truncated = signal(false);
  protected readonly ended = signal(false);
  /** The service or the network did not give the job's stream: asked again until it does. */
  protected readonly refused = signal(false);
  protected readonly view = signal<JobView | null>(null);
  protected readonly actNote = signal('');
  /** F-216-T20: the note is a refusal: it stays while the panel is hidden, until the next press. */
  private noteRefused = false;
  /** How often the panel was hidden: a taken action's answer from before that says nothing any more. */
  private hides = 0;
  /** The last press: an answer to an older one says nothing. */
  private presses = 0;
  private readonly presser = new JobPresser();
  private readonly router = inject(Router);
  /** A request is on its way. */
  protected readonly busy = signal(false);
  protected readonly asking = signal(false);
  protected readonly rows = computed(() => jobRows(this.actions(), this.language.lang()));
  protected readonly earlierText = computed(() =>
    (this.earlier() === 1 ? this.t().jpEarlierOne : this.t().jpEarlier).replace('{n}', String(this.earlier())),
  );
  /** F-216-T15: resolved failure link targets for this job's commit, shared with the job page's top summary. */
  readonly places = signal<Readonly<Record<string, FailureLinkTarget>>>({});
  protected readonly pickFile = signal<JobChangesPick | null>(null);
  protected readonly viewedFile = signal<{ place: string; path: string; heading: string } | null>(null);
  private pickSeq = 0;
  private placesKey = '';
  private placesTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly timeline = viewChild(BxTimeline);
  private stream: AbortController | null = null;
  /** Where the output goes on after a break. */
  private offset = 0;
  private readonly candidateList = computed(() => {
    if (!this.open() || this.job().external) return [];
    return candidatePaths([this.extraText(), this.text(), ...this.rows().map((r) => r.detail)]);
  });

  constructor() {
    const id = computed(() => this.job().jobId);
    const follows = computed(() => this.open() && !this.job().external);
    effect(() => {
      const jobId = id();
      const on = follows();
      untracked(() => {
        this.stream?.abort();
        clearTimeout(this.placesTimer);
        this.placesKey = '';
        this.places.set({});
        this.viewedFile.set(null);
        if (on) void this.follow(jobId);
        else {
          this.hides++;
          if (!this.noteRefused) this.actNote.set('');
        }
      });
    });
    effect(() => {
      const jobId = id();
      const paths = this.candidateList();
      const head = this.view()?.head ?? '';
      const ended = this.ended();
      const folders = this.opener.folders().size;
      untracked(() => {
        if (!paths.length) {
          this.placesKey = '';
          this.places.set({});
          return;
        }
        const key = `${jobId}\0${head}\0${ended}\0${folders > 0}\0${paths.join('\0')}`;
        if (key === this.placesKey) return;
        this.placesKey = key;
        clearTimeout(this.placesTimer);
        const run = () => void this.resolvePlaces(jobId, paths, key);
        if (ended) run();
        else this.placesTimer = setTimeout(run, 80);
      });
    });
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.placesTimer);
      this.stream?.abort();
    });
  }

  /** F-216-T15: opens a resolved failure place in Changes (modified side) or in the read-only file viewer. */
  openPlace({ place, target }: FailurePlaceOpen): void {
    if (target.kind === 'changes') {
      this.tab.set('changes');
      this.pickFile.set({ index: target.fileIndex, path: target.path, view: 'modified', seq: ++this.pickSeq });
      return;
    }
    if (this.opener.mounted()) {
      this.opener.file.set({ place: target.place, path: target.path });
      return;
    }
    const t = this.t();
    const at = (place.column !== undefined ? t.fpLineCol : t.fpLine)
      .replace('{line}', String(place.line))
      .replace('{col}', String(place.column ?? ''));
    this.viewedFile.set({ place: target.place, path: target.path, heading: `${target.path} · ${at}` });
  }

  private async resolvePlaces(jobId: string, paths: readonly string[], key: string): Promise<void> {
    try {
      const res = (await this.session.request(`coding/jobs/${encodeURIComponent(jobId)}/places`, {
        method: 'POST',
        body: JSON.stringify({ paths }),
      })) as ResolvedFailurePlaces;
      if (this.placesKey === key) this.places.set(res.places);
    } catch {
      // Unresolved places stay plain text; never leave a dead link.
    }
  }

  /** A press is on its way: its words replace the last answer. Returns what shows its own answer. */
  private pressed(words: string): (note: string, refused: boolean) => void {
    const press = ++this.presses;
    const hides = this.hides;
    this.noteRefused = false;
    this.actNote.set(words);
    return (note, refused) => {
      if (press !== this.presses || (!refused && hides !== this.hides)) return;
      this.noteRefused = refused;
      this.actNote.set(note);
    };
  }

  protected stateWord(): string {
    return resultOf({ result: jobResultOf(this.job()) }, this.language.lang()).word;
  }

  protected detail(id: string): string {
    return this.rows().find((r) => r.id === id)?.detail ?? '';
  }

  /** A tick leads to its row, on the Actions tab. */
  protected reveal(id: string): void {
    this.tab.set('actions');
    setTimeout(() => this.timeline()?.reveal(id));
  }

  /** Opens or closes the words for a change, and puts the cursor there. */
  protected ask(): void {
    this.asking.update((on) => !on);
    if (this.asking()) setTimeout(() => this.host.querySelector<HTMLElement>('.changes textarea')?.focus());
  }

  /** F-216-T11: the owner's own press: the job starts at once; its page then shows the new run. */
  protected async press(ask: JobAsk): Promise<void> {
    if (this.busy()) return;
    const t = this.t();
    this.busy.set(true);
    const answer = this.pressed(t.jgStarting);
    const done = await this.presser.send(this.session, ask, this.language.lang());
    this.busy.set(false);
    if ('started' in done) answer(t.jgStarted, false);
    else answer(`${t.jgNotStarted} ${done.why}`, true);
    if ('started' in done && this.offers()) void this.router.navigate(['/coding/jobs', done.started]);
  }

  /** F-090-T12: an action is proposed to the service; the owner's card decides it ("Waiting for you"). */
  protected async act(tool: string, args: Record<string, unknown>): Promise<void> {
    const t = this.t();
    const job = this.job();
    this.busy.set(true);
    const answer = this.pressed(t.cjActSending);
    try {
      const r = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({ request: `${tool} ${job.stepId ?? job.worktreeJob}`, tool, args, stage: 'production' }),
      })) as { outcome: string; reason?: string };
      if (r.outcome === 'approval') answer(t.cjActWaiting, false);
      else if (r.outcome === 'grant') answer(t.cjActDone, false);
      else answer(`${t.cjActRefused} ${r.reason ?? ''}`, true);
    } catch (e) {
      answer(`${t.cjActRefused} ${e instanceof Error ? e.message : ''}`, true);
    } finally {
      this.busy.set(false);
    }
  }

  /** B-565: that the diff hides secret values: said beside it and on the PR's card, so nobody approves unaware. */
  protected readonly hiddenNote = computed(() => {
    const t = this.t();
    const v = this.view();
    return v?.hidden ? (v.hidden === 1 ? t.cjHiddenOne : t.cjHidden.replace('{n}', String(v.hidden))) : '';
  });

  protected reviewWord(state: string): string {
    return reviewWord(state, this.language.lang());
  }

  protected prState(state: string): string {
    const t = this.t();
    return ({ OPEN: t.cjPrOpen, MERGED: t.cjPrMerged, CLOSED: t.cjPrClosed } as Record<string, string>)[state] ?? state;
  }

  /** GitHub's word for a check, in the owner's: passed, failed, running; another one as GitHub says it. */
  protected checkWord(c: { status: string; conclusion: string }): string {
    const t = this.t();
    if (!c.conclusion) return c.status === 'COMPLETED' ? '' : t.cjRunning;
    return (
      ({ SUCCESS: t.cjCheckPassed, FAILURE: t.cjFailed } as Record<string, string>)[c.conclusion] ??
      c.conclusion.toLowerCase()
    );
  }

  /** Open PR: the existing coding.push_pr card with the job's branch; merging stays merge-when-green. */
  protected openPr(v: JobView): void {
    const job = this.job();
    void this.act('coding.push_pr', {
      worktreePath: v.worktreePath,
      branch: v.branch,
      baseBranch: v.baseBranch,
      title: `${job.stepId ?? job.worktreeJob}: coding job ${job.worktreeJob}`,
      diffSummary: [v.changedFiles.join(', ') || 'no changed files', this.hiddenNote()].filter(Boolean).join('. '),
      head: v.head,
    });
  }

  private async readView(signal: AbortSignal): Promise<void> {
    try {
      const v = (await this.session.request(`coding/jobs/${encodeURIComponent(this.job().worktreeJob)}`)) as JobView;
      if (signal.aborted) return;
      this.view.set(v);
      this.prRead.emit(v.pr);
    } catch {
      if (!signal.aborted) this.view.set(null);
    }
  }

  /** Follows the job from the start of what the service keeps, until it ends or the panel closes. */
  private async follow(jobId: string): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    this.stream = controller;
    this.ended.set(false);
    this.refused.set(false);
    this.text.set('');
    this.offset = 0;
    this.truncated.set(false);
    this.actions.set([]);
    void this.readView(signal);
    await followJob(this.session, jobId, signal, {
      offset: () => this.offset,
      refused: (on) => this.refused.set(on),
      event: (e) => {
        if (e.event === 'output') {
          const out = e.data as OutputRead;
          this.text.update((s) => s + out.text);
          this.offset = out.offset;
          if (out.truncated) this.truncated.set(true);
        } else if (e.event === 'actions') this.onActions(e.data as JobActionsRead);
        else if (e.event === 'end') this.ended.set(true);
      },
    });
    if (signal.aborted) return;
    this.ended.set(true);
    void this.readView(signal);
  }

  private onActions(read: JobActionsRead): void {
    // A runner whose stream is not parsed opens on its raw output, and says why there are no actions.
    if (read.reason && read.reason !== NOT_KEPT_REASON && !this.reason()) this.tab.set('raw');
    this.reason.set(read.reason ?? '');
    this.earlier.set(read.earlier);
    this.actions.update((kept) => mergeActions(kept, read));
  }
}
