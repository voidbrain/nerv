import {
  afterRenderEffect,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ThemeService } from './theme.ts';
import type { WorkGraphData, WorkGraphNode, WorkGraphNodeState } from '../../src/live-index.ts';
import { Language } from './language.ts';
import { layoutWorkGraph } from './work-graph-layout.ts';

/**
 * F-160-T02 & F-160-T04, F-164: plain SVG dependency graph laid out by queue order (SVG edges + native focusable HTML node
 * buttons positioned on the same layout grid so axe measures exact WCAG AA contrast on every node) with critical path,
 * slack, node detail panel, and optional Eva skill-tree skin. Mirrors bricks `bx-work-graph`
 * contract and uses CSS tokens only so it swaps into `@voidbrain/bricks` cleanly when F-130-T18 lands.
 */
@Component({
  selector: 'nerv-work-graph',
  template: `
    <div class="wg-root" [attr.data-skin]="skin()">
      <div class="wg-bar">
        <span class="wg-summary">
          {{ t().wgCriticalPath }}: <strong>{{ graph().totalHours }} {{ t().wgHours }}</strong>
          @if (graph().partial) {
            ({{ t().wgPartial }})
          }
        </span>
      </div>

      @if (!graph().nodes.length) {
        <p class="wg-empty">{{ t().wgEmpty }}</p>
      } @else {
          <div class="wg-canvas-wrap" data-testid="wg-svg-wrap">
            <div
              class="wg-stage"
              role="group"
              [attr.aria-label]="t().wgTabGraph + ' (' + graph().nodes.length + ')'"
              [style.width.px]="layout().width"
              [style.height.px]="layout().height"
            >
              <canvas
                #edges
                class="wg-svg"
                aria-hidden="true"
                [attr.width]="layout().width"
                [attr.height]="layout().height"
              ></canvas>

              @for (p of layout().nodes; track p.node.id; let idx = $index) {
                <button
                  type="button"
                  class="wg-node wg-node-box"
                  [class.critical]="p.node.onCriticalPath"
                  [class.selected]="selectedId() === p.node.id"
                  [attr.data-node-id]="p.node.id"
                  [attr.data-state]="p.node.state"
                  [attr.data-critical]="p.node.onCriticalPath ? 'true' : 'false'"
                  [style.left.px]="p.x"
                  [style.top.px]="p.y"
                  [style.width.px]="p.width"
                  [style.height.px]="p.height"
                  (click)="selectNode(p.node.id)"
                  (keydown)="onNodeKey($event, idx)"
                >
                  <span class="wg-node-top">
                    @if (skin() === 'eva-skill-tree') {
                      <svg class="wg-eva-glyph" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                        @switch (p.node.state) {
                          @case ('done') {
                            <rect class="wg-glyph-frame" x="1" y="1" width="14" height="14" rx="1" />
                            <path class="wg-glyph-mark" d="M 4 8 L 7 11 L 12 5" />
                          }
                          @case ('available') {
                            <polygon class="wg-glyph-mark" points="8,1 15,8 8,15 1,8" />
                          }
                          @case ('locked') {
                            <rect class="wg-glyph-frame" x="2" y="6" width="12" height="9" rx="1" />
                            <path class="wg-glyph-mark" d="M 5 6 V 4 A 3 3 0 0 1 11 4 V 6" />
                          }
                          @case ('blocked') {
                            <polygon class="wg-glyph-frame" points="8,1 15,14 1,14" />
                            <line class="wg-glyph-mark" x1="8" y1="5" x2="8" y2="10" />
                          }
                        }
                      </svg>
                    }
                    <span class="wg-rank" [attr.aria-label]="t().wgRank + ' ' + p.rank">{{ p.rank }}</span>
                    <span class="wg-node-id">{{ p.node.id }}</span>
                  </span>
                  <span class="wg-node-title" aria-hidden="true" [attr.title]="p.node.title">{{ shortTitle(p.node.title) }}</span>
                  <span class="wg-sr">{{ p.node.title }}</span>
                  <span class="wg-node-meta">{{ nodeMeta(p.node) }}</span>
                </button>
              }
            </div>
          </div>
      }

      @if (selectedNode(); as sel) {
        <div class="wg-detail" data-testid="wg-detail">
          <div class="wg-detail-head">
            <div>
              <strong>{{ sel.id }}</strong> · <span class="wg-state-word">{{ stateWord(sel.state) }}</span>
              @if (sel.onCriticalPath) {
                · <span class="wg-crit-badge">{{ t().wgCritical }}</span>
              }
            </div>
            <button type="button" class="wg-btn" (click)="selectedId.set('')">{{ t().wgCloseDetail }}</button>
          </div>
          <p class="wg-detail-title">{{ sel.title }}</p>
          <dl class="wg-detail-dl">
            <dt>{{ t().wgFilterRepo }}</dt>
            <dd>{{ sel.repo }}</dd>
            <dt>{{ t().wgFilterLane }}</dt>
            <dd>{{ sel.lane }}</dd>
            <dt>{{ t().wgEstimate }}</dt>
            <dd>
              {{ sel.estimateMissing ? t().wgMissingEst : (sel.remainingHours ?? 0) + ' ' + t().wgHours }}
            </dd>
            @if (sel.actualHours !== null) {
              <dt>{{ t().wgActual }}</dt>
              <dd>{{ sel.actualHours }} {{ t().wgHours }}</dd>
            }
            @if (sel.slack !== null) {
              <dt>{{ t().wgSlack }}</dt>
              <dd>{{ sel.slack }} {{ t().wgHours }}</dd>
            }
            @if (sel.areas.length) {
              <dt>{{ t().wgAreas }}</dt>
              <dd>{{ sel.areas.join(', ') }}</dd>
            }
            @if (sel.dependsOn.length) {
              <dt>{{ t().wgDependsOn }}</dt>
              <dd class="wg-chips">
                @for (d of sel.dependsOn; track d) {
                  <button type="button" class="wg-chip" (click)="selectNode(d)">{{ d }}</button>
                }
              </dd>
            }
            @if (sel.unlocks.length) {
              <dt>{{ t().wgUnlocks }}</dt>
              <dd class="wg-chips">
                @for (u of sel.unlocks; track u) {
                  <button type="button" class="wg-chip" (click)="selectNode(u)">{{ u }}</button>
                }
              </dd>
            }
          </dl>
          @if (sel.source.url) {
            <p class="wg-detail-link">
              <a [href]="sel.source.url" target="_blank" rel="noopener">{{ t().liSource }} ({{ sel.source.file }})</a>
            </p>
          }
        </div>
      }
    </div>
  `,
  styles: `
    .wg-root {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
      margin-top: 8px;
    }
    .wg-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 12px;
      font-size: 12px;
    }
    .wg-group {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
    }
    .wg-bar-label,
    .wg-summary,
    .wg-empty {
      color: var(--muted);
      font-size: 12px;
    }
    .wg-btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 3px 8px;
      font-size: 12px;
      cursor: pointer;
    }
    .wg-btn.active {
      background: var(--accent);
      color: var(--brand-fg);
      border-color: var(--accent);
      font-weight: 600;
    }
    .wg-btn:focus-visible,
    .wg-row-btn:focus-visible,
    .wg-chip:focus-visible,
    .wg-node:focus-visible,
    a:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    .wg-canvas-wrap {
      position: relative;
      overflow-x: auto;
      max-width: 100%;
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 4px;
    }
    .wg-stage {
      position: relative;
    }
    .wg-svg {
      position: absolute;
      inset: 0 auto auto 0;
      z-index: 0;
      display: block;
      pointer-events: none;
    }
    .wg-node-box {
      position: absolute;
      z-index: 1;
      box-sizing: border-box;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      align-content: center;
      gap: 2px;
      padding: 6px 8px;
      text-align: left;
      background: var(--panel);
      color: var(--text);
      border: 1.5px solid var(--border);
      border-radius: 6px;
      cursor: pointer;
      transition: border-color 220ms ease, opacity 220ms ease;
    }
    .wg-node.critical {
      border-color: var(--accent);
      border-width: 2.5px;
    }
    .wg-node.selected {
      border-color: var(--accent);
      border-width: 3px;
    }
    .wg-node-top {
      display: flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }
    .wg-rank {
      flex: 0 0 auto;
      min-width: 18px;
      padding: 0 4px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--panel2);
      color: var(--text);
      font-size: 11px;
      font-weight: 700;
      text-align: center;
    }
    .wg-node-id {
      font-size: 11px;
      font-weight: 700;
      color: var(--text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .wg-node-title {
      font-size: 12px;
      color: var(--text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .wg-sr {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .wg-node-meta {
      font-size: 11px;
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* Eva skill tree skin — distinct shapes, borders, and tokens for locked / available / done / blocked. */
    .wg-root[data-skin='eva-skill-tree'] .wg-node-box {
      border-radius: 2px;
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='done'] {
      border-color: var(--ok);
      border-width: 2.5px;
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='available'] {
      border-color: var(--accent);
      border-width: 2.5px;
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='locked'] {
      border-color: var(--muted);
      border-style: dashed;
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='blocked'] {
      border-color: var(--warn);
      border-width: 2.5px;
      border-style: dotted;
    }
    .wg-eva-glyph {
      flex: 0 0 auto;
    }
    .wg-glyph-frame {
      fill: none;
      stroke: var(--text);
      stroke-width: 1.5;
    }
    .wg-glyph-mark {
      fill: none;
      stroke: var(--accent);
      stroke-width: 1.8;
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='done'] .wg-glyph-mark {
      stroke: var(--ok);
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='locked'] .wg-glyph-mark {
      stroke: var(--muted);
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='blocked'] .wg-glyph-mark {
      stroke: var(--warn);
    }
    .wg-state-word {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--panel);
      color: var(--text);
    }
    .wg-crit-badge {
      font-size: 11px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--accent);
      color: var(--brand-fg);
    }
    .wg-detail {
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--panel2);
      padding: 10px 12px;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
    }
    .wg-detail-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 13px;
    }
    .wg-detail-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .wg-detail-dl {
      margin: 0;
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: 4px 12px;
      font-size: 13px;
    }
    .wg-detail-dl dt {
      color: var(--muted);
    }
    .wg-detail-dl dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .wg-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .wg-chip {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 6px;
      font-size: 12px;
      cursor: pointer;
    }
    .wg-detail-link {
      margin: 0;
      font-size: 13px;
    }
    .wg-detail-link a {
      color: var(--accent);
    }
    @media (prefers-reduced-motion: reduce) {
      .wg-node-box {
        transition: none;
      }
    }
  `,
})
export class WorkGraphView {
  readonly graph = input.required<WorkGraphData>();
  readonly skin = input<'plain' | 'eva-skill-tree'>('plain');
  /** F-164: the queue order (node ids, rank 1 first) the cards follow. */
  readonly order = input<readonly string[]>([]);
  readonly nodeSelect = output<string>();

  protected readonly t = inject(Language).t;
  /** Cards per row: one on the phone (top to bottom), four on the Mac (left to right, then the next row). */
  private readonly narrow = signal(typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches);
  protected readonly selectedId = linkedSignal<WorkGraphData, string>({
    source: this.graph,
    computation: (g, prev) => (prev?.value && g.nodes.some((n) => n.id === prev.value) ? prev.value : ''),
  });
  protected readonly layout = computed(() =>
    layoutWorkGraph(this.graph().nodes, this.graph().edges, this.order(), this.narrow() ? 1 : 4),
  );
  protected readonly selectedNode = computed(() => this.graph().nodes.find((n) => n.id === this.selectedId()) ?? null);

  private readonly edgesCanvas = viewChild<ElementRef<HTMLCanvasElement>>('edges');
  private readonly theme = inject(ThemeService);

  constructor() {
    // Lines go on a canvas: one element under every card, so no line ever sits partly under a card's text.
    afterRenderEffect(() => {
      const layout = this.layout();
      this.theme.choice();
      const canvas = this.edgesCanvas()?.nativeElement;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      const css = getComputedStyle(canvas);
      const colour = {
        plain: css.getPropertyValue('--border').trim(),
        critical: css.getPropertyValue('--accent').trim(),
      };
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const e of layout.edges) {
        ctx.strokeStyle = ctx.fillStyle = e.critical ? colour.critical : colour.plain;
        ctx.lineWidth = e.critical ? 3 : 1.5;
        ctx.stroke(new Path2D(e.path));
        const { x, y, dx, dy } = e.tip;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - dx * 7 - dy * 4, y - dy * 7 + dx * 4);
        ctx.lineTo(x - dx * 7 + dy * 4, y - dy * 7 - dx * 4);
        ctx.fill();
      }
    });
    if (typeof matchMedia !== 'function') return;
    const media = matchMedia('(max-width: 640px)');
    const onChange = () => this.narrow.set(media.matches);
    media.addEventListener('change', onChange);
    inject(DestroyRef).onDestroy(() => media.removeEventListener('change', onChange));
  }

  protected selectNode(id: string): void {
    if (!this.graph().nodes.some((n) => n.id === id)) return;
    this.selectedId.set(id);
    this.nodeSelect.emit(id);
  }

  protected onNodeKey(ev: KeyboardEvent, idx: number): void {
    const nodes = this.layout().nodes;
    const delta =
      ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0;
    if (!delta) return;
    ev.preventDefault();
    const nextIdx = (idx + delta + nodes.length) % nodes.length;
    const nextId = nodes[nextIdx]?.node.id;
    if (!nextId) return;
    const stage = (ev.currentTarget as Element | null)?.closest('.wg-stage');
    const el = stage?.querySelector<HTMLButtonElement>(`[data-node-id="${CSS.escape(nextId)}"]`);
    el?.focus();
  }

  /** Cards sit 40 px apart in queue order: a title is cut to the card so its text never runs under the next card. */
  protected shortTitle(title: string): string {
    return title.length > 28 ? title.slice(0, 27).trimEnd() + '…' : title;
  }

  protected stateWord(state: WorkGraphNodeState): string {
    const tr = this.t();
    if (this.skin() === 'eva-skill-tree') {
      return state === 'done'
        ? tr.wgStateDoneEva
        : state === 'available'
          ? tr.wgStateAvailableEva
          : state === 'blocked'
            ? tr.wgStateBlockedEva
            : tr.wgStateLockedEva;
    }
    return state === 'done'
      ? tr.wgStateDone
      : state === 'available'
        ? tr.wgStateAvailable
        : state === 'blocked'
          ? tr.wgStateBlocked
          : tr.wgStateLocked;
  }

  protected nodeMeta(n: WorkGraphNode): string {
    const tr = this.t();
    const est =
      n.state === 'done'
        ? n.actualHours !== null
          ? `${n.actualHours}${tr.wgHours}`
          : this.stateWord('done')
        : n.estimateMissing
          ? '?'
          : `${n.remainingHours ?? 0}${tr.wgHours}`;
    const slack = n.onCriticalPath
      ? tr.wgCritical
      : n.slack !== null
        ? `+${n.slack}${tr.wgHours} ${tr.wgSlack}`
        : this.stateWord(n.state);
    return `${this.stateWord(n.state)} · ${est} · ${slack}`;
  }
}
