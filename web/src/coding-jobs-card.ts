import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { jobAbout, jobInFocus, openedJobs } from '../../src/job-panel.ts';
import { RouterLink } from '@angular/router';
import { BxCard } from '@voidbrain/bricks/components';
import { JobPanel } from './job-panel.ts';
import { Language } from './language.ts';
import { MisatoChat } from './misato-chat.ts';
import { readProjectIcon } from './project-icon.ts';
import { Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';

/** The job list is reread this often; an open job streams on its own. */
const LIST_EVERY_MS = 10_000;
const LAST_ENDED = 4;

/**
 * F-090-T10, F-216-T03: the newest coding jobs (`GET /api/coding/jobs`), one panel each, side by side where there is
 * room: the running ones open and followed, up to three at once (a browser holds few streams), the others one press away.
 */
@Component({
  selector: 'nerv-coding-jobs-card',
  imports: [BxCard, JobPanel, RouterLink],
  template: `
    <bx-card class="nerv-panel" flow [heading]="t().cjTitle" headingId="dash-coding-jobs">
      <p class="all"><a routerLink="/coding/jobs" data-testid="cj-all">{{ t().jlAll }}</a></p>
      <ul class="jobs" data-testid="cj-list">
        @for (j of shown(); track j.jobId) {
          <li [attr.data-job]="j.jobId">
            <nerv-job-panel [job]="j" [icon]="icons().get(j.repoId) ?? ''" [now]="now()" [open]="open().includes(j.jobId)" (toggled)="toggle(j.jobId)" />
          </li>
        } @empty {
          <li class="empty">{{ t().cjNone }}</li>
        }
      </ul>
    </bx-card>
  `,
  styles: `
    .all {
      margin: 0 0 12px;
      font-size: 13px;
    }
    .all a {
      color: var(--accent);
    }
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
  private readonly opener = inject(TerminalOpener);
  protected readonly t = inject(Language).t;
  protected readonly jobs = signal<CodingJobSummary[]>([]);
  /** F-216-T09: the running ones and the last few; every job is in the list at /coding/jobs. */
  protected readonly shown = computed(() => {
    const ended = this.jobs().filter((j) => j.state !== 'running');
    return this.jobs().filter((j) => j.state === 'running' || ended.indexOf(j) < LAST_ENDED);
  });
  protected readonly now = signal(Date.now());
  protected readonly icons = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly open = signal<readonly string[]>([]);
  /** The jobs that the owner opened, the last one last. */
  private readonly chosen = signal<readonly string[]>([]);
  /** The jobs already shown: only a new one opens by itself. */
  private readonly seen = new Set<string>();
  private readonly asked = new Set<string>();

  constructor() {
    // F-250-T01: the open job is what the chat with Misato is about; of several, the one the owner opened last.
    const chat = inject(MisatoChat);
    effect(() => {
      const id = jobInFocus(this.open(), this.chosen());
      chat.item.set(jobAbout(this.jobs().find((j) => j.jobId === id)));
    });
    void this.readList();
    const timer = setInterval(() => void this.readList(), LIST_EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected toggle(jobId: string): void {
    const closes = this.open().includes(jobId);
    this.chosen.update((all) => [...all.filter((id) => id !== jobId), ...(closes ? [] : [jobId])]);
    this.open.update((open) =>
      closes ? open.filter((id) => id !== jobId) : openedJobs([...open, jobId], this.jobs()),
    );
  }

  private async readList(): Promise<void> {
    try {
      const { jobs } = (await this.session.request('coding/jobs')) as { jobs: CodingJobSummary[] };
      const fresh = jobs.filter((j) => !this.seen.has(j.jobId));
      for (const j of fresh) this.seen.add(j.jobId);
      this.now.set(Date.now());
      this.jobs.set(jobs);
      this.opener.jobs.set(jobs.map((j) => j.jobId + j.state).join());
      this.opener.working.set(jobs.filter((j) => j.state === 'running').map((j) => `${j.repoId}/job-${j.jobId}`));
      this.open.update((open) => openedJobs(open, jobs, fresh));
      for (const repo of new Set(jobs.map((j) => j.repoId))) void this.readIcon(repo);
    } catch {
      /* The list keeps its last value; the next read retries. */
    }
  }

  /** Once per project. */
  private async readIcon(repo: string): Promise<void> {
    if (this.asked.has(repo)) return;
    this.asked.add(repo);
    const icon = await readProjectIcon(this.session, repo);
    if (icon) this.icons.update((all) => new Map(all).set(repo, icon));
  }
}
