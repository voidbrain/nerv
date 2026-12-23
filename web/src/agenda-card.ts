import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { BxCopyBlock, BxDisclosure } from '@voidbrain/bricks/components';
import type { Agenda } from '../../src/agenda.ts';
import type { LandingTrainView } from '../../src/landing-zone.ts';
import { formatDate, type FormattedDate } from '../../src/dates.ts';
import { ownerFace, ownerKindWord } from '../../src/owner-kind.ts';
import { repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';
import { Panel } from './ui.ts';

type AgendaRead =
  | { state: 'ready'; agenda: Agenda; repos: RepoName[]; commands: string[] }
  | { state: 'not-set-up'; commands: string[] }
  | { state: 'off' }
  | { state: 'offline' | 'failed'; reason: string };

/** The agenda is reread this often, so a step that lands shows without a reload. */
const EVERY_MS = 60_000;

/**
 * F-171-T02: the agenda of the day on /full, the phone included (GET /api/agenda, F-171-T01): the owner's to-dos with
 * their text to paste, what landed today, what is in progress and what is next in each project. Each step opens in
 * the Workshop's task panel; projects are named as the index names them (icon and label).
 */
@Component({
  selector: 'nerv-agenda-card',
  imports: [BxCopyBlock, BxDisclosure, Panel, NgTemplateOutlet, RouterLink],
  template: `
    <nerv-panel [heading]="t().agTitle" headingId="dash-agenda">
      @if (read(); as r) {
        @if (r.state === 'ready') {
          <span panel-meta class="meta">
            <time [attr.datetime]="r.agenda.day" [title]="day(r.agenda.day).full"
              ><span class="bx-sr-only">{{ day(r.agenda.day).full }}</span
              ><span aria-hidden="true">{{ day(r.agenda.day).short }}</span></time
            >
          </span>
          <div class="sections">
            <section aria-labelledby="ag-todo" data-testid="ag-todo">
              <h3 id="ag-todo">{{ t().agTodo }}</h3>
              <ul class="rows">
                @for (s of r.agenda.todo; track s.id) {
                  <li [attr.data-key]="s.id">
                    <ng-container *ngTemplateOutlet="row; context: { $implicit: s }" />
                    @if (s.paste.length) {
                      <bx-disclosure class="paste" data-testid="ag-paste" [summary]="t().agPaste">
                        @for (p of s.paste; track p) {
                          <bx-copy-block [text]="p" [copyLabel]="t().pasteCopy" [copiedLabel]="t().pasteCopied" />
                        }
                      </bx-disclosure>
                    }
                  </li>
                } @empty {
                  <li class="empty">{{ t().agTodoNone }}</li>
                }
              </ul>
            </section>
            <section aria-labelledby="ag-done" data-testid="ag-done">
              <h3 id="ag-done">{{ t().agDone }}</h3>
              <ul class="rows">
                @for (s of r.agenda.done; track s.id) {
                  <li [attr.data-key]="s.id">
                    <ng-container *ngTemplateOutlet="row; context: { $implicit: s }" />
                    <span class="meta">{{ s.became === 'closed' ? t().agClosed : t().agImplemented }}</span>
                  </li>
                }
                @for (m of r.agenda.merged ?? []; track m.repo) {
                  <li [attr.data-key]="'merged-' + m.repo">
                    <span class="title">{{ repoName(m.repo) }}</span>
                    <span class="meta">{{ t().agMerged.replace('{n}', '' + m.count) }}</span>
                  </li>
                }
                @if (!r.agenda.done.length && !r.agenda.merged?.length) {
                  <li class="empty">{{ t().agDoneNone }}</li>
                }
              </ul>
              @if (r.agenda.merged === null) {
                <p class="meta">{{ t().agMergedUnknown }} @for (c of r.commands; track c) {<code>{{ c }}</code>}</p>
              }
            </section>
            <section aria-labelledby="ag-progress" data-testid="ag-progress">
              <h3 id="ag-progress">{{ t().agProgress }}</h3>
              <ul class="rows">
                @for (j of r.agenda.running; track j.jobId) {
                  <li [attr.data-key]="j.jobId">
                    @if (j.step) {
                      <a class="title" routerLink="/workshop" [queryParams]="{ step: j.step }">{{ label(j.step) }}</a>
                    } @else {
                      <span class="title">{{ repoName(j.repo) }} · {{ j.jobId }}</span>
                    }
                    <span class="meta">{{ t().agRunning.replace('{agent}', j.agent) }}</span>
                  </li>
                }
                @for (s of r.agenda.inReview; track s.id) {
                  <li [attr.data-key]="s.id">
                    <ng-container *ngTemplateOutlet="row; context: { $implicit: s }" />
                    <span class="meta">{{ t().agInPr.replace('{n}', s.prs.join(', #')) }}</span>
                  </li>
                }
                <!-- One line per train in flight; it opens the river at its Landing zone. -->
                @for (x of trains(); track x.key) {
                  <li [attr.data-key]="x.key">
                    <a class="title" data-testid="ag-train" routerLink="/workshop" [queryParams]="{ river: 'landing' }">{{
                      x.name
                    }}</a>
                    <span class="meta">{{ x.meta }}</span>
                  </li>
                }
                @if (!r.agenda.running.length && !r.agenda.inReview.length && !trains().length) {
                  <li class="empty">{{ t().agProgressNone }}</li>
                }
              </ul>
            </section>
            <section aria-labelledby="ag-next" data-testid="ag-next">
              <h3 id="ag-next">{{ t().agNext }}</h3>
              <ul class="rows">
                @for (s of r.agenda.next; track s.id) {
                  <li [attr.data-key]="s.id">
                    <ng-container *ngTemplateOutlet="row; context: { $implicit: s }" />
                  </li>
                } @empty {
                  <li class="empty">{{ t().agNextNone }}</li>
                }
              </ul>
            </section>
          </div>
        } @else if (r.state === 'not-set-up') {
          <p class="meta">{{ t().agNotSetUp }} @for (c of r.commands; track c) {<code>{{ c }}</code>}</p>
        } @else if (r.state !== 'off') {
          <p class="meta" role="status">{{ t().agUnavailable }} {{ r.reason }}</p>
        }
      } @else {
        <p class="meta" role="status">{{ t().agLoading }}</p>
      }
    </nerv-panel>
    <ng-template #row let-s>
      <a class="title" data-testid="ag-step" routerLink="/workshop" [queryParams]="{ step: s.id }">{{ label(s.id) }} · {{ s.title }}</a>
      @if (s.hours !== null) {
        <span class="meta">{{ s.hours }} h</span>
      }
      @if (kindWords(s.ownerKind); as words) {
        <span class="meta"
          ><span data-testid="owner-face" aria-hidden="true">{{ ownerFace(s.ownerKind) }}</span> {{ words }}</span
        >
      }
    </ng-template>
  `,
  styles: `
    .sections {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
      gap: 12px 20px;
    }
    h3 {
      margin: 0 0 6px;
      font-size: 0.85rem;
      color: var(--muted);
    }
    .rows {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 6px;
    }
    .rows li {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 2px 8px;
      min-width: 0;
      font-size: 13px;
    }
    .title {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    a {
      color: var(--accent);
    }
    .meta,
    .empty {
      color: var(--muted);
      font-size: 12px;
    }
    .paste {
      flex-basis: 100%;
      min-width: 0;
      font-size: 12px;
      color: var(--muted);
      --bx-disclosure-fg: var(--muted);
    }
    .paste bx-copy-block {
      margin-block-start: 4px;
    }
    code {
      font-size: 12px;
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 1px 4px;
      overflow-wrap: anywhere;
      user-select: all;
    }
  `,
})
export class AgendaCard {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly read = signal<AgendaRead | null>(null);

  constructor() {
    void this.load();
    const timer = setInterval(() => void this.load(), EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async load(): Promise<void> {
    void this.session
      .request('landing-zone')
      .then((r) => this.landing.set((r as { trains?: LandingTrainView[] }).trains ?? []))
      .catch(() => this.landing.set([]));
    try {
      const read = (await this.session.request('agenda')) as AgendaRead;
      // F-267-T03: a NERV that just started for its update has not reached the index yet: the shown agenda stays.
      if (read.state === 'ready' || !this.read() || this.session.updating() !== 'off') this.read.set(read);
    } catch (e) {
      this.read.set({ state: 'failed', reason: e instanceof Error ? e.message : '' });
    }
  }

  /** F-191-T13: the Landing zone's trains (GET /api/landing-zone); those in flight get a line in In progress. */
  private readonly landing = signal<readonly LandingTrainView[]>([]);
  protected readonly trains = computed(() => {
    const t = this.t();
    const checks = {
      passed: t.rvCheckPassed,
      running: t.rvCheckRunning,
      failed: t.rvCheckFailed,
      waiting: t.rvCheckWaiting,
    };
    return this.landing()
      .filter((x) => !x.landed)
      .map((x) => {
        const project = this.repoName(x.repo);
        // The project leads, as on the agenda's other lines: "🚦 Alpha · Train #101".
        const train = (
          x.nerv ? t.rvNervLanding : x.number === null ? t.rvLander : t.rvTrain.replace('{n}', String(x.number))
        )
          .replace('{project}', '')
          .trim();
        const name = `${project} · ${train}`;
        const merged = t.rvMergedOf
          .replace('{merged}', String(x.prs.filter((p) => p.merged).length))
          .replace('{total}', String(x.prs.length));
        return {
          key: `${x.repo}#${x.number ?? (x.nerv ? 'nerv' : 'lander')}`,
          name,
          meta: `${checks[x.checks]} · ${merged}`,
        };
      });
  });

  private repos(): RepoName[] {
    const r = this.read();
    return r?.state === 'ready' ? r.repos : [];
  }
  /** A project as the index names it: "🚦 Alpha", or its label alone. */
  protected repoName(id: string): string {
    const m = repoMark(this.repos(), id);
    return m.mark === m.name ? m.name : `${m.mark} ${m.name}`;
  }
  /** A step as its project and ID: "🚦 Alpha:F-001-T01". */
  protected label(id: string): string {
    const at = id.indexOf(':');
    return at < 0 ? id : `${this.repoName(id.slice(0, at))}:${id.slice(at + 1)}`;
  }
  /** F-178-T10: an owner step's face (🧑‍🔧 to do, 🤔 to decide), beside its words. */
  protected readonly ownerFace = ownerFace;
  protected kindWords(kind: string | null): string | null {
    return ownerKindWord(kind, this.t());
  }
  protected day(value: string): FormattedDate {
    return formatDate(value, this.language.lang());
  }
}
