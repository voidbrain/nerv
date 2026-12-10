import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import {
  BxDisclosure,
  BxMeter,
  BxSelect,
  BxStepCard,
  type SelectOption,
  type StepCardItem,
} from '@voidbrain/bricks/components';
import { backlogRows, type BacklogRow } from '../../src/backlog-records.ts';
import { formatDate } from '../../src/dates.ts';
import { forecast, forecastSettings, isoDay, measuredSpeed, stepHours } from '../../src/forecast.ts';
import type { WorkGraphData } from '../../src/live-index.ts';
import { stepState, stepStateWord, stepStateWords } from '../../src/step-state.ts';
import { repoMark } from '../../src/workshop-cards.ts';
import { ForecastStore } from './forecast-store.ts';
import { Language } from './language.ts';

/**
 * F-200-T01: the Workshop's Backlog view. Pick a project and read its records in the solution order (their first placed
 * step), then by priority: each a disclosure whose line gives its ID, title, kind, priority, status, area, steps done,
 * hours left and forecast end, and which opens to its steps' meter and step cards. Done records fold at the end. Data
 * only from the index's work_graph answer (coordinator:F-033-T34).
 */
@Component({
  selector: 'nerv-backlog',
  imports: [BxDisclosure, BxMeter, BxSelect, BxStepCard, NgTemplateOutlet],
  template: `
    <section class="bl-view" data-testid="wg-backlog" [attr.aria-label]="t().wgViewBacklog">
      <div class="bl-head">
        <label for="bl-project">{{ t().blProject }}</label>
        <bx-select
          data-testid="bl-project"
          selectId="bl-project"
          [options]="projects()"
          [value]="project()"
          (valueChange)="pick.set($event)"
        />
      </div>
      <p class="bl-what">{{ t().blWhat }}</p>
      @if (open().length || done().length) {
        <ol class="bl-list">
          @for (r of open(); track r.id) {
            <li data-testid="bl-record" [attr.data-record]="r.id">
              <ng-container *ngTemplateOutlet="row; context: { $implicit: r }" />
            </li>
          }
        </ol>
        @if (done().length) {
          <div class="bl-done" data-testid="bl-done">
            <bx-disclosure [summary]="t().blDone + ' (' + done().length + ')'">
              <ol class="bl-list">
                @for (r of done(); track r.id) {
                  <li data-testid="bl-record" [attr.data-record]="r.id">
                    <ng-container *ngTemplateOutlet="row; context: { $implicit: r }" />
                  </li>
                }
              </ol>
            </bx-disclosure>
          </div>
        }
      } @else {
        <p class="bl-empty">{{ t().blEmpty }}</p>
      }
      <ng-template #row let-r>
        <bx-disclosure [summary]="line(r)">
          <bx-meter
            [label]="meterLabel(r)"
            [value]="r.stepsDone"
            [max]="r.steps || 1"
            [valueText]="stepsText(r)"
            tone="ok"
          />
          <ul class="bl-steps">
            @for (id of r.stepIds; track id) {
              @if (card(id); as item) {
                <li><bx-step-card size="row" [item]="item" (open)="stepOpen.emit($event)" /></li>
              }
            }
          </ul>
        </bx-disclosure>
      </ng-template>
    </section>
  `,
  styles: `
    .bl-view {
      display: grid;
      gap: 0.5rem;
      padding: 0.5rem;
      font-size: 0.85rem;
      color: var(--text);
      /* The Bricks parts read the Bricks tokens: map them to the workspace's, as the Timeline and the river do. */
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-control-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-on-status: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-disclosure-fg: var(--text);
    }
    .bl-head {
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .bl-what,
    .bl-empty {
      margin: 0;
      color: var(--muted);
    }
    .bl-list,
    .bl-steps {
      display: grid;
      gap: 0.25rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .bl-steps {
      margin-block-start: 0.5rem;
    }
  `,
})
export class BacklogView {
  readonly graph = input.required<WorkGraphData>();
  readonly stepOpen = output<string>();
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly store = inject(ForecastStore);
  private readonly now = Date.now();
  protected readonly pick = signal('');
  protected readonly projects = computed((): SelectOption[] => {
    const g = this.graph();
    const ids = [...new Set(g.records.map((r) => r.repo))];
    const named = g.repos.map((r) => r.id).filter((id) => ids.includes(id));
    return [...named, ...ids.filter((id) => !named.includes(id))].map((id) => {
      const r = repoMark(g.repos, id);
      return { value: id, label: r.mark === r.name ? r.name : `${r.mark} ${r.name}` };
    });
  });
  protected readonly project = computed(() => {
    const ids = this.projects().map((p) => p.value);
    return ids.includes(this.pick()) ? this.pick() : (ids[0] ?? '');
  });
  private readonly rows = computed(() => {
    const g = this.graph();
    const speed = measuredSpeed(g.nodes, this.now, this.store.queuesRan());
    const f = forecast(g.nodes, forecastSettings(speed, this.store.saved()), speed, this.now);
    return backlogRows(g.records, g.nodes, f, this.project());
  });
  protected readonly open = computed(() => this.rows().filter((r) => !r.done));
  protected readonly done = computed(() => this.rows().filter((r) => r.done));
  private readonly nodes = computed(() => new Map(this.graph().nodes.map((n) => [n.id, n])));

  protected stepsText(r: BacklogRow): string {
    return this.t().blSteps.replace('{done}', String(r.stepsDone)).replace('{total}', String(r.steps));
  }
  protected meterLabel(r: BacklogRow): string {
    return this.t().blMeter.replace('{id}', r.recordId);
  }
  private statusWord(status: string): string {
    const t = this.t();
    const words: Record<string, string> = {
      Open: t.blStatusOpen,
      Blocked: t.blStatusBlocked,
      Closed: t.blStatusClosed,
      Verified: t.blStatusVerified,
    };
    return words[status] ?? status;
  }
  protected line(r: BacklogRow): string {
    const t = this.t();
    const parts = [
      `${repoMark(this.graph().repos, r.repo).mark} ${r.recordId}`,
      r.title,
      r.kind === 'B' ? t.blKindBug : t.blKindFeature,
      ...(r.priority ? [r.priority] : []),
      this.statusWord(r.status),
      ...(r.area ? [r.area] : []),
      this.stepsText(r),
    ];
    if (!r.done) parts.push(t.blHoursLeft.replace('{h}', String(Math.round(r.hoursLeft * 10) / 10)));
    if (r.endHigh !== null) {
      const date = formatDate(isoDay(r.endHigh), this.language.lang()).short;
      parts.push(t.blEnds.replace('{date}', (r.atLeast ? t.wgAtLeast + ' ' : '') + date));
    }
    return parts.join(' · ');
  }
  protected card(id: string): StepCardItem | null {
    const n = this.nodes().get(id);
    if (!n) return null;
    const hours = stepHours(n);
    return {
      id: n.id,
      title: n.title,
      area: n.area,
      state: n.state,
      stateWord: stepStateWord(stepState(n), stepStateWords(this.t())),
      ...(hours !== null && n.state !== 'done' ? { meta: `${Math.round(hours * 10) / 10} h` } : {}),
    };
  }
}
