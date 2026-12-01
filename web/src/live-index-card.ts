import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { liveIndexAgeMinutes, type LiveIndexGraphView, type LiveIndexView } from '../../src/live-index.ts';
import { Language } from './language.ts';
import { Modules } from './modules-panel.ts';
import { Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';
import { WorkGraphView } from './work-graph.ts';
import type { WorkGraphGroupBy } from './work-graph-layout.ts';

/** The index rebuilds from git every 5 minutes; the card reads it as often, and on Refresh. */
const READ_EVERY_MS = 5 * 60_000;

/**
 * F-147 & F-160: the coordinator's live index on the dashboard: the owner's turn across every project (List view),
 * and the Workshop dependency graph in swimlanes with critical path, slack, filters, and Eva skill-tree skin
 * (`GET /api/live-index` and `GET /api/live-index/graph`).
 */
@Component({
  selector: 'nerv-live-index-card',
  imports: [Panel, WorkGraphView],
  template: `
    <nerv-panel [heading]="eva() ? t().liTitleEva : t().liTitle" headingId="dash-live-index">
      <span panel-meta class="meta">
        @if (ready(); as r) {
          {{ age() === null ? t().liNoSnapshot : t().liAge + ': ' + age() + ' ' + t().liMinutes }} ·
          <a [href]="r.screen" target="_blank" rel="noopener">{{ t().liScreen }}</a> ·
        }
        <button type="button" (click)="refresh()" [disabled]="reading() || graphReading()">{{ t().refresh }}</button>
      </span>

      <div class="view-tabs" role="tablist" [attr.aria-label]="t().liTitle">
        <button
          type="button"
          role="tab"
          class="tab-btn"
          [class.active]="tab() === 'list'"
          [attr.aria-selected]="tab() === 'list'"
          data-testid="li-tab-list"
          (click)="switchTab('list')"
        >
          {{ t().wgTabList }}
        </button>
        <button
          type="button"
          role="tab"
          class="tab-btn"
          [class.active]="tab() === 'graph'"
          [attr.aria-selected]="tab() === 'graph'"
          data-testid="li-tab-graph"
          (click)="switchTab('graph')"
        >
          {{ eva() ? t().wgTabGraphEva : t().wgTabGraph }}
        </button>
      </div>

      @if (tab() === 'list') {
        <div role="status" aria-live="polite">
          @switch (view()?.state) {
            @case (undefined) {
              <p class="meta">{{ problem() || t().liLoading }}</p>
            }
            @case ('offline') {
              <p class="warn">{{ t().liOffline }}</p>
              <p class="meta">{{ reason() }}</p>
            }
            @case ('failed') {
              <p class="warn">{{ t().liFailed }} {{ reason() }}</p>
            }
            @case ('not-set-up') {
              <p>{{ t().liNotSetUp }}</p>
              <pre><code>{{ commands() }}</code></pre>
            }
          }
        </div>
        @if (ready(); as r) {
          @if (r.unknown.length) {
            <p class="warn">
              {{ t().liUnknown }}:
              @for (u of r.unknown; track u.repo; let last = $last) {
                <strong>{{ u.repo }}</strong> ({{ u.reason }}){{ last ? '' : ', ' }}
              }
            </p>
          }
          <h3>{{ eva() ? t().liTurnEva : t().liTurn }} · {{ r.turn.length }}</h3>
          <ul class="rows">
            @for (s of r.turn; track s.key) {
              <li [attr.data-key]="s.key">
                <span class="kind">{{ kind(s.ownerKind) }}</span>
                <span class="title">{{ s.title }} <span class="repo">{{ s.repo }}</span></span>
                @if (s.url) {
                  <a [href]="s.url" target="_blank" rel="noopener"
                    >{{ t().liSource }}<span class="sr-only"> · {{ s.title }}</span></a
                  >
                }
                @if (s.blocks.length) {
                  <ul class="blocks" [attr.aria-label]="t().liUnblocks">
                    @for (b of s.blocks; track b.key) {
                      <li>
                        {{ t().liUnblocks }}: {{ b.title }} <span class="repo">{{ b.repo }}</span>{{ ' ' }}
                        @if (b.url) {
                          <a [href]="b.url" target="_blank" rel="noopener"
                            >{{ t().liSource }}<span class="sr-only"> · {{ b.title }}</span></a
                          >
                        }
                      </li>
                    }
                  </ul>
                }
              </li>
            } @empty {
              <li class="empty">{{ t().liNothing }}</li>
            }
          </ul>
        }
      } @else {
        <div role="status" aria-live="polite" data-testid="wg-status">
          @switch (graphView()?.state) {
            @case (undefined) {
              <p class="meta">{{ graphProblem() || t().wgLoading }}</p>
            }
            @case ('offline') {
              <p class="warn">{{ t().liOffline }}</p>
              <p class="meta">{{ graphReason() }}</p>
            }
            @case ('failed') {
              <p class="warn">{{ t().liFailed }} {{ graphReason() }}</p>
            }
            @case ('not-set-up') {
              <p>{{ t().liNotSetUp }}</p>
              <pre><code>{{ graphCommands() }}</code></pre>
            }
          }
        </div>
        @if (graphReady(); as gr) {
          <div class="wg-filters">
            <label class="wg-field">
              <span>{{ t().wgFilterRepo }}</span>
              <select [value]="filterRepo()" data-testid="wg-filter-repo" (change)="setFilter('repo', $event)">
                <option value="">{{ t().wgAll }}</option>
                @for (repo of gr.graph.facets.repos; track repo) {
                  <option [value]="repo">{{ repo }}</option>
                }
              </select>
            </label>
            <label class="wg-field">
              <span>{{ t().wgFilterLane }}</span>
              <select [value]="filterLane()" data-testid="wg-filter-lane" (change)="setFilter('lane', $event)">
                <option value="">{{ t().wgAll }}</option>
                @for (lane of gr.graph.facets.lanes; track lane) {
                  <option [value]="lane">{{ lane }}</option>
                }
              </select>
            </label>
            @if (gr.graph.facets.areas.length) {
              <label class="wg-field">
                <span>{{ t().wgFilterArea }}</span>
                <select [value]="filterArea()" data-testid="wg-filter-area" (change)="setFilter('area', $event)">
                  <option value="">{{ t().wgAll }}</option>
                  @for (area of gr.graph.facets.areas; track area) {
                    <option [value]="area">{{ area }}</option>
                  }
                </select>
              </label>
            }
            <label class="wg-field">
              <span>{{ t().wgFilterGoal }}</span>
              <select [value]="filterTarget()" data-testid="wg-filter-goal" (change)="setFilter('target', $event)">
                <option value="">{{ t().wgNoGoal }}</option>
                @for (n of gr.graph.nodes; track n.id) {
                  <option [value]="n.id">{{ n.id }}</option>
                }
              </select>
            </label>
          </div>

          @if (gr.graph.goal; as goal) {
            <p class="wg-goal-box" data-testid="wg-goal-summary">
              <strong>{{ t().wgGoalTime }} ({{ goal.target }}):</strong>
              {{ goal.openSteps.length }} · {{ goal.agentHours }} {{ t().wgAgentHours }} · {{ goal.ownerHours }}
              {{ t().wgOwnerHours }} · {{ t().wgCriticalPath }}: {{ goal.criticalPathHours }} {{ t().wgHours }}
              @if (goal.partial) {
                ({{ t().wgPartial }})
              }
            </p>
          }

          @if (gr.graph.problems.length) {
            <p class="warn" data-testid="wg-problems">
              {{ t().wgProblems }}:
              @for (p of gr.graph.problems; track p.kind + ':' + p.message; let last = $last) {
                <strong>{{ p.kind }}</strong> ({{ p.message }}){{ last ? '' : '; ' }}
              }
            </p>
          }

          @if (gapCount() > 0) {
            <p class="meta" data-testid="wg-gaps">
              {{ t().wgGaps }}: {{ gr.graph.gaps.recordsWithoutSteps.length }} /
              {{ gr.graph.gaps.missingEstimate.length }} / {{ gr.graph.gaps.danglingPrerequisites.length }} /
              {{ gr.graph.gaps.brokenChains.length }}
            </p>
          }

          <nerv-work-graph
            [graph]="gr.graph"
            [skin]="eva() ? 'eva-skill-tree' : 'plain'"
            [groupBy]="groupBy()"
            (groupByChange)="groupBy.set($event)"
          />
        }
      }
    </nerv-panel>
  `,
  styles: `
    h3 {
      margin: 12px 0 4px;
      font-size: 13px;
      color: var(--title);
    }
    p {
      margin: 0 0 8px;
      font-size: 14px;
    }
    .meta,
    .repo,
    .kind {
      color: var(--muted);
      font-size: 12px;
    }
    .warn {
      color: var(--warn);
    }
    a {
      color: var(--accent);
    }
    button {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      font-size: 12px;
    }
    .view-tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 10px;
    }
    .tab-btn {
      padding: 4px 10px;
      cursor: pointer;
    }
    .tab-btn.active {
      background: var(--accent);
      color: var(--brand-fg);
      border-color: var(--accent);
      font-weight: 600;
    }
    .wg-filters {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 12px;
      margin-bottom: 8px;
    }
    .wg-field {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 2px;
      font-size: 12px;
      color: var(--muted);
      min-width: 0;
    }
    .wg-field select {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 4px 8px;
      font-size: var(--control-font, 13px);
      max-width: 100%;
    }
    .wg-goal-box {
      padding: 8px 10px;
      background: var(--panel2);
      border: 1px solid var(--accent);
      border-radius: 6px;
      font-size: 13px;
    }
    a:focus-visible,
    button:focus-visible,
    select:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    pre {
      margin: 0;
      padding: 8px;
      overflow-x: auto;
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 4px;
      font-size: 12px;
    }
    .rows,
    .blocks {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .rows > li {
      display: grid;
      grid-template-columns: auto 1fr auto;
      gap: 4px 8px;
      padding: 6px 0;
      border-top: 1px solid var(--border);
      font-size: 14px;
    }
    .rows li.empty {
      display: block;
      color: var(--muted);
    }
    .title {
      overflow-wrap: anywhere;
    }
    .blocks {
      grid-column: 2 / -1;
      font-size: 13px;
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
export class LiveIndexCard {
  private readonly session = inject(Session);
  private readonly modules = inject(Modules);
  private readonly theme = inject(ThemeService);
  protected readonly t = inject(Language).t;
  protected readonly eva = computed(() => this.theme.choice().theme === 'eva');
  protected readonly tab = signal<'list' | 'graph'>('list');
  protected readonly groupBy = signal<WorkGraphGroupBy>('lane');
  protected readonly view = signal<LiveIndexView | null>(null);
  protected readonly graphView = signal<LiveIndexGraphView | null>(null);
  protected readonly filterRepo = signal('');
  protected readonly filterLane = signal('');
  protected readonly filterArea = signal('');
  protected readonly filterTarget = signal('');
  /** The service itself could not answer (the card's own request failed). */
  protected readonly problem = signal('');
  protected readonly graphProblem = signal('');
  protected readonly reading = signal(false);
  protected readonly graphReading = signal(false);
  private readonly readAt = signal(0);
  protected readonly ready = computed(() => {
    const v = this.view();
    return v?.state === 'ready' ? v : null;
  });
  protected readonly graphReady = computed(() => {
    const v = this.graphView();
    return v?.state === 'ready' ? v : null;
  });
  protected readonly gapCount = computed(() => {
    const g = this.graphReady()?.graph.gaps;
    if (!g) return 0;
    return (
      g.recordsWithoutSteps.length + g.missingEstimate.length + g.danglingPrerequisites.length + g.brokenChains.length
    );
  });
  protected readonly age = computed(() => liveIndexAgeMinutes(this.ready()?.snapshot ?? null, this.readAt()));
  protected readonly reason = computed(() => {
    const v = this.view();
    return v && 'reason' in v ? v.reason : '';
  });
  protected readonly graphReason = computed(() => {
    const v = this.graphView();
    return v && 'reason' in v ? v.reason : '';
  });
  protected readonly commands = computed(() => {
    const v = this.view();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  });
  protected readonly graphCommands = computed(() => {
    const v = this.graphView();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  });

  constructor() {
    void this.read();
    const timer = setInterval(() => void this.refresh(), READ_EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected kind(ownerKind: string): string {
    const t = this.t();
    return ownerKind === 'decision' ? t.liDecision : ownerKind === 'both' ? t.liBoth : t.liProcedure;
  }

  protected switchTab(next: 'list' | 'graph'): void {
    this.tab.set(next);
    if (next === 'graph' && !this.graphView()) void this.readGraph();
  }

  protected setFilter(kind: 'repo' | 'lane' | 'area' | 'target', ev: Event): void {
    const val = (ev.target as HTMLSelectElement).value;
    if (kind === 'repo') this.filterRepo.set(val);
    else if (kind === 'lane') this.filterLane.set(val);
    else if (kind === 'area') this.filterArea.set(val);
    else this.filterTarget.set(val);
    void this.readGraph();
  }

  protected async refresh(): Promise<void> {
    await this.read();
    if (this.tab() === 'graph') await this.readGraph();
  }

  protected async read(): Promise<void> {
    if (this.reading()) return;
    this.reading.set(true);
    try {
      const v = (await this.session.request('live-index')) as LiveIndexView;
      // F-159: turned off elsewhere (the CLI, another tab): reread the modules, so the dashboard drops this card.
      if (v.state === 'off') void this.modules.load();
      this.readAt.set(Date.now());
      this.view.set(v);
      this.problem.set('');
    } catch (e) {
      this.view.set(null);
      this.problem.set(e instanceof Error ? e.message : 'Request failed');
    } finally {
      this.reading.set(false);
    }
  }

  protected async readGraph(): Promise<void> {
    if (this.graphReading()) return;
    this.graphReading.set(true);
    try {
      const params = new URLSearchParams();
      if (this.filterRepo()) params.set('repo', this.filterRepo());
      if (this.filterLane()) params.set('lane', this.filterLane());
      if (this.filterArea()) params.set('area', this.filterArea());
      if (this.filterTarget()) params.set('target', this.filterTarget());
      const qs = params.toString() ? `?${params.toString()}` : '';
      const v = (await this.session.request(`live-index/graph${qs}`)) as LiveIndexGraphView;
      if (v.state === 'off') void this.modules.load();
      this.graphView.set(v);
      this.graphProblem.set('');
    } catch (e) {
      this.graphView.set(null);
      this.graphProblem.set(e instanceof Error ? e.message : 'Request failed');
    } finally {
      this.graphReading.set(false);
    }
  }
}
