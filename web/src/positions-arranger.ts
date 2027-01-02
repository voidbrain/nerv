import { refLabel, repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { namedStep, type WorkshopArea } from '../../src/workshop-areas.ts';
import { laneOf, NOW_DIVIDER, positionsAfterLane } from '../../src/workshop-positions.ts';
import type { AreaEditRequest } from '../../src/area-edit.ts';
import {
  BxButton,
  BxDialog,
  BxDisclosure,
  BxDraftBar,
  BxInput,
  BxSelect,
  BxSortableList,
  type SelectOption,
  type SortableItem,
} from '@voidbrain/bricks/components';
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
  imports: [BxButton, BxDialog, BxDisclosure, BxDraftBar, BxInput, BxSelect, BxSortableList],
  template: `
    <section class="arrange" data-testid="wg-arrange" [attr.aria-label]="t().wgArrange">
      <bx-disclosure [summary]="t().wgArrange" [open]="open()" (openChange)="setOpen($event)">
      <div class="body">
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
            <div class="pick">
              <label for="wg-arrange-area-select">{{ t().wgArrangeArea }}</label>
              <bx-select
                selectId="wg-arrange-area-select"
                data-testid="wg-arrange-area"
                [options]="areaOptions()"
                [value]="selected()"
                (valueChange)="pickArea($event)"
              />
            </div>
            <bx-sortable-list
              data-testid="wg-arrange-lane"
              [items]="lane()"
              [label]="t().wgArrangeLane"
              (orderChange)="dragLane($event)"
            />
            <h3 class="head">{{ t().wgArrangeAreas }}</h3>
            <bx-sortable-list
              data-testid="wg-arrange-areas"
              [items]="areaItems()"
              [label]="t().wgArrangeAreas"
              (orderChange)="dragAreas($event)"
            />
            @if (pendingMove(); as m) {
              <div class="confirm" role="group" [attr.aria-label]="t().wgMoveYes" data-testid="wg-move-confirm">
                <p>{{ moveAsk(m) }}</p>
                @if (m.repo === pickedArea()?.repo) {
                  <div class="actions">
                    <bx-button size="lg" [disabled]="busy()" (pressed)="confirmMove(m)">{{ t().wgMoveYes }}</bx-button>
                    <bx-button size="lg" (pressed)="pendingMove.set(null)">{{ t().wgMoveNo }}</bx-button>
                  </div>
                } @else {
                  <p class="warn">{{ t().wgMoveOtherRepo }}</p>
                  <div class="actions">
                    <bx-button size="lg" (pressed)="pendingMove.set(null)">{{ t().wgMoveNo }}</bx-button>
                  </div>
                }
              </div>
            }
            <h3 class="head">{{ t().wgAreaEdit }}</h3>
            <ul class="edit-list">
              @for (a of areas(); track a.ref) {
                <li>
                  <span>{{ a.title }} <span class="meta">{{ projectName(a.repo) }}</span></span>
                  <bx-button size="lg" data-testid="wg-area-edit" [attr.data-area]="a.ref" (pressed)="edit(a)">
                    {{ t().wgAreaEditOne }}<span class="sr"> {{ a.title }}</span>
                  </bx-button>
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
                <div class="pick">
                  <label for="wg-area-title-input">{{ t().wgAreaTitle }}</label>
                  <bx-input inputId="wg-area-title-input" data-testid="wg-area-title" [(value)]="editTitle" />
                </div>
                <div class="actions">
                  <bx-button size="lg"
                    data-testid="wg-area-rename"
                    [disabled]="busy()"
                    (pressed)="editFromDialog({ repo: a.repo, op: { kind: 'rename', area: a.id, title: editTitle() } })"
                  >
                    {{ t().wgAreaRename }}
                  </bx-button>
                </div>
                <p class="meta">{{ t().wgAreaRemoveWords }}</p>
                <div class="pick">
                  <label for="wg-area-move-to-select">{{ t().wgAreaMoveTo }}</label>
                  <bx-select
                    selectId="wg-area-move-to-select"
                    data-testid="wg-area-move-to"
                    [options]="moveToOptions()"
                    [(value)]="moveTo"
                  />
                </div>
                <div class="actions">
                  <bx-button size="lg"
                    data-testid="wg-area-remove"
                    [disabled]="busy()"
                    (pressed)="editFromDialog({ repo: a.repo, op: removeOp(a.id, moveTo()) })"
                  >
                    {{ t().wgAreaRemove }}
                  </bx-button>
                </div>
                </div>
              }
              <div bx-dialog-actions>
                <bx-button size="lg" (pressed)="editing.set(null)">{{ t().wgAreaClose }}</bx-button>
              </div>
            </bx-dialog>
            <div class="add">
              <div class="pick">
                <label for="wg-area-repo-select">{{ t().wgAreaRepo }}</label>
                <bx-select
                  selectId="wg-area-repo-select"
                  data-testid="wg-area-repo"
                  [options]="repoOptions()"
                  [value]="newRepo() || repos()[0] || ''"
                  (valueChange)="newRepo.set($event)"
                />
              </div>
              <div class="pick">
                <label for="wg-area-id-input">{{ t().wgAreaId }}</label>
                <bx-input inputId="wg-area-id-input" data-testid="wg-area-id" [(value)]="newId" />
              </div>
              <div class="pick">
                <label for="wg-area-new-title-input">{{ t().wgAreaTitle }}</label>
                <bx-input inputId="wg-area-new-title-input" data-testid="wg-area-new-title" [(value)]="newTitle" />
              </div>
              <div class="actions">
                <bx-button size="lg"
                  data-testid="wg-area-add"
                  [disabled]="busy()"
                  (pressed)="editArea({ repo: newRepo() || repos()[0] || '', op: addOp(newId(), newTitle()) })"
                >
                  {{ t().wgAreaAdd }}
                </bx-button>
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
      </div>
      </bx-disclosure>
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .arrange {
      min-width: 0;
      --bx-disclosure-indent: 0;
    }
    .body {
      display: grid;
      gap: 6px;
      min-width: 0;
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
    return laneOf(this.positions(), this.nodes(), this.selected()).map((id) => {
      if (id === NOW_DIVIDER) return { id, label: this.t().wgNowLine };
      // B-650: a step by its title, then its project and area; its reference only when the graph does not hold it.
      const n = byId.get(id);
      if (!n) return { id, label: refLabel(this.projects(), id) };
      const { icon, project, area, title } = namedStep(n, this.projects(), this.areas());
      return { id, label: title, detail: `${icon} ${project} · ${area}`.trim() };
    });
  });
  protected readonly areaItems = computed<SortableItem[]>(() => {
    const titles = new Map(this.areas().map((a) => [a.ref, a.title]));
    return this.areaOrder().map((ref) => {
      const [repo = '', id = ''] = ref.split(':');
      return { id: ref, label: titles.get(ref) ?? id, detail: this.projectName(repo) };
    });
  });

  protected reason(): string {
    const v = this.view();
    return v?.state === 'failed' ? v.reason : '';
  }

  protected setOpen(open: boolean): void {
    this.open.set(open);
    setSectionOpen('arrange', open);
    if (open && !this.view()) void this.positionsDraft.load();
  }

  protected readonly areaOptions = computed((): SelectOption[] => [
    { value: '', label: this.t().wgArrangeNoArea },
    ...this.areas().map((a) => ({ value: a.ref, label: `${a.title} · ${this.projectName(a.repo)}` })),
  ]);
  protected readonly repoOptions = computed((): SelectOption[] =>
    this.repos().map((r) => ({ value: r, label: this.projectName(r) })),
  );
  /** The Edit dialog's fields: the title to rename to, and the area the removed one's steps go to. */
  protected readonly editTitle = signal('');
  protected readonly moveTo = signal('');
  protected readonly moveToOptions = computed((): SelectOption[] => {
    const a = this.editing();
    return [
      { value: '', label: this.t().wgAreaNone },
      ...this.areas()
        .filter((o) => a && o.repo === a.repo && o.id !== a.id)
        .map((o) => ({ value: o.id, label: o.title })),
    ];
  });
  /** The add form's fields. */
  protected readonly newRepo = signal('');
  protected readonly newId = signal('');
  protected readonly newTitle = signal('');

  protected edit(a: WorkshopArea): void {
    this.editTitle.set(a.title);
    this.moveTo.set('');
    this.editing.set(a);
  }

  protected pickArea(ref: string): void {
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
    void this.positionsDraft.save({ positions: positionsAfterLane(this.positions(), this.selected(), ids) });
  }

  protected moveAsk(n: WorkGraphNode): string {
    const { title } = namedStep(n, this.projects(), this.areas());
    const area = this.pickedArea()?.title ?? '';
    return this.t().wgMoveAsk.replace('{step}', `“${title}”`).replace('{area}', `“${area}”`);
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
