import { Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { reorderOutcome } from '../../src/solution-order.ts';
import type { WorkshopArea } from '../../src/workshop-areas.ts';
import {
  isStalePositionsMessage,
  laneOf,
  NOW_DIVIDER,
  positionsAfterLane,
  type Positions,
  type PositionsProposal,
  type PositionsRequest,
  type PositionsView,
} from '../../src/workshop-positions.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';
import { SortableList, type SortableItem } from './sortable-list.ts';

/** As the order draft (workshop-v2.md, "Where state lives"): a draft untouched this long is committed by itself. */
const QUIET_COMMIT_MS = 15 * 60_000;

/**
 * F-164-T26: the Workshop's arrange mode, beside the areas panel. One lane to drag: the Now pins, a line, then the
 * picked area's open steps (above the line pins a step in Now, below returns it to its place); and the area order.
 * Every drag saves a draft in NERV at once; Commit positions, or 15 quiet minutes, sends it as one coordinator PR
 * behind the Orange card. The drag rules and the contract live in src/workshop-positions.ts.
 */
@Component({
  selector: 'nerv-positions-arranger',
  imports: [SortableList],
  template: `
    <section class="arrange" data-testid="wg-arrange" [attr.aria-label]="t().wgArrange">
      <button type="button" class="toggle" [attr.aria-pressed]="open()" (click)="toggle()">
        {{ t().wgArrange }}
      </button>
      @if (open()) {
        @switch (view()?.state) {
          @case (undefined) {
            <p class="meta">{{ t().wgLoading }}</p>
          }
          @case ('failed') {
            <p class="warn">{{ t().liFailed }} {{ reason() }}</p>
          }
          @case ('ready') {
            <p class="meta">{{ t().wgArrangeHint }}</p>
            <label class="pick">
              <span>{{ t().wgArrangeArea }}</span>
              <select [value]="selected()" (change)="pickArea($event)" data-testid="wg-arrange-area">
                <option value="">{{ t().wgArrangeNoArea }}</option>
                @for (a of areas(); track a.ref) {
                  <option [value]="a.ref">{{ a.title }} · {{ a.repo }}</option>
                }
              </select>
            </label>
            <nerv-sortable-list
              data-testid="wg-arrange-lane"
              [items]="lane()"
              [label]="t().wgArrangeLane"
              (orderChange)="dragLane($event)"
            />
            <h3 class="head">{{ t().wgArrangeAreas }}</h3>
            <nerv-sortable-list
              data-testid="wg-arrange-areas"
              [items]="areaItems()"
              [label]="t().wgArrangeAreas"
              (orderChange)="dragAreas($event)"
            />
            @if (draft()) {
              <p class="meta" data-testid="wg-arrange-draft">{{ t().wgPosDraft }}</p>
              <div class="actions">
                <button type="button" [disabled]="state() === 'saving' || state() === 'waiting'" (click)="commit()">
                  {{ t().wgPosCommit }}
                </button>
                <button type="button" (click)="dropDraft()">{{ t().liOrderDrop }}</button>
              </div>
            }
            <div role="status" aria-live="polite" data-testid="wg-arrange-note">
              @switch (state()) {
                @case ('saving') {
                  <p class="meta">{{ t().liOrderSaving }}</p>
                }
                @case ('waiting') {
                  <p class="meta">{{ t().liOrderWaiting }}</p>
                }
                @case ('done') {
                  <p>
                    <a [href]="prUrl()" target="_blank" rel="noopener">{{ t().wgPosPr }}</a>
                  </p>
                }
                @case ('error') {
                  <p class="warn">{{ message() }}</p>
                }
              }
            </div>
          }
        }
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .arrange {
      display: grid;
      gap: 6px;
      min-width: 0;
    }
    /* Own tokens, not the theme's default button: Eva light gives a plain button too little contrast. */
    .toggle,
    .actions button {
      min-block-size: 44px;
      padding: 6px 12px;
      font: inherit;
      color: var(--text);
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 4px;
      cursor: pointer;
    }
    .toggle {
      justify-self: start;
    }
    .toggle:hover,
    .toggle:focus-visible,
    .actions button:hover,
    .actions button:focus-visible,
    .toggle[aria-pressed='true'] {
      border-color: var(--accent);
    }
    .actions button:disabled {
      color: var(--muted);
      cursor: default;
    }
    .head {
      margin: 0;
      font-size: 0.8rem;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .pick {
      display: grid;
      gap: 2px;
      min-width: 0;
    }
    .pick select {
      min-width: 0;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .meta {
      margin: 0;
      color: var(--muted);
      font-size: 0.85rem;
    }
    .warn {
      margin: 0;
      color: var(--warn);
      font-size: 0.85rem;
      overflow-wrap: anywhere;
    }
  `,
})
export class PositionsArranger {
  /** The work graph's nodes (titles, areas, states) and the solution's areas in order (titles). */
  readonly nodes = input<readonly WorkGraphNode[]>([]);
  readonly areas = input<readonly WorkshopArea[]>([]);
  /** The picked area ("repo:area"), or ''. */
  readonly selected = input('');
  readonly pick = output<string>();

  protected readonly t = inject(Language).t;
  private readonly session = inject(Session);
  protected readonly open = signal(false);
  protected readonly view = signal<PositionsView | null>(null);
  protected readonly draft = signal<PositionsRequest | null>(null);
  protected readonly state = signal<'idle' | 'saving' | 'waiting' | 'done' | 'error'>('idle');
  protected readonly message = signal('');
  protected readonly prUrl = signal('');
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pending: { sortieId: string; actionId: string; approvalId: string; after: number } | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.quietTimer !== null) clearTimeout(this.quietTimer);
      if (this.pollTimer !== null) clearInterval(this.pollTimer);
    });
  }

  private readonly ready = computed(() => {
    const v = this.view();
    return v?.state === 'ready' ? v : null;
  });
  private readonly positions = computed<Positions>(
    () => this.draft()?.positions ?? this.ready()?.positions ?? { now: [], areas: {} },
  );
  private readonly areaOrder = computed(() => this.draft()?.areaOrder ?? this.ready()?.areaOrder ?? []);

  protected readonly lane = computed<SortableItem[]>(() => {
    const byId = new Map(this.nodes().map((n) => [n.id, n]));
    return laneOf(this.positions(), this.nodes(), this.selected()).map((id) =>
      id === NOW_DIVIDER ? { id, label: this.t().wgNowLine } : { id, label: id, detail: byId.get(id)?.title ?? '' },
    );
  });
  protected readonly areaItems = computed<SortableItem[]>(() => {
    const titles = new Map(this.areas().map((a) => [a.ref, a.title]));
    return this.areaOrder().map((ref) => ({ id: ref, label: titles.get(ref) ?? ref, detail: ref }));
  });

  protected reason(): string {
    const v = this.view();
    return v?.state === 'failed' ? v.reason : '';
  }

  protected toggle(): void {
    this.open.update((o) => !o);
    if (this.open() && !this.view()) void this.load();
  }

  protected pickArea(ev: Event): void {
    const ref = (ev.target as HTMLSelectElement).value;
    // The card's pick toggles; an empty choice clears the current area.
    this.pick.emit(ref || this.selected());
  }

  /** Reads the positions from origin and the saved draft; a draft made on other bases is dropped (main moved on). */
  private async load(): Promise<void> {
    try {
      const view = (await this.session.request('live-index/positions')) as PositionsView;
      this.view.set(view);
      const saved = (await this.session.request('live-index/positions/draft')) as {
        draft: { request: PositionsRequest } | null;
      };
      const d = saved.draft?.request ?? null;
      if (d && view.state === 'ready' && d.positionsBase === view.positionsBase && d.areasBase === view.areasBase)
        this.draft.set(d);
      else if (d) {
        await this.session.request('live-index/positions/draft', { method: 'DELETE' });
        this.state.set('error');
        this.message.set(this.t().wgPosStale);
      }
    } catch (e) {
      this.view.set({ state: 'failed', reason: e instanceof Error ? e.message : 'Request failed' });
    }
  }

  protected dragLane(ids: readonly string[]): void {
    void this.save({ positions: positionsAfterLane(this.positions(), this.selected(), ids) });
  }

  protected dragAreas(ids: readonly string[]): void {
    void this.save({ areaOrder: [...ids] });
  }

  private async save(change: { positions?: Positions; areaOrder?: string[] }): Promise<void> {
    const v = this.ready();
    if (!v) return;
    const request: PositionsRequest = {
      positions: change.positions ?? this.positions(),
      positionsBase: v.positionsBase,
      areaOrder: change.areaOrder ?? this.areaOrder(),
      areasBase: v.areasBase,
    };
    this.draft.set(request);
    if (this.state() === 'done' || this.state() === 'error') this.state.set('idle');
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    try {
      await this.session.request('live-index/positions/draft', { method: 'PUT', body: JSON.stringify(request) });
      this.quietTimer = setTimeout(() => {
        this.quietTimer = null;
        if (this.state() === 'idle') void this.commit();
      }, QUIET_COMMIT_MS);
    } catch (e) {
      this.fail(e instanceof Error ? e.message : 'Request failed');
    }
  }

  protected async dropDraft(): Promise<void> {
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    this.draft.set(null);
    this.state.set('idle');
    await this.session.request('live-index/positions/draft', { method: 'DELETE' });
  }

  /** Checks the draft against origin, then opens the PR behind the owner's Orange card. */
  protected async commit(): Promise<void> {
    const request = this.draft();
    if (!request) return;
    if (this.quietTimer !== null) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    this.state.set('saving');
    try {
      const proposal = (await this.session.request('live-index/positions/propose', {
        method: 'POST',
        body: JSON.stringify(request),
      })) as PositionsProposal;
      if (!proposal.ok) {
        this.fail(proposal.message);
        return;
      }
      const act = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({
          request: proposal.title,
          tool: 'solution.positions_pr',
          args: request,
          stage: 'production',
        }),
      })) as {
        outcome: string;
        sortieId: string;
        actionId: string;
        approvalId?: string;
        reason?: string;
        result?: { prUrl?: string };
      };
      if (act.outcome === 'grant' && typeof act.result?.prUrl === 'string') return void this.finish(act.result.prUrl);
      if (act.outcome === 'approval' && act.approvalId) {
        this.pending = { sortieId: act.sortieId, actionId: act.actionId, approvalId: act.approvalId, after: 0 };
        this.state.set('waiting');
        this.pollTimer = setInterval(() => void this.poll(), 3000);
        return;
      }
      this.fail(act.reason ?? 'the change was refused');
    } catch (e) {
      this.fail(e instanceof Error ? e.message : 'Request failed');
    }
  }

  private async poll(): Promise<void> {
    const p = this.pending;
    if (!p) return;
    try {
      const events = (await this.session.request(`sorties/${p.sortieId}/events?after=${p.after}`)) as {
        sequence: number;
        kind: string;
        actionId: string | null;
        payload: unknown;
      }[];
      if (events.length) p.after = Math.max(...events.map((e) => e.sequence));
      const outcome = reorderOutcome(events, p.actionId, p.approvalId);
      if (outcome.state === 'done') await this.finish(outcome.prUrl);
      else if (outcome.state === 'failed') this.fail(outcome.message);
      else if (outcome.state === 'rejected') this.fail(this.t().liOrderRejected);
      else if (outcome.state === 'expired') this.fail(this.t().liOrderExpired);
    } catch {
      /* A failed poll keeps waiting; the next one retries. */
    }
  }

  private stop(): void {
    if (this.pollTimer !== null) clearInterval(this.pollTimer);
    this.pollTimer = null;
    this.pending = null;
  }

  private async finish(prUrl: string): Promise<void> {
    this.stop();
    this.prUrl.set(prUrl);
    this.state.set('done');
    this.draft.set(null);
    await this.session.request('live-index/positions/draft', { method: 'DELETE' });
  }

  private fail(message: string): void {
    this.stop();
    this.state.set('error');
    if (isStalePositionsMessage(message)) {
      this.message.set(this.t().wgPosStale);
      this.view.set(null);
      this.draft.set(null);
      void this.session.request('live-index/positions/draft', { method: 'DELETE' }).then(() => this.load());
    } else this.message.set(message);
  }
}
