import { Component, DestroyRef, inject, signal } from '@angular/core';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { openedJobs } from '../../src/job-panel.ts';
import { readRepoNames } from '../../src/workshop-cards.ts';
import { JobPanel } from './job-panel.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';
import { Panel } from './ui.ts';

/** The job list is reread this often; an open job streams on its own. */
const LIST_EVERY_MS = 10_000;

/**
 * F-090-T10, F-216-T03: the newest coding jobs (`GET /api/coding/jobs`), one panel each, side by side where there is
 * room: the running ones open and followed, up to three at once (a browser holds few streams), the others one press away.
 */
@Component({
  selector: 'nerv-coding-jobs-card',
  imports: [Panel, JobPanel],
  template: `
    <nerv-panel [heading]="t().cjTitle" headingId="dash-coding-jobs">
      <ul class="jobs" data-testid="cj-list">
        @for (j of jobs(); track j.jobId) {
          <li [attr.data-job]="j.jobId">
            <nerv-job-panel [job]="j" [icon]="icons().get(j.repoId) ?? ''" [now]="now()" [open]="open().includes(j.jobId)" (toggled)="toggle(j.jobId)" />
          </li>
        } @empty {
          <li class="empty">{{ t().cjNone }}</li>
        }
      </ul>
    </nerv-panel>
  `,
  styles: `
    .jobs {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 480px), 1fr));
      align-items: start;
      gap: 16px;
    }
    li {
      min-width: 0;
    }
    .empty {
      color: var(--muted);
      font-size: 12px;
    }
  `,
})
export class CodingJobsCard {
  private readonly session = inject(Session);
  protected readonly t = inject(Language).t;
  protected readonly jobs = signal<CodingJobSummary[]>([]);
  protected readonly now = signal(Date.now());
  protected readonly icons = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly open = signal<readonly string[]>([]);
  /** The jobs already shown: only a new one opens by itself. */
  private readonly seen = new Set<string>();
  private readonly asked = new Set<string>();

  constructor() {
    void this.readList();
    const timer = setInterval(() => void this.readList(), LIST_EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected toggle(jobId: string): void {
    this.open.update((open) =>
      open.includes(jobId) ? open.filter((id) => id !== jobId) : openedJobs([...open, jobId], this.jobs()),
    );
  }

  private async readList(): Promise<void> {
    try {
      const { jobs } = (await this.session.request('coding/jobs')) as { jobs: CodingJobSummary[] };
      const fresh = jobs.filter((j) => !this.seen.has(j.jobId));
      for (const j of fresh) this.seen.add(j.jobId);
      this.now.set(Date.now());
      this.jobs.set(jobs);
      this.open.update((open) => openedJobs(open, jobs, fresh));
      for (const repo of new Set(jobs.map((j) => j.repoId))) void this.readIcon(repo);
    } catch {
      /* The list keeps its last value; the next read retries. */
    }
  }

  /** The project's icon comes from the live index, once per project; without it the name alone stands. */
  private async readIcon(repo: string): Promise<void> {
    if (this.asked.has(repo)) return;
    this.asked.add(repo);
    try {
      const view = (await this.session.request(`live-index/graph?part=open&repo=${encodeURIComponent(repo)}`)) as {
        graph?: { repos?: unknown };
      };
      const icon = readRepoNames(view.graph?.repos).find((r) => r.id === repo)?.emoji;
      if (icon) this.icons.update((all) => new Map(all).set(repo, icon));
    } catch {
      /* No live index here. */
    }
  }
}
