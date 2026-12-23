import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import {
  BxBadge,
  BxTimeline,
  BxTimelineItem,
  BxWorkGraph,
  type WorkGraphEdge,
  type WorkGraphNode,
} from '@voidbrain/bricks/components';
import { sameValue } from '../../src/dashboard-view.ts';
import {
  flowRoutes,
  flowStages,
  flowVote,
  flowWords,
  replayFrame,
  sortieFlow,
  type FlowDetail,
  type StageCard,
} from '../../src/sortie-flow.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { RequestError, Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

/** How long the replay stays on each stage, as on the old page. */
const REPLAY_MS = 450;

/**
 * F-130-T07: the Sephirot: the way the sortie picked in Sorties took through the stages, from its actions
 * (GET /api/sorties/:id) and its recorded events (the live feed's trace), nothing simulated. The map is Bricks' graph
 * with fixed places, the times are its timeline; the MAGI votes stand beside it. With no sortie, every route is drawn.
 * Stages, routes and words in src/sortie-flow.ts.
 */
@Component({
  selector: 'nerv-sortie-flow',
  imports: [BxBadge, BxTimeline, BxTimelineItem, BxWorkGraph, Panel],
  template: `
    <nerv-panel [heading]="w().title" headingId="dash-flow" id="flow">
      @if (failure()) {
        <p class="danger" role="status">{{ failure() }}</p>
      } @else if (!sortie()) {
        <p class="meta">{{ w().none }}</p>
      } @else if (!flow()) {
        <p class="meta" role="status">{{ w().reading }}</p>
      }
      <bx-work-graph
        [label]="w().title"
        [labels]="w().graph"
        layoutMode="fixed"
        lines="under"
        [nodes]="nodes()"
        [edges]="edges()"
        [dashedKinds]="['conditional']"
        [nodeTemplate]="stage"
      />
      @if (flow()) {
        <div class="below">
          <section [attr.aria-label]="w().votes" class="vote">
            <h3>{{ w().votes }}</h3>
            <ul>
              @for (s of vote().seats; track s.seat) {
                <li [attr.data-seat]="s.seat">
                  <span
                    ><strong>{{ s.name }}</strong> <span class="meta">{{ s.note }}</span></span
                  >
                  <bx-badge [tone]="s.tone">{{ s.vote }}</bx-badge>
                </li>
              }
            </ul>
            @if (vote().result; as r) {
              <p data-testid="fl-result">
                <bx-badge [tone]="r.tone">{{ r.outcome }}</bx-badge> <span class="meta">{{ r.pattern }} · {{ r.reason }}</span>
              </p>
            }
          </section>
          <section [attr.aria-label]="w().timeline">
            <h3>{{ w().timeline }}</h3>
            <bx-timeline [label]="w().timeline">
              @for (s of passed(); track s.id) {
                <bx-timeline-item [time]="s.time || '—'" [tone]="s.tone" [detail]="s.note" [attr.data-step]="s.id">
                  {{ s.n }}. {{ s.name }} · {{ s.stateText }}
                </bx-timeline-item>
              }
            </bx-timeline>
          </section>
        </div>
      }
    </nerv-panel>
    <ng-template #stage let-node>
      @if (byId().get(node.id); as s) {
        <span class="stage" [attr.data-stage]="s.id" [attr.data-state]="s.state">
          <span class="name"
            >{{ s.n }} · {{ s.name }}
            @if (s.sephirah) {
              <span class="meta">{{ s.sephirah }}</span>
            }
          </span>
          @if (s.stateText) {
            <span
              ><bx-badge [tone]="s.tone">{{ s.stateText }}</bx-badge> <span class="meta">{{ s.time }}</span></span
            >
          }
          <span class="meta note">{{ s.note }}</span>
        </span>
      }
    </ng-template>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    /* The Bricks pieces read the Bricks tokens: map them to the workspace's. */
    nerv-panel {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-status: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-info: var(--info);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
    }
    .meta {
      font-size: 13px;
      color: var(--muted);
    }
    .danger {
      color: var(--danger);
    }
    .stage {
      display: grid;
      gap: 2px;
      font-size: 14px;
    }
    .name {
      font-weight: 600;
    }
    .name .meta {
      font-weight: 400;
    }
    .note {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .below {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr));
      gap: 16px;
      margin-top: 12px;
      font-size: 14px;
    }
    h3 {
      margin: 0 0 6px;
      font-size: 13px;
      color: var(--muted);
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    li {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      padding: 4px 0;
      border-bottom: 1px solid var(--border);
    }
  `,
})
export class SortieFlow {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly language = inject(Language);
  private readonly theme = inject(ThemeService);
  /** The picked sortie's id, or none. */
  readonly sortie = input<string | null>(null);
  private readonly detail = signal<FlowDetail | null>(null, { equal: sameValue });
  private readonly consultant = signal(false);
  protected readonly failure = signal('');
  private readonly now = signal(Date.now());
  private readonly eva = computed(() => this.theme.choice().theme === 'eva');
  protected readonly w = computed(() => flowWords(this.language.lang(), this.eva()));
  private readonly picked = computed(
    () => {
      const detail = this.detail();
      return detail && detail.id === this.sortie() ? sortieFlow(detail, this.feed.trace(), this.consultant()) : null;
    },
    { equal: sameValue },
  );
  /** The stage the replay of a sortie just picked is at; null when none plays. */
  private readonly frame = signal<number | null>(null);
  protected readonly flow = computed(() => {
    const flow = this.picked();
    const k = this.frame();
    return (flow && k !== null && replayFrame(flow, k)) || flow;
  });
  private readonly stages = computed(() => flowStages(this.flow(), this.now(), this.language.lang(), this.eva()), {
    equal: sameValue,
  });
  protected readonly byId = computed(() => new Map<string, StageCard>(this.stages().map((s) => [s.id, s])));
  protected readonly passed = computed(() => this.stages().filter((s) => s.state && s.state !== 'skip'));
  protected readonly vote = computed(() => flowVote(this.flow(), this.language.lang(), this.eva()));
  protected readonly nodes = computed<WorkGraphNode[]>(
    () =>
      this.stages().map((s) => ({
        id: s.id,
        label: s.name,
        ariaLabel: [`${s.n}. ${s.name}`, s.stateText, s.note].filter(Boolean).join(', '),
        rank: s.n,
        remainingHours: null,
        actualHours: null,
        slack: null,
        state: s.state === 'done' ? ('done' as const) : ('available' as const),
        critical: false,
        x: s.x,
        y: s.y,
      })),
    { equal: sameValue },
  );
  protected readonly edges = computed<WorkGraphEdge[]>(
    () =>
      flowRoutes(this.flow()).map((r) => ({
        from: r.from,
        to: r.to,
        critical: false,
        kind: r.tone === 'dim' ? 'conditional' : (r.kind ?? 'route'),
        ...(r.tone ? { tone: r.tone } : {}),
      })),
    { equal: sameValue },
  );

  constructor() {
    void this.session
      .request('models')
      .then((m) => {
        const roles = (m as { models?: { roles?: { consultant?: { model?: string } | null } } } | null)?.models?.roles;
        this.consultant.set(!!roles?.consultant?.model);
      })
      .catch(() => {}); // only names the first stage of a sortie that has just begun
    effect(() => {
      const id = this.sortie();
      this.feed.sorties(); // read again when the feed changes
      untracked(() => void this.read(id));
    });
    // A sortie just picked plays its way stage by stage, once, then shows as it is; not with reduced motion.
    const ready = computed(() => this.picked() !== null && this.sortie());
    effect((stop) => {
      if (!ready() || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      this.frame.set(0);
      const play = setInterval(() => {
        const next = untracked(this.frame)! + 1;
        const flow = untracked(this.picked);
        if (flow && replayFrame(flow, next)) return this.frame.set(next);
        clearInterval(play);
        this.frame.set(null);
      }, REPLAY_MS);
      stop(() => {
        clearInterval(play);
        this.frame.set(null);
      });
    });
    // The running stage counts its time.
    effect((stop) => {
      if (this.picked()?.status !== 'active') return;
      const tick = setInterval(() => this.now.set(Date.now()), 1000);
      stop(() => clearInterval(tick));
    });
  }

  private async read(id: string | null): Promise<void> {
    if (!id) return this.failure.set('');
    try {
      const d = (await this.session.request('sorties/' + id)) as FlowDetail;
      if (id !== this.sortie()) return;
      this.detail.set(d);
      this.failure.set('');
    } catch (e) {
      if (id === this.sortie()) this.failure.set(e instanceof RequestError ? e.message : String(e));
    }
  }
}
