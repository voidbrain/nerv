import {
  afterRenderEffect,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { BxBadge, BxWorkGraph, type WorkGraphEdge, type WorkGraphNode } from '@voidbrain/bricks/components';
import { sameValue } from '../../src/dashboard-view.ts';
import { sephirotTree } from '../../src/sephirot.ts';
import {
  CARD,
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
import { SephirotTree } from './sephirot-tree.ts';
import { RequestError, Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

/** How long the replay stays on each stage, as on the old page. */
const REPLAY_MS = 450;

/** Bricks' card border for each state: green, plain (the running stage has its own outline), amber, dashed. */
const CARD_STATE = { done: 'done', on: 'available', '': 'available', wait: 'blocked', skip: 'locked' } as const;

/** The width of the plain theme's map, in px. */
const MAP_WIDTH = 928;

/**
 * F-130-T07: the Sephirot: the way the sortie picked in Sorties took through the stages, from its actions
 * (GET /api/sorties/:id) and its recorded events (the live feed's trace), nothing simulated. The plain theme draws it
 * with Bricks' graph, Eva as the old page's tree (sephirot-tree.ts). With no sortie, every route is drawn. Stages,
 * routes and words in src/sortie-flow.ts.
 */
@Component({
  selector: 'nerv-sortie-flow',
  imports: [BxBadge, BxWorkGraph, Panel, SephirotTree],
  template: `
    <nerv-panel [heading]="w().title" headingId="dash-flow" id="flow">
      <span panel-meta class="meta" data-testid="fl-sortie">{{ flow()?.code }}</span>
      @if (failure()) {
        <p class="danger" role="status">{{ failure() }}</p>
      } @else if (!sortie()) {
        <p class="meta">{{ w().none }}</p>
      } @else if (!flow()) {
        <p class="meta" role="status">{{ w().reading }}</p>
      }
      @if (eva()) {
        <nerv-sephirot-tree [tree]="tree()" [routes]="routes()" [label]="w().map" [votes]="w().votes" />
      } @else {
        <bx-work-graph
          [label]="w().map"
          [labels]="graphWords()"
          [selectable]="false"
          [menu]="false"
          layoutMode="free"
          lines="under"
          [zoom]="zoom()"
          [nodes]="nodes()"
          [edges]="edges()"
          [dashedKinds]="['conditional']"
          [nodeTemplate]="stage"
        />
        @if (vote().result; as r) {
          <p class="result" data-testid="fl-result">
            <bx-badge [tone]="r.tone">{{ r.outcome }}</bx-badge>
            <span class="meta">{{ r.pattern }} · {{ r.reason }}</span>
            @for (s of vote().seats.slice(3); track s.seat) {
              <span class="meta">+ {{ s.name }}: {{ s.vote }} · {{ s.note }}</span>
            }
          </p>
        }
      }
    </nerv-panel>
    <ng-template #stage let-node>
      @if (byName().get(node.id); as s) {
        <span class="stage" [attr.data-stage]="s.id" [attr.data-state]="s.state">
          <span class="name"
            >{{ s.n }} · {{ s.name }}</span>
          @if (s.stateText) {
            <span
              ><bx-badge [tone]="s.tone">{{ s.stateText }}</bx-badge> <span class="meta">{{ s.time }}</span></span
            >
          }
          @if (s.id === 'magi' && s.state) {
            <span class="seats">
              @for (v of vote().seats.slice(0, 3); track v.seat) {
                <span [attr.data-seat]="v.seat" [attr.data-tone]="v.tone"
                  >{{ v.name }}<span class="sr-only">: {{ v.vote }}</span></span
                >
              }
            </span>
          } @else {
            <span class="meta note">{{ s.note }}</span>
          }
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
      --bx-accent: var(--border); /* a stage not reached has a plain border */
      --bx-on-accent: var(--text);
      --bx-focus-ring: var(--accent);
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
      align-content: start;
      font-size: 13px;
      scroll-margin: 60px;
    }
    .stage .meta {
      font-size: 12px;
    }
    .stage[data-state='on'] {
      outline: 2px solid var(--accent);
      outline-offset: 4px;
    }
    .name {
      font-weight: 600;
    }
    .note,
    .seats {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .seats {
      display: flex;
      gap: 8px;
      font-size: 12px;
      color: var(--muted);
    }
    .seats [data-tone='ok'] {
      color: var(--ok);
    }
    .seats [data-tone='danger'] {
      color: var(--danger);
    }
    .seats :is([data-tone='warn'], [data-tone='info']) {
      color: var(--warn);
    }
    .result {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 8px;
      margin: 8px 0 0;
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
  protected readonly eva = computed(() => this.theme.choice().theme === 'eva');
  protected readonly w = computed(() => flowWords(this.language.lang(), this.eva()));
  /** The cards say their own state: Bricks' words for a work step's stay out. */
  protected readonly graphWords = computed(() => ({
    ...this.w().graph,
    done: '',
    available: '',
    locked: '',
    blocked: '',
    unknownHours: '',
  }));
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
  /** The room for the plain map, in px: it gets a little smaller to fit, then it scrolls. */
  private readonly width = signal(MAP_WIDTH);
  protected readonly zoom = computed(() => Math.max(0.75, Math.min(1, this.width() / MAP_WIDTH)));
  private readonly stages = computed(() => flowStages(this.flow(), this.now(), this.language.lang(), false), {
    equal: sameValue,
  });
  protected readonly tree = computed(() => sephirotTree(this.flow(), this.now(), this.language.lang()), {
    equal: sameValue,
  });
  protected readonly routes = computed(() => flowRoutes(this.flow()), { equal: sameValue });
  private readonly names = computed(() => new Map(this.stages().map((s) => [s.id, s.name])));
  protected readonly byName = computed(() => new Map<string, StageCard>(this.stages().map((s) => [s.name, s])));
  protected readonly vote = computed(() => flowVote(this.flow(), this.language.lang(), false));
  private readonly votes = computed(() =>
    this.vote()
      .seats.slice(0, 3)
      .map((v) => `${v.name}: ${v.vote}`)
      .join(', '),
  );
  protected readonly nodes = computed<WorkGraphNode[]>(
    () =>
      this.stages().map((s) => ({
        // Bricks shows and reads a card's id, so it is the stage's name; the list has what follows.
        id: s.name,
        label: [s.stateText, s.time, s.note, s.id === 'magi' && s.state ? this.votes() : '']
          .filter(Boolean)
          .join(' · '),
        rank: s.n,
        remainingHours: null,
        actualHours: null,
        slack: null,
        state: CARD_STATE[s.tone === 'warn' ? 'wait' : s.state],
        critical: false,
        x: s.x,
        y: s.y,
        ...CARD,
      })),
    { equal: sameValue },
  );
  protected readonly edges = computed<WorkGraphEdge[]>(
    () =>
      this.routes().map((r) => ({
        from: this.names().get(r.from)!,
        to: this.names().get(r.to)!,
        critical: false,
        kind: r.tone === 'dim' ? 'conditional' : (r.kind ?? 'route'),
        ...(r.tone ? { tone: r.tone } : {}),
      })),
    { equal: sameValue },
  );

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const sized = new ResizeObserver(() => {
      const map = host.querySelector('bx-work-graph');
      if (map) this.width.set(map.clientWidth);
    });
    sized.observe(host);
    inject(DestroyRef).onDestroy(() => sized.disconnect());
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
    let following = true;
    const release = () => (following = false);
    const hands = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
    for (const h of hands) addEventListener(h, release, { capture: true, passive: true });
    inject(DestroyRef).onDestroy(() => hands.forEach((h) => removeEventListener(h, release, { capture: true })));
    // A sortie just picked plays its way stage by stage, once, then shows as it is; not with reduced motion.
    const ready = computed(() => this.picked() !== null && this.sortie());
    effect((stop) => {
      if (!ready()) return;
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (still) return host.scrollIntoView({ block: 'nearest' }); // into sight, as on the old page
      this.frame.set(0);
      following = true;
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
    // The replay keeps its stage in sight, in a column or map that scrolls, until the reader scrolls or presses.
    afterRenderEffect(() => {
      if (this.frame() === null || !following) return;
      const stage = host.querySelector('[data-state="on"][data-stage]');
      stage?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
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
