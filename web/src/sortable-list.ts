import {
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { dropSlot, fillTemplate, gapShifts, landingTop, moveItem, type SlotBox } from './sortable-list-layout.ts';

/**
 * F-150: a list the user reorders by pointer or touch drag, by move up/down buttons, or by a keyboard grab
 * (Space grabs, arrows move, Space drops, Escape cancels), mirroring `@voidbrain/bricks` `bx-sortable-list`
 * (bricks 0.6.0, tag v0.6.0; bricks:F-015). NERV does not consume `@voidbrain/bricks` yet (F-130-T18 is planned),
 * so this thin local component keeps the same items/label inputs and orderChange/reorderCancel outputs, ready to
 * swap directly to `BxSortableList` once F-130-T18 lands. Every move is announced in a polite live region; nothing
 * is persisted: the consumer decides what a reorder does. The label inputs carry the page's voice (the combobox
 * mirror's pattern); their defaults are the bricks English strings.
 */
export interface SortableItem {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
}

let nextSortableId = 0;

@Component({
  selector: 'nerv-sortable-list',
  template: `
    <ul class="list" [attr.aria-label]="label()">
      @for (item of rows(); track item.id; let i = $index) {
        <li
          class="item"
          part="item"
          [class.active]="item.id === grabbed() || item.id === dragging()"
          [class.dragging]="item.id === dragging()"
          [class.shifting]="dragging() !== null && item.id !== dragging()"
          [style.transform]="transformOf(item.id)"
          [attr.data-item-id]="item.id"
        >
          <button
            type="button"
            class="handle"
            part="handle"
            [attr.aria-label]="fill(reorderLabel(), { label: item.label })"
            [attr.aria-pressed]="item.id === grabbed()"
            [attr.aria-describedby]="instructionsId"
            (keydown)="onHandleKey($event, item.id)"
            (pointerdown)="onPointerDown($event, item.id)"
            (pointermove)="onPointerMove($event)"
            (pointerup)="onPointerUp($event)"
            (pointercancel)="onPointerCancel()"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" stroke-width="1.5" fill="none" />
            </svg>
          </button>
          <span class="text">
            <span class="label">{{ item.label }}</span>
            @if (item.detail) {
              <span class="detail">{{ item.detail }}</span>
            }
          </span>
          <button
            type="button"
            class="move move-up"
            [attr.aria-label]="fill(moveUpLabel(), { label: item.label })"
            [disabled]="i === 0"
            (click)="moveBy(item.id, -1)"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M3 10l5-5 5 5" stroke="currentColor" stroke-width="1.5" fill="none" />
            </svg>
          </button>
          <button
            type="button"
            class="move move-down"
            [attr.aria-label]="fill(moveDownLabel(), { label: item.label })"
            [disabled]="i === rows().length - 1"
            (click)="moveBy(item.id, 1)"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M3 6l5 5 5-5" stroke="currentColor" stroke-width="1.5" fill="none" />
            </svg>
          </button>
        </li>
      }
    </ul>
    @if (placeholder(); as p) {
      <div class="placeholder" aria-hidden="true" [style.top.px]="p.top" [style.height.px]="p.height"></div>
    }
    <p class="sr-only" [id]="instructionsId">{{ instructions() }}</p>
    <div class="sr-only" role="status" aria-live="polite">{{ announcement() }}</div>
  `,
  styles: `
    :host {
      display: block;
      position: relative;
      min-width: 0;
    }
    /* B-206: the slot where the dragged row lands, the size of the row, under the row that follows the pointer. */
    .placeholder {
      position: absolute;
      inset-inline: 0;
      border: 1px dashed var(--accent);
      border-radius: 4px;
      background: color-mix(in srgb, var(--accent) 8%, transparent);
      pointer-events: none;
    }
    .list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }
    .item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel);
      min-width: 0;
      transition: border-color 150ms ease;
    }
    .item.active {
      border-color: var(--accent);
      background: color-mix(in srgb, var(--accent) 12%, var(--panel));
    }
    /* The dragged row follows the pointer above the others; the others open a gap where it will land. */
    .item.dragging {
      position: relative;
      z-index: 1;
      box-shadow: 0 4px 12px color-mix(in srgb, var(--text) 25%, transparent);
      transition: none;
    }
    /* While a row is dragged the others slide out of its way, so the gap shows where it will land. */
    .item.shifting {
      transition: transform 120ms ease;
    }
    @media (prefers-reduced-motion: reduce) {
      .item.shifting {
        transition: none;
      }
    }
    .handle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-block-size: 24px;
      min-inline-size: 24px;
      padding: 2px 4px;
      border: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--muted);
      font-size: 16px;
      line-height: 1;
      cursor: grab;
      touch-action: none;
      user-select: none;
    }
    .handle[aria-pressed='true'] {
      color: var(--accent);
      cursor: grabbing;
    }
    .text {
      flex: 1;
      min-inline-size: 0;
      display: grid;
      gap: 2px;
    }
    .label {
      font-weight: 600;
      font-size: 13px;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .detail {
      color: var(--muted);
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    .move {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-block-size: 24px;
      min-inline-size: 24px;
      padding: 2px 6px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      font-size: 14px;
      line-height: 1;
      cursor: pointer;
    }
    .move:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .handle:focus-visible,
    .move:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    @media (prefers-reduced-motion: reduce) {
      .item {
        transition: none;
      }
    }
  `,
})
export class SortableList {
  readonly items = input.required<readonly SortableItem[]>();
  readonly label = input.required<string>();
  /** The ids in the new order, on a committed move; the consumer decides what to do with them. */
  readonly orderChange = output<readonly string[]>();
  /** A grab (keyboard) or drag (pointer) was cancelled and the order returned to what it was. */
  readonly reorderCancel = output<void>();
  readonly reorderLabel = input('Reorder {label}');
  readonly moveUpLabel = input('Move {label} up');
  readonly moveDownLabel = input('Move {label} down');
  readonly instructions = input('Press Space to grab, arrow keys to move, Space to drop, Escape cancel.');
  readonly grabbedText = input('{label} grabbed. Arrow keys move it, Space drops it, Escape cancels.');
  readonly movedText = input('{label} moved to position {pos} of {count}.');
  readonly droppedText = input('{label} dropped at position {pos} of {count}.');
  readonly cancelledText = input('Reorder cancelled. {label} returned to position {pos} of {count}.');

  protected readonly instructionsId = `nerv-sortable-${nextSortableId++}-instructions`;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected readonly order = linkedSignal({
    source: this.items,
    computation: (items): readonly string[] => items.map((item) => item.id),
  });
  protected readonly rows = computed(() => {
    const byId = new Map(this.items().map((item) => [item.id, item]));
    return this.order().map((id) => byId.get(id)!);
  });
  protected readonly grabbed = signal<string | null>(null);
  protected readonly dragging = signal<string | null>(null);
  /** B-194: how far the dragged row has moved from where it was picked up, so it stays under the pointer. */
  protected readonly dragOffset = signal(0);
  /** B-194: the row the drag would land before ('' for the end), or null when nothing is dragged. */
  /** B-197: how far each other row is moved out of the way during a pointer drag. */
  protected readonly shifts = signal<Record<string, number>>({});
  private dragHeight = 0;
  /** Where in the row the pointer grabbed it, so the row keeps that spot under the pointer when the layout shifts. */
  private grabInRow = 0;
  private dropAt = -1;
  /** B-206: the other rows' layout boxes and the dragged row's, relative to the host, measured when the drag starts. */
  private slots: SlotBox[] = [];
  private draggedBox: SlotBox = { top: 0, bottom: 0 };
  protected readonly placeholder = signal<{ top: number; height: number } | null>(null);
  protected readonly announcement = signal('');

  private grabStart: readonly string[] | null = null;
  private dragStart: readonly string[] | null = null;
  private dragPointer = -1;

  constructor() {
    // Moving a row can drop the browser's focus; the grab keeps its handle focused across moves.
    afterRenderEffect({
      write: () => {
        const id = this.grabbed();
        const count = this.order().length;
        if (id === null || count === 0) return;
        const handle = this.host.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"] .handle`);
        if (handle && this.host.ownerDocument.activeElement !== handle) handle.focus();
      },
    });
  }

  protected fill(template: string, vars: Record<string, string | number>): string {
    return fillTemplate(template, vars);
  }

  protected moveBy(id: string, delta: number): void {
    if (this.applyMove(id, delta)) this.orderChange.emit(this.order());
  }

  protected onHandleKey(event: KeyboardEvent, id: string): void {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (this.grabbed() === id) {
        this.grabbed.set(null);
        const start = this.grabStart;
        this.grabStart = null;
        this.commit(id, start);
      } else {
        this.grabStart = [...this.order()];
        this.grabbed.set(id);
        this.announcement.set(this.fill(this.grabbedText(), { label: this.labelOf(id) }));
      }
      return;
    }
    if (this.grabbed() !== id) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      this.applyMove(id, event.key === 'ArrowUp' ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.grabbed.set(null);
      const start = this.grabStart;
      this.grabStart = null;
      this.cancel(id, start);
    }
  }

  protected onPointerDown(event: PointerEvent, id: string): void {
    if (this.dragging() !== null || event.button !== 0) return;
    event.preventDefault();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.dragPointer = event.pointerId;
    this.dragStart = [...this.order()];
    const row = (event.currentTarget as HTMLElement).closest<HTMLElement>('.item');
    this.grabInRow = event.clientY - (row?.getBoundingClientRect().top ?? event.clientY);
    this.dropAt = this.order().indexOf(id);
    // The row's height plus the list gap: how far a passed row moves to open the gap.
    const rows = Array.from(this.host.querySelectorAll<HTMLElement>('.item'));
    const at = rows.indexOf(row as HTMLElement);
    const next = rows[at + 1] ?? rows[at - 1];
    const rect = row?.getBoundingClientRect();
    this.dragHeight = rect && next ? Math.abs(next.getBoundingClientRect().top - rect.top) : (rect?.height ?? 0);
    this.shifts.set({});
    this.dragOffset.set(0);
    const origin = this.host.getBoundingClientRect().top;
    const boxOf = (r: HTMLElement): SlotBox => {
      const b = r.getBoundingClientRect();
      return { top: b.top - origin, bottom: b.bottom - origin };
    };
    this.slots = rows.filter((r) => r !== row).map(boxOf);
    this.draggedBox = row ? boxOf(row) : { top: 0, bottom: 0 };
    this.dragging.set(id);
  }

  protected onPointerMove(event: PointerEvent): void {
    const id = this.dragging();
    if (id === null || event.pointerId !== this.dragPointer) return;
    const row = this.host.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`);
    if (row) {
      const layoutTop = row.getBoundingClientRect().top - this.dragOffset();
      this.dragOffset.set(event.clientY - this.grabInRow - layoutTop);
    }
    // The insertion index counts only the other rows, from their layout boxes taken at grab time (B-206).
    const to = dropSlot(this.slots, event.clientY - this.host.getBoundingClientRect().top);
    const shifts = this.shifts();
    if (to === this.dropAt && Object.keys(shifts).length) return;
    this.dropAt = to;
    this.shifts.set(gapShifts(this.order(), id, to, this.dragHeight));
    const height = this.draggedBox.bottom - this.draggedBox.top;
    const from = this.order().indexOf(id);
    this.placeholder.set({ top: landingTop(this.slots, from, to, this.draggedBox.top, height), height });
    const count = this.order().length;
    this.announcement.set(this.fill(this.movedText(), { label: this.labelOf(id), pos: to + 1, count }));
  }

  protected onPointerUp(event: PointerEvent): void {
    const id = this.dragging();
    if (id === null || event.pointerId !== this.dragPointer) return;
    const to = this.dropAt;
    this.endDrag();
    const start = this.dragStart;
    this.dragStart = null;
    this.applyMove(id, to - this.order().indexOf(id));
    this.commit(id, start);
  }

  protected onPointerCancel(): void {
    const id = this.dragging();
    if (id === null) return;
    this.endDrag();
    const start = this.dragStart;
    this.dragStart = null;
    this.cancel(id, start);
  }

  protected transformOf(id: string): string | null {
    if (id === this.dragging()) return `translateY(${this.dragOffset()}px)`;
    const shift = this.shifts()[id];
    return shift ? `translateY(${shift}px)` : null;
  }

  private endDrag(): void {
    this.dragging.set(null);
    this.dragPointer = -1;
    this.dragOffset.set(0);
    this.shifts.set({});
    this.placeholder.set(null);
    this.slots = [];
  }

  private applyMove(id: string, delta: number): boolean {
    const order = this.order();
    const from = order.indexOf(id);
    const to = Math.max(0, Math.min(order.length - 1, from + delta));
    const next = moveItem(order, from, to);
    if (next === order) return false;
    this.order.set(next);
    this.announcement.set(this.fill(this.movedText(), { label: this.labelOf(id), pos: to + 1, count: next.length }));
    return true;
  }

  private commit(id: string, start: readonly string[] | null): void {
    const order = this.order();
    if (start && start.some((value, i) => value !== order[i])) this.orderChange.emit(order);
    this.announcement.set(
      this.fill(this.droppedText(), { label: this.labelOf(id), pos: order.indexOf(id) + 1, count: order.length }),
    );
  }

  private cancel(id: string, start: readonly string[] | null): void {
    const order = start ?? this.order();
    this.order.set(order);
    this.reorderCancel.emit();
    this.announcement.set(
      this.fill(this.cancelledText(), { label: this.labelOf(id), pos: order.indexOf(id) + 1, count: order.length }),
    );
  }

  private labelOf(id: string): string {
    return this.items().find((item) => item.id === id)!.label;
  }
}
