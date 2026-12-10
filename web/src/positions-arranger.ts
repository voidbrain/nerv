import { repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import type { WorkGraphNode } from '../../src/live-index.ts';
import type { WorkshopArea } from '../../src/workshop-areas.ts';
import {
  laneOf,
  NOW_DIVIDER,
  positionsAfterLane,
  positionsWithoutDonePins,
  type Positions,
} from '../../src/workshop-positions.ts';
import type { AreaEditRequest } from '../../src/area-edit.ts';
import { BxDialog, BxDraftBar, BxSortableList, type SortableItem } from '@voidbrain/bricks/components';
import { Language } from './language.ts';
import { sectionOpen, setSectionOpen } from './side-sections.ts';
import { PositionsDraft } from './positions-draft.ts';

/**
 * F-164-T26: the Workshop's arrange mode, beside the areas panel. One lane to drag: the Now pins, a line, then the
 * picked area's open steps (above the line pins a step in Now, below returns it to its place); and the area order.
 * Every drag saves a draft in NERV at once; Commit positions, or 15 quiet minutes, sends it as one coordinator PR
 * behind the Orange card. The drag rules and the contract live in src/workshop-positions.ts.
 */
@Component({
  selector: 'nerv-positions-arranger',
  imports: [BxSortableList, BxDialog, BxDraftBar],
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
            <bx-sortable-list
              data-testid="wg-arrange-lane"
              [items]="lane()"
              [label]="t().wgArrangeLane"
              (orderChange)="dragLane($event)"
            />
            @if (withoutDonePins(); as cleaned) {
              <button
                type="button"
                class="done-pins"
                data-testid="wg-arrange-done-pins"
                [disabled]="busy()"
                (click)="removeDonePins(cleaned)"
              >
                {{ t().wgNowRemoveDone }} ({{ positions().now.length - cleaned.now.length }})
              </button>
            }
            <h3 class="head">{{ t().wgArrangeAreas }}</h3>
            <bx-sortable-list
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
            <bx-draft-bar
              [hasDraft]="!!draft()"
              [showActions]="!!draft()"
              [commitDisabled]="busy()"
              [idleNote]="positionsDraft.waits()"
              [state]="state()"
              [draftText]="t().wgPosDraft"
              [commitLabel]="t().wgPosCommit"
              [dropLabel]="t().liOrderDrop"
              [savingText]="t().liOrderSaving"
              [waitingText]="t().liOrderWaiting"
              [prUrls]="prUrls()"
              [prLabel]="t().wgPosPr"
              [errorText]="message()"
              draftTestId="wg-arrange-draft"
              commitTestId="wg-pos-commit"
              noteTestId="wg-arrange-note"
              (commit)="commit()"
              (dropDraft)="dropDraft()"
            />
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
    .done-pins,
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
    .toggle,
    .done-pins {
      justify-self: start;
    }
    .toggle:hover,
    .toggle:focus-visible,
    .done-pins:hover,
    .done-pins:focus-visible,
    .actions button:hover,
    .actions button:focus-visible,
    .edit-list button:hover,
    .edit-list button:focus-visible,
    [bx-dialog-actions] button:hover,
    [bx-dialog-actions] button:focus-visible,
    .toggle[aria-expanded='true'] {
      border-color: var(--accent);
    }
    .done-pins:disabled,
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
  /** F-164-T41: the positions draft, shared with the cards' move buttons. */
  protected readonly positionsDraft = inject(PositionsDraft);
  /** F-164-T42: Arrange folds, folded by default; the choice is kept on this device. */
  protected readonly open = signal(sectionOpen('arrange'));
  protected readonly view = this.positionsDraft.view;
  protected readonly draft = this.positionsDraft.draft;
  protected readonly state = this.positionsDraft.state;
  protected readonly message = this.positionsDraft.message;
  protected readonly prUrls = this.positionsDraft.prUrls;
  protected readonly positions = this.positionsDraft.positions;
  private readonly areaOrder = this.positionsDraft.areaOrder;

  constructor() {
    if (this.open()) void this.positionsDraft.load();
  }

  /** F-196-T02: an area edit or positions PR also waits while the index shown is stale. */
  protected readonly busy = computed(() => this.positionsDraft.busy() || !!this.positionsDraft.waits());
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
  /** B-284: Now without its done pins, or null when none is done; Arrange offers it as a draft. */
  protected readonly withoutDonePins = computed(() => positionsWithoutDonePins(this.positions(), this.nodes()));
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
    if (this.open() && !this.view()) void this.positionsDraft.load();
  }

  protected pickArea(ev: Event): void {
    const ref = (ev.target as HTMLSelectElement).value;
    // The card's pick toggles; an empty choice clears the current area.
    this.pick.emit(ref || this.selected());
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
    // B-284: a step that finished leaves Now on the next reorder.
    const next = positionsAfterLane(this.positions(), this.selected(), ids);
    void this.positionsDraft.save({ positions: positionsWithoutDonePins(next, this.nodes()) ?? next });
  }

  protected removeDonePins(positions: Positions): void {
    void this.positionsDraft.save({ positions });
  }

  protected confirmMove(n: WorkGraphNode): void {
    const to = this.pickedArea();
    if (to)
      void this.positionsDraft.editArea({
        repo: n.repo,
        op: { kind: 'move-step', step: n.stepId, from: n.area, to: to.id },
      });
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
    void this.positionsDraft.save({ areaOrder: [...ids] });
  }

  protected dropDraft(): Promise<void> {
    return this.positionsDraft.drop();
  }

  protected commit(): Promise<void> {
    return this.positionsDraft.commit();
  }

  protected editArea(request: AreaEditRequest): Promise<void> {
    this.pendingMove.set(null);
    return this.positionsDraft.editArea(request);
  }

  /** F-164-T43: the area whose Edit dialog is open, or null. */
  protected readonly editing = signal<WorkshopArea | null>(null);
  /** F-164-T43: the dialog closes and the edit goes on as before; its outcome shows in the note below. */
  protected editFromDialog(request: AreaEditRequest): void {
    this.editing.set(null);
    void this.editArea(request);
  }
}
