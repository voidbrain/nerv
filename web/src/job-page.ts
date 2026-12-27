import { Component, DestroyRef, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BxStat } from '@voidbrain/bricks/components';
import type { CodingRun, CodingRunsPage } from '../../src/coding-job-history.ts';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { jobAbout } from '../../src/job-panel.ts';
import { jobFacts, jobOffers, prWords, resultOf } from '../../src/job-page.ts';
import { JobPanel } from './job-panel.ts';
import { Language } from './language.ts';
import { LinkedText, type FailurePlaceOpen } from './linked-text.ts';
import { MisatoChat } from './misato-chat.ts';
import { readProjectIcon } from './project-icon.ts';
import { Session } from './session.ts';
import { Panel } from './ui.ts';

const EVERY_MS = 10_000;

/**
 * F-216-T10 (docs/design/F-216/job-page-1440.png): one coding job at /coding/jobs/<id>: what it came to on top, then the
 * job panel (F-216-T03, F-216-T04) at full width. A job from before NERV kept its history says what is gone.
 */
@Component({
  selector: 'nerv-job-page',
  imports: [BxStat, JobPanel, LinkedText, Panel, RouterLink],
  template: `
    <nerv-panel [heading]="t().jgTitle" headingId="job-page">
      <p class="back"><a routerLink="/coding/jobs">{{ t().jgBack }}</a></p>
      @if (run(); as r) {
        <nerv-job-panel [job]="r" [icon]="icon()" [now]="now()" [open]="true" [result]="result()" [offers]="offers()" [extraText]="r.detail ?? ''" (prRead)="seenPr.set($event)">
          @if (r.prUrl) {
            <a panel-pr [href]="r.prUrl" target="_blank" rel="noopener" data-testid="jg-pr">PR {{ pr() }}</a>
          }
          @if (r.result !== 'running') {
            <section class="came" [attr.data-tone]="result()!.tone" [attr.aria-label]="t().jgResult" data-testid="jg-came">
              @if (r.detail) {
                <p class="detail"><nerv-linked-text [text]="r.detail" [places]="panel()?.links.places() ?? null" (open)="openPlace($event)" />{{ notPushed() ? ' ' + t().jgNotPushed : '' }}</p>
              }
              @if (r.interrupted) {
                <p>{{ t().jgInterrupted }}</p>
              }
              @if (r.older) {
                <p>{{ t().jgOlder }}</p>
              }
              <div class="facts">
                @for (f of facts(); track f.label) {
                  <div [class.swaps]="f.narrow">
                    <bx-stat [label]="f.label" [value]="f.value" [detail]="f.detail" />
                    @if (f.narrow; as n) {
                      <bx-stat class="narrow" [label]="f.label" [value]="n.value" [detail]="n.detail" />
                    }
                  </div>
                }
              </div>
            </section>
          }
        </nerv-job-panel>
      } @else {
        <p class="none" role="status">{{ state() === 'unknown' ? t().jgUnknown : state() === 'failed' ? t().jpRefused : t().jgReading }}</p>
      }
    </nerv-panel>
  `,
  styles: `
    a {
      color: var(--accent);
    }
    .back {
      margin: 0 0 12px;
      font-size: 13px;
    }
    .none {
      font-size: 13px;
    }
    .came {
      margin: 12px 0;
      padding: 12px;
      border: 1px solid var(--border);
      border-inline-start: 4px solid var(--border);
      border-radius: 6px;
      background: var(--bg);
    }
    .came[data-tone='ok'] {
      border-inline-start-color: var(--ok);
    }
    .came[data-tone='danger'] {
      border-inline-start-color: var(--danger);
    }
    .came p {
      margin: 0 0 8px;
      font-size: 13px;
      overflow-wrap: anywhere;
    }
    .came .detail {
      font-size: 14px;
      color: var(--text);
      white-space: pre-line;
    }
    .facts {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
      gap: 8px;
    }
    .facts > * {
      display: grid;
      min-width: 0;
      container-type: inline-size;
    }
    bx-stat {
      --bx-stat-radius: 6px;
      --bx-stat-padding: 8px 10px;
    }
    [panel-pr] {
      font-size: 13px;
    }
    .swaps .narrow {
      display: none;
    }
    @container (max-width: 170px) {
      .swaps bx-stat {
        display: none;
      }
      .swaps .narrow {
        display: grid;
      }
    }
  `,
})
export class JobPage {
  readonly jobId = input.required<string>();

  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly panel = viewChild(JobPanel);
  private readonly kept = signal<CodingRun | null>(null);
  /** The PR the panel found at GitHub: NERV's history does not know one that was opened by hand. */
  protected readonly seenPr = signal<{ number: number; state: string; url: string } | null>(null);
  protected readonly run = computed<CodingRun | null>(() => {
    const run = this.kept();
    const pr = this.seenPr();
    if (!run || !pr || run.pr !== undefined) return run;
    return { ...run, pr: pr.number, prUrl: pr.url, prState: pr.state.toLowerCase() as CodingRun['prState'] };
  });
  protected readonly state = signal<'reading' | 'failed' | 'unknown'>('reading');
  protected readonly now = signal(Date.now());
  protected readonly icon = signal('');
  protected readonly result = computed(() => {
    const run = this.run();
    return run && resultOf(run, this.language.lang());
  });
  protected readonly offers = computed(() => {
    const run = this.run();
    return run && jobOffers(run);
  });
  protected readonly facts = computed(() => {
    const run = this.run();
    return run ? jobFacts(run, this.language.lang(), { now: new Date(this.now()) }) : [];
  });
  protected readonly pr = computed(() => {
    const run = this.run();
    return run ? prWords(run, this.language.lang()) : '';
  });

  /** A failed job's branch never left this machine, as far as NERV knows. */
  protected readonly notPushed = computed(() => {
    const run = this.run();
    return run?.result === 'failed' && run.pr === undefined && run.pushed === false;
  });

  protected openPlace(ask: FailurePlaceOpen): void {
    this.panel()?.links.show(ask);
  }

  constructor() {
    // F-250-T01: this job is what the chat with Misato is about.
    const chat = inject(MisatoChat);
    effect(() => chat.item.set(jobAbout(this.kept())));
    queueMicrotask(() => void this.read());
    const timer = setInterval(() => void this.read(), EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async read(): Promise<void> {
    try {
      const { runs } = (await this.session.request(
        `coding/runs?run=${encodeURIComponent(this.jobId())}`,
      )) as CodingRunsPage;
      let run = runs[0];
      if (!run) return this.state.set('unknown');
      if (run.state === 'running') {
        // The tokens so far are in the list of the newest jobs only.
        const { jobs } = (await this.session.request('coding/jobs')) as { jobs: CodingJobSummary[] };
        run = { ...run, ...jobs.find((j) => j.jobId === run!.jobId && j.state === 'running') };
      }
      const first = !this.kept();
      this.now.set(Date.now());
      this.kept.set(run);
      if (first) this.icon.set(await readProjectIcon(this.session, run.repoId));
    } catch {
      // The page keeps what it has; the next read tries again.
      this.state.set('failed');
    }
  }
}
