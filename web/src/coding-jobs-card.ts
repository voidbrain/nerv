import { Component, DestroyRef, inject, signal } from '@angular/core';
import { readOutputEvents, type CodingJobSummary, type OutputRead } from '../../src/coding-job-output.ts';
import { Language } from './language.ts';
import { SW_BYPASS, Session } from './session.ts';
import { Panel } from './ui.ts';

/** The job list is reread this often; an open output streams on its own. */
const LIST_EVERY_MS = 10_000;

/**
 * F-090-T10: the newest coding jobs and their live output, read-only (`GET /api/coding/jobs`, and per job the
 * server-sent events of `GET /api/coding/jobs/<id>/output`). The service keeps the redacted, bounded output, so a
 * reload reads it again from the start and keeps following; the stream ends with the job.
 */
@Component({
  selector: 'nerv-coding-jobs-card',
  imports: [Panel],
  template: `
    <nerv-panel [heading]="t().cjTitle" headingId="dash-coding-jobs">
      <ul class="rows" data-testid="cj-list">
        @for (j of jobs(); track j.jobId) {
          <li [attr.data-job]="j.jobId">
            <div class="row">
              <span class="title">{{ j.stepId ?? j.jobId }} · {{ j.repoId }} · {{ j.agent }}{{ j.model ? ' ' + j.model : '' }}</span>
              <span class="state" [attr.data-state]="j.state">{{ stateWord(j.state) }}</span>
              <button
                type="button"
                class="toggle"
                [attr.aria-expanded]="open() === j.jobId"
                [attr.aria-controls]="'cj-out-' + j.jobId"
                (click)="toggle(j.jobId)"
              >
                {{ open() === j.jobId ? t().cjHide : t().cjShow }}<span class="sr-only"> · {{ j.stepId ?? j.jobId }}</span>
              </button>
            </div>
            @if (open() === j.jobId) {
              <pre
                class="out"
                role="log"
                tabindex="0"
                [id]="'cj-out-' + j.jobId"
                [attr.aria-label]="t().cjOutput + ' ' + (j.stepId ?? j.jobId)"
                data-testid="cj-output"
              >{{ text() }}</pre>
              <p class="meta" role="status">
                @if (truncated()) {
                  {{ t().cjTruncated }}
                }
                {{ ended() ? t().cjEnded : t().cjLive }}
              </p>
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

  constructor() {
    void this.readList();
    const timer = setInterval(() => void this.readList(), LIST_EVERY_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      this.stream?.abort();
    });
  }

  protected stateWord(state: CodingJobSummary['state']): string {
    const t = this.t();
    return state === 'running'
      ? t.cjRunning
      : state === 'completed'
        ? t.cjCompleted
        : state === 'cancelled'
          ? t.cjCancelled
          : t.cjFailed;
  }

  protected toggle(jobId: string): void {
    this.stream?.abort();
    this.stream = null;
    if (this.open() === jobId) {
      this.open.set('');
      return;
    }
    this.open.set(jobId);
    this.text.set('');
    this.truncated.set(false);
    this.ended.set(false);
    void this.follow(jobId);
  }

  private async readList(): Promise<void> {
    try {
      const r = (await this.session.request('coding/jobs')) as { jobs: CodingJobSummary[] };
      this.jobs.set(r.jobs);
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
    }
  }
}
