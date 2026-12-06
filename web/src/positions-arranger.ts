import { repoMark, type RepoName } from '../../src/workshop-cards.ts';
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
  type PositionsRequest,
  type PositionsView,
} from '../../src/workshop-positions.ts';
import type { AreaEditRequest } from '../../src/area-edit.ts';
import { BxDialog } from '@voidbrain/bricks/components';
import { Language } from './language.ts';
import { sectionOpen, setSectionOpen } from './side-sections.ts';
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
  imports: [SortableList, BxDialog],
  template: `
    <section class="arrange" data-testid="wg-arrange" [attr.aria-label]="t().wgArrange">
      <button type="button" class="toggle" [attr.aria-expanded]="open()" (click)="toggle()">
        {{ t().wgArrange }}
      </button>
      <p class="what">{{ t().wgArrangeWhat }}</p>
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
                  <option [value]="a.ref">{{ a.title }} · {{ projectName(a.repo) }}</option>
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
            @if (pendingMove(); as m) {
              <div class="confirm" role="group" [attr.aria-label]="t().wgMoveYes" data-testid="wg-move-confirm">
                <p>{{ t().wgMoveAsk.replace('{step}', m.id).replace('{area}', selected()) }}</p>
                @if (m.repo === pickedArea()?.repo) {
                  <div class="actions">
                    <button type="button" [disabled]="busy()" (click)="confirmMove(m)">{{ t().wgMoveYes }}</button>
                    <button type="button" (click)="pendingMove.set(null)">{{ t().wgMoveNo }}</button>
                  </div>
                } @else {
                  <p class="warn">{{ t().wgMoveOtherRepo }}</p>
                  <div class="actions">
                    <button type="button" (click)="pendingMove.set(null)">{{ t().wgMoveNo }}</button>
                  </div>
                }
              </div>
            }
            <h3 class="head">{{ t().wgAreaEdit }}</h3>
            <ul class="edit-list">
              @for (a of areas(); track a.ref) {
                <li>
                  <span>{{ a.title }} <span class="meta">{{ projectName(a.repo) }}</span></span>
                  <button type="button" data-testid="wg-area-edit" [attr.data-area]="a.ref" (click)="editing.set(a)">
                    {{ t().wgAreaEditOne }}<span class="sr"> {{ a.title }}</span>
                  </button>
                </li>
              }
            </ul>
            <bx-dialog
              data-testid="wg-area-dialog"
              [open]="!!editing()"
              (openChange)="$event || editing.set(null)"
              [heading]="t().wgAreaEditOne + ' · ' + (editing()?.title ?? '')"
              [dismissible]="true"
            >
              @if (editing(); as a) {
                <div class="dialog-body">
                <label class="pick">
                  <span>{{ t().wgAreaTitle }}</span>
                  <input #title [value]="a.title" data-testid="wg-area-title" />
                </label>
                <div class="actions">
                  <button
                    type="button"
                    data-testid="wg-area-rename"
                    [disabled]="busy()"
                    (click)="editFromDialog({ repo: a.repo, op: { kind: 'rename', area: a.id, title: title.value } })"
                  >
                    {{ t().wgAreaRename }}
                  </button>
                </div>
                <p class="meta">{{ t().wgAreaRemoveWords }}</p>
                <label class="pick">
                  <span>{{ t().wgAreaMoveTo }}</span>
                  <select #moveTo data-testid="wg-area-move-to">
                    <option value="">{{ t().wgAreaNone }}</option>
                    @for (o of areas(); track o.ref) {
                      @if (o.repo === a.repo && o.id !== a.id) {
                        <option [value]="o.id">{{ o.title }}</option>
                      }
                    }
                  </select>
                </label>
                <div class="actions">
                  <button
                    type="button"
                    data-testid="wg-area-remove"
                    [disabled]="busy()"
                    (click)="editFromDialog({ repo: a.repo, op: removeOp(a.id, moveTo.value) })"
                  >
                    {{ t().wgAreaRemove }}
                  </button>
                </div>
                </div>
              }
              <div bx-dialog-actions>
                <button type="button" (click)="editing.set(null)">{{ t().wgAreaClose }}</button>
              </div>
            </bx-dialog>
            <div class="add">
              <label class="pick">
                <span>{{ t().wgAreaRepo }}</span>
                <select #repo data-testid="wg-area-repo">
                  @for (r of repos(); track r) {
                    <option [value]="r">{{ r }}</option>
                  }
                </select>
              </label>
              <label class="pick">
                <span>{{ t().wgAreaId }}</span>
                <input #newId data-testid="wg-area-id" />
              </label>
              <label class="pick">
                <span>{{ t().wgAreaTitle }}</span>
                <input #newTitle data-testid="wg-area-new-title" />
              </label>
              <div class="actions">
                <button
                  type="button"
                  data-testid="wg-area-add"
                  [disabled]="busy()"
                  (click)="editArea({ repo: repo.value, op: addOp(newId.value, newTitle.value) })"
                >
                  {{ t().wgAreaAdd }}
                </button>
              </div>
            </div>
            @if (draft()) {
              <p class="meta" data-testid="wg-arrange-draft">{{ t().wgPosDraft }}</p>
              <div class="actions">
                <button type="button" data-testid="wg-pos-commit" [disabled]="busy()" (click)="commit()">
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
                  @for (url of prUrls(); track url) {
                    <p>
                      <a [href]="url" target="_blank" rel="noopener">{{ t().wgPosPr }}</a>
                    </p>
                  }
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
    .edit-list button,
    [bx-dialog-actions] button,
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
    .edit-list button:hover,
    .edit-list button:focus-visible,
    [bx-dialog-actions] button:hover,
    [bx-dialog-actions] button:focus-visible,
    .toggle[aria-expanded='true'] {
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
    .add,
    .confirm {
      display: grid;
      gap: 6px;
      min-width: 0;
    }
    .confirm {
      padding: 6px 8px;
      border: 1px solid var(--accent);
      border-radius: 4px;
    }
    .confirm p {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .pick input {
      min-width: 0;
      font: inherit;
    }
    .what {
      margin: 0;
      color: var(--muted);
      font-size: 0.85rem;
    }
    .dialog-body {
      display: grid;
      gap: 10px;
    }
    .edit-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .edit-list li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
    }
    .sr {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    bx-dialog {
      --bx-dialog-bg: var(--panel);
      --bx-dialog-fg: var(--text);
      --bx-dialog-border: var(--border);
      --bx-dialog-width: min(32rem, calc(100vw - 32px));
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
  /** F-168-T01: the projects' display names (the work graph's repos). */
  readonly projects = input<readonly RepoName[]>([]);
  protected projectName(id: string): string {
    return repoMark(this.projects(), id).name;
  }
  readonly areas = input<readonly WorkshopArea[]>([]);
  /** The picked area ("repo:area"), or ''. */
  readonly selected = input('');
  readonly pick = output<string>();

  protected readonly t = inject(Language).t;
  private readonly session = inject(Session);
  /** F-164-T42: Arrange folds, folded by default; the choice is kept on this device. */
  protected readonly open = signal(sectionOpen('arrange'));
  protected readonly view = signal<PositionsView | null>(null);
  protected readonly draft = signal<PositionsRequest | null>(null);
  protected readonly state = signal<'idle' | 'saving' | 'waiting' | 'done' | 'error'>('idle');
  protected readonly message = signal('');
  protected readonly prUrls = signal<string[]>([]);
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pending: {
    sortieId: string;
    actionId: string;
    approvalId: string;
    after: number;
    done: () => Promise<void>;
  } | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.quietTimer !== null) clearTimeout(this.quietTimer);
      if (this.pollTimer !== null) clearInterval(this.pollTimer);
    });
    if (this.open()) void this.load();
  }

  private readonly ready = computed(() => {
    const v = this.view();
    return v?.state === 'ready' ? v : null;
  });
  private readonly positions = computed<Positions>(
    () => this.draft()?.positions ?? this.ready()?.positions ?? { now: [], areas: {} },
  );
  private readonly areaOrder = computed(() => this.draft()?.areaOrder ?? this.ready()?.areaOrder ?? []);

  protected readonly busy = computed(() => this.state() === 'saving' || this.state() === 'waiting');
  /** F-164-T27: the picked area, the repositories that own areas, and a pinned step dropped into another area. */
  protected readonly pickedArea = computed(() => this.areas().find((a) => a.ref === this.selected()) ?? null);
  protected readonly repos = computed(() => [...new Set(this.areas().map((a) => a.repo))]);
  protected readonly pendingMove = signal<WorkGraphNode | null>(null);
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
    setSectionOpen('arrange', this.open());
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
    // A pin dropped below the line of another area than its own asks "move to area X?" (option B).
    const pinned = this.positions().now;
    const moved = this.selected()
      ? this.nodes().find(
          (n) =>
            ids.indexOf(n.id) > ids.indexOf(NOW_DIVIDER) &&
            pinned.includes(n.id) &&
            `${n.repo}:${n.area}` !== this.selected(),
        )
      : undefined;
    if (moved) this.pendingMove.set(moved);
    void this.save({ positions: positionsAfterLane(this.positions(), this.selected(), ids) });
  }

  protected confirmMove(n: WorkGraphNode): void {
    const to = this.pickedArea();
    if (to) void this.editArea({ repo: n.repo, op: { kind: 'move-step', step: n.stepId, from: n.area, to: to.id } });
  }

  protected removeOp(area: string, moveTo: string): AreaEditRequest['op'] {
    return moveTo ? { kind: 'remove', area, moveTo } : { kind: 'remove', area };
  }

  protected addOp(area: string, title: string): AreaEditRequest['op'] {
    const after = this.selected();
    return after
      ? { kind: 'add', area: area.trim(), title, solutionAfter: after }
      : { kind: 'add', area: area.trim(), title };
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
    await this.gate('live-index/positions/propose', request, 'solution.positions_pr', async () => {
      this.draft.set(null);
      await this.session.request('live-index/positions/draft', { method: 'DELETE' });
    });
  }

  /** F-164-T43: the area whose Edit dialog is open, or null. */
  protected readonly editing = signal<WorkshopArea | null>(null);
  /** F-164-T43: the dialog closes and the edit goes on as before; its outcome shows in the note below. */
  protected editFromDialog(request: AreaEditRequest): void {
    this.editing.set(null);
    void this.editArea(request);
  }

  /** F-164-T27: an area edit, checked by the coordinator's area-edit job, then its PRs behind the Orange card. */
  protected async editArea(request: AreaEditRequest): Promise<void> {
    this.pendingMove.set(null);
    await this.gate('live-index/areas/propose', request, 'solution.area_edit_pr', async () => {});
  }

  /** Proposes, asks for the owner's Orange card, then waits for the PR links (or the refusal) in the sortie events. */
  private async gate(propose: string, request: unknown, tool: string, done: () => Promise<void>): Promise<void> {
    this.state.set('saving');
    this.prUrls.set([]);
    try {
      const proposal = (await this.session.request(propose, { method: 'POST', body: JSON.stringify(request) })) as
        { ok: true; title: string } | { ok: false; message: string };
      if (!proposal.ok) return this.fail(proposal.message);
      const act = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({ request: proposal.title, tool, args: request, stage: 'production' }),
      })) as {
        outcome: string;
        sortieId: string;
        actionId: string;
        approvalId?: string;
        reason?: string;
        result?: unknown;
      };
      if (act.outcome === 'grant') return void this.finish(prLinks(act.result), done);
      if (act.outcome === 'approval' && act.approvalId) {
        this.pending = { sortieId: act.sortieId, actionId: act.actionId, approvalId: act.approvalId, after: 0, done };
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
      const result = (
        events.find((e) => e.actionId === p.actionId && e.kind === 'action.done')?.payload as
          { result?: unknown } | undefined
      )?.result;
      if (outcome.state === 'done') await this.finish(prLinks(result), p.done);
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

  private async finish(urls: string[], done: () => Promise<void>): Promise<void> {
    this.stop();
    this.prUrls.set(urls);
    this.state.set('done');
    await done();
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

/** The PR links an action's result names: `prUrls` (one per repository) or the single `prUrl`. */
function prLinks(result: unknown): string[] {
  const r = (result ?? {}) as { prUrl?: unknown; prUrls?: unknown };
  const urls = Array.isArray(r.prUrls) ? r.prUrls : [r.prUrl];
  return urls.filter((u): u is string => typeof u === 'string' && /^https:\/\/\S+$/.test(u));
}
