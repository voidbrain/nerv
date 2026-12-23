import { Component, DestroyRef, effect, inject, signal } from '@angular/core';
import {
  offersJobActions,
  readOutputEvents,
  type CodingJobSummary,
  type OutputRead,
} from '../../src/coding-job-output.ts';
import { Language } from './language.ts';
import { MisatoChat } from './misato-chat.ts';
import { SW_BYPASS, Session } from './session.ts';
import { PrButtons } from './pr-buttons.ts';
import { TerminalOpener } from './terminal-opener.ts';
import { Panel } from './ui.ts';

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
  diff: string;
  hidden: number;
  changedFiles: string[];
  docs: { path: string; html: string }[];
}

/** The job list is reread this often; an open output streams on its own. */
const LIST_EVERY_MS = 10_000;

/**
 * F-090-T10: the newest coding jobs and their live output, read-only (`GET /api/coding/jobs`, and per job the
 * server-sent events of `GET /api/coding/jobs/<id>/output`). The service keeps the redacted, bounded output, so a
 * reload reads it again from the start and keeps following; the stream ends with the job. F-090-T12: the open job
 * also shows its PR, checks, comments, changed files, rendered docs and diff, and its actions, each the owner's card:
 * Stop while it runs; Open PR (coding.push_pr) when it has none; Approve (gh review) once its PR is open; Ask for
 * changes. F-191-T08: an open PR's buttons (Land, Add to train, Update, Rerun; Send to an agent on a conflict), each
 * the owner's card; a PR lands only through merge-when-green.
 */
@Component({
  selector: 'nerv-coding-jobs-card',
  imports: [Panel, PrButtons],
  template: `
    <nerv-panel [heading]="t().cjTitle" headingId="dash-coding-jobs">
      <ul class="rows" data-testid="cj-list">
        @for (j of jobs(); track j.jobId) {
          <li [attr.data-job]="j.jobId">
            <div class="row">
              <span class="title">{{ j.stepId ?? j.jobId }} · {{ j.repoId }} · {{ j.agent }}{{ j.model ? ' ' + j.model : '' }}{{ j.billing === 'api-credit' ? ' · ' + t().cjApiCredit : '' }}{{ j.what ? ' · ' + j.what : '' }}{{ j.pr ? ' · #' + j.pr : '' }}</span>
              <span class="state" [attr.data-state]="j.state">{{ stateWord(j.state) }}</span>
              <!-- An agent outside NERV's runner is listed only: no output, stop or follow-up of its own. -->
              @if (!j.external) {
                <button
                  type="button"
                  class="toggle"
                  [attr.aria-expanded]="open() === j.jobId"
                  [attr.aria-controls]="'cj-out-' + j.jobId"
                  (click)="toggle(j.jobId)"
                >
                  {{ open() === j.jobId ? t().cjHide : t().cjShow }}<span class="sr-only"> · {{ j.stepId ?? j.jobId }}</span>
                </button>
              }
            </div>
            <!-- Its worktree is one of the terminals' folders until it is cleaned up. -->
            @if (opener.folders().has(folderOf(j))) {
              <div class="actions">
                <button type="button" data-testid="cj-terminal" (click)="opener.asked.set(folderOf(j))">{{ t().cjTerminal }}<span class="sr-only"> · {{ j.stepId ?? j.jobId }}</span></button>
              </div>
            }
            @if (open() === j.jobId && !j.external) {
              <pre
                class="out"
                role="log"
                tabindex="0"
                [id]="'cj-out-' + j.jobId"
                [attr.aria-label]="t().cjOutput + ' ' + (j.stepId ?? j.jobId)"
                data-testid="cj-output"
              >{{ text() }}</pre>
              <p class="meta" role="status" data-testid="cj-live">
                @if (truncated()) {
                  {{ t().cjTruncated }}
                }
                {{ ended() ? t().cjEnded : t().cjLive }}
              </p>
              <!-- The job view: its PR and checks, review comments, changed files and docs; every action is a card. -->
              <div class="actions" data-testid="cj-actions">
                @if (j.state === 'running') {
                  <button type="button" data-testid="cj-stop" (click)="act('coding.stop_job', { jobId: j.worktreeJob }, j)">
                    {{ t().cjStop }}
                  </button>
                } @else if (offersJobActions(j.state) && view(); as v) {
                  @if (v.pr) {
                    @if (v.pr.state === 'OPEN') {
                      <button type="button" data-testid="cj-approve" (click)="act('coding.approve_pr', { jobId: j.worktreeJob }, j)">
                        {{ t().cjApprove }}
                      </button>
                    }
                  } @else {
                    <button type="button" data-testid="cj-open-pr" (click)="openPr(j, v)">{{ t().cjOpenPr }}</button>
                  }
                }
              </div>
              @if (offersJobActions(j.state)) {
                <div class="changes">
                  <label [for]="'cj-change-' + j.jobId">{{ t().cjChangesLabel }}</label>
                  <textarea [id]="'cj-change-' + j.jobId" rows="2" data-testid="cj-change-text" #change></textarea>
                  <button
                    type="button"
                    data-testid="cj-ask-changes"
                    (click)="change.value.trim() && act('coding.followup_job', { jobId: j.worktreeJob, prompt: change.value.trim() }, j)"
                  >
                    {{ t().cjAskChanges }}
                  </button>
                </div>
              }
              @if (actNote()) {
                <p class="meta" role="status" data-testid="cj-act-note">{{ actNote() }}</p>
              }
              @if (view(); as v) {
                <dl class="data" data-testid="cj-view">
                  <dt>{{ t().cjPr }}</dt>
                  <dd>
                    @if (v.pr) {
                      <a [href]="v.pr.url" target="_blank" rel="noopener">#{{ v.pr.number }}</a> · {{ v.pr.state }}
                      @if (v.pr.state === 'OPEN') {
                        <!-- Land, Add to train, Update, Rerun, or Send to an agent on a conflict. -->
                        <nerv-pr-buttons [repo]="j.repoId" [pr]="v.pr.number" [about]="j.stepId ?? j.jobId" />
                      }
                    } @else {
                      {{ t().cjNoPr }}
                    }
                  </dd>
                  @if (v.checks.length) {
                    <dt>{{ t().cjChecks }}</dt>
                    <dd>
                      @for (c of v.checks; track c.name) {
                        <span class="check">{{ c.name }}: {{ c.conclusion || c.status }}</span>
                      }
                    </dd>
                  }
                  @if (v.comments.length) {
                    <dt>{{ t().cjComments }}</dt>
                    <dd>
                      @for (c of v.comments; track $index) {
                        <p class="comment"><strong>{{ c.author }}</strong>{{ c.state ? ' · ' + c.state : '' }}: {{ c.body }}</p>
                      }
                    </dd>
                  }
                  <dt>{{ t().cjChanged }}</dt>
                  <dd>{{ v.changedFiles.length ? v.changedFiles.join(', ') : t().cjNoChanges }}</dd>
                </dl>
                @for (d of v.docs; track $index) {
                  <section class="doc" [attr.aria-label]="d.path">
                    <h3>{{ d.path }}</h3>
                    <div [innerHTML]="d.html"></div>
                  </section>
                }
                @if (hiddenNote(v)) {
                  <p class="meta" data-testid="cj-hidden">{{ hiddenNote(v) }}</p>
                }
                @if (v.diff) {
                  <pre class="out" tabindex="0" [attr.aria-label]="t().cjDiff">{{ v.diff }}</pre>
                }
              }
            }
          </li>
        } @empty {
          <li class="empty">{{ t().cjNone }}</li>
        }
      </ul>
    </nerv-panel>
  `,
  styles: `
    .rows {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 8px;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 10px;
      font-size: 14px;
    }
    .title {
      flex: 1 1 12rem;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .state,
    .meta,
    .empty {
      color: var(--muted);
      font-size: 12px;
    }
    .meta {
      margin: 4px 0 0;
    }
    button {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      font-size: 12px;
    }
    button:focus-visible,
    .out:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    .out {
      margin: 6px 0 0;
      max-height: 320px;
      overflow: auto;
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 8px;
      font-size: 12px;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .actions,
    .changes {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 8px;
      margin-top: 8px;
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
      font-size: 13px;
    }
    textarea:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    .data {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: 4px 10px;
      margin: 8px 0 0;
      font-size: 13px;
    }
    .data dt {
      color: var(--muted);
    }
    .data dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .check {
      margin-right: 8px;
    }
    .comment {
      margin: 0 0 4px;
    }
    a {
      color: var(--accent);
    }
    .doc h3 {
      font-size: 13px;
      margin: 8px 0 4px;
    }
    .doc ::ng-deep :is(p, ul, h1, h2, h3, h4) {
      font-size: 13px;
      color: var(--text);
      margin: 0 0 4px;
    }
    .doc ::ng-deep a {
      color: var(--accent);
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  `,
})
export class CodingJobsCard {
  private readonly session = inject(Session);
  protected readonly t = inject(Language).t;
  protected readonly jobs = signal<CodingJobSummary[]>([]);
  protected readonly open = signal('');
  protected readonly text = signal('');
  protected readonly truncated = signal(false);
  protected readonly ended = signal(false);
  private stream: AbortController | null = null;
  /** F-090-T12: the open job's data (PR, checks, comments, changes), read from the service. */
  protected readonly view = signal<JobView | null>(null);
  protected readonly actNote = signal('');
  protected readonly offersJobActions = offersJobActions;
  protected readonly opener = inject(TerminalOpener);

  constructor() {
    // F-250-T01: the open job is what the chat with Misato is about.
    const chat = inject(MisatoChat);
    effect(() => {
      const job = this.jobs().find((j) => j.jobId === this.open());
      chat.item.set(job ? (job.stepId ? `${job.repoId}:${job.stepId}` : job.jobId) : '');
    });
    void this.readList();
    const timer = setInterval(() => void this.readList(), LIST_EVERY_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      this.stream?.abort();
    });
  }

  protected folderOf(job: CodingJobSummary): string {
    return `${job.repoId}/job-${job.worktreeJob}`;
  }

  protected stateWord(state: CodingJobSummary['state']): string {
    const t = this.t();
    return state === 'running'
      ? t.cjRunning
      : state === 'completed'
        ? t.cjCompleted
        : state === 'cancelled'
          ? t.cjCancelled
          : state === 'not_started'
            ? t.cjNotStarted
            : t.cjFailed;
  }

  /** F-090-T12: an action is proposed to the service; the owner's card decides it ("Waiting for you"). */
  protected async act(tool: string, args: Record<string, unknown>, job: CodingJobSummary): Promise<void> {
    const t = this.t();
    try {
      const r = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({ request: `${tool} ${job.stepId ?? job.worktreeJob}`, tool, args, stage: 'production' }),
      })) as { outcome: string; reason?: string };
      this.actNote.set(
        r.outcome === 'approval'
          ? t.cjActWaiting
          : r.outcome === 'grant'
            ? t.cjActDone
            : `${t.cjActRefused} ${r.reason ?? ''}`,
      );
    } catch (e) {
      this.actNote.set(`${t.cjActRefused} ${e instanceof Error ? e.message : ''}`);
    }
  }

  /** B-565: that the diff hides secret values: said beside it and on the PR's card, so nobody approves unaware. */
  protected hiddenNote(v: JobView): string {
    const t = this.t();
    return v.hidden ? (v.hidden === 1 ? t.cjHiddenOne : t.cjHidden.replace('{n}', String(v.hidden))) : '';
  }

  /** Open PR: the existing coding.push_pr card with the job's branch; merging stays merge-when-green. */
  protected openPr(job: CodingJobSummary, v: JobView): void {
    void this.act(
      'coding.push_pr',
      {
        worktreePath: v.worktreePath,
        branch: v.branch,
        baseBranch: v.baseBranch,
        title: `${job.stepId ?? job.worktreeJob}: coding job ${job.worktreeJob}`,
        diffSummary: [v.changedFiles.join(', ') || 'no changed files', this.hiddenNote(v)].filter(Boolean).join('. '),
        head: v.head,
      },
      job,
    );
  }

  private async readView(jobId: string): Promise<void> {
    try {
      const v = (await this.session.request(`coding/jobs/${encodeURIComponent(jobId)}`)) as JobView;
      if (this.openJob() === jobId) this.view.set(v);
    } catch {
      this.view.set(null);
    }
  }

  private openJob(): string {
    return this.jobs().find((j) => j.jobId === this.open())?.worktreeJob ?? '';
  }

  protected toggle(jobId: string): void {
    this.stream?.abort();
    this.stream = null;
    this.view.set(null);
    this.actNote.set('');
    if (this.open() === jobId) {
      this.open.set('');
      return;
    }
    this.open.set(jobId);
    const worktreeJob = this.jobs().find((j) => j.jobId === jobId)?.worktreeJob;
    if (worktreeJob) void this.readView(worktreeJob);
    this.text.set('');
    this.truncated.set(false);
    this.ended.set(false);
    void this.follow(jobId);
  }

  private async readList(): Promise<void> {
    try {
      const r = (await this.session.request('coding/jobs')) as { jobs: CodingJobSummary[] };
      this.jobs.set(r.jobs);
      this.opener.jobs.set(r.jobs.map((j) => j.jobId + j.state).join());
    } catch {
      /* The list keeps its last value; the next read retries. */
    }
  }

  /** Follows one job's output from the start of what the service keeps, until the job ends or the row closes. */
  private async follow(jobId: string): Promise<void> {
    const controller = new AbortController();
    this.stream = controller;
    try {
      const response = await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}/output`, {
        headers: { Authorization: 'Bearer ' + this.session.token(), ...SW_BYPASS },
        signal: controller.signal,
      });
      if (!response.ok || !response.body) return;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = '';
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        const read = readOutputEvents(pending, decoder.decode(next.value, { stream: true }));
        pending = read.pending;
        for (const e of read.events) {
          if (e.event === 'output') {
            const out = e.data as OutputRead;
            this.text.update((s) => s + out.text);
            if (out.truncated) this.truncated.set(true);
          } else if (e.event === 'end') this.ended.set(true);
        }
      }
    } catch {
      /* Closed by the owner or the network; reopening the row reads it again. */
    } finally {
      if (this.stream === controller) this.stream = null;
      void this.readList();
      const job = this.jobs().find((j) => j.jobId === jobId);
      if (job && this.open() === jobId) void this.readView(job.worktreeJob);
    }
  }
}
