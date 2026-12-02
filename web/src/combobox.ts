import { Component, computed, ElementRef, inject, input, model, output, signal } from '@angular/core';

/**
 * F-161-T02: filterable, grouped, sortable combobox mirroring `@voidbrain/bricks` `bx-combobox` (bricks:F-018-T02).
 * NERV does not consume `@voidbrain/bricks` yet (F-130-T18 is planned, and bricks 0.6.0 awaits npm release), so this
 * thin wrapper lives beside `web/src/ui.ts` with the same option/sort/ARIA contract and theme tokens (`var(--…)`),
 * ready to swap directly to `BxCombobox` once F-130-T18 lands.
 */
export interface ComboboxOption {
  readonly value: string;
  readonly label: string;
  readonly group?: string;
  readonly rank?: number;
  readonly hint?: string;
  readonly disabled?: boolean;
}

export type ComboboxSort = 'given' | 'alpha' | 'rank';

interface OptionGroup {
  readonly heading: string | null;
  readonly items: readonly ComboboxOption[];
}

let nextComboboxId = 0;

function sortItems(items: readonly ComboboxOption[], sort: ComboboxSort): ComboboxOption[] {
  if (sort === 'given') return [...items];
  return [...items].sort((a, b) => {
    if (sort === 'rank') {
      const ar = a.rank ?? -Infinity;
      const br = b.rank ?? -Infinity;
      if (ar !== br) return br - ar;
    }
    return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
  });
}

@Component({
  selector: 'nerv-combobox',
  host: {
    class: 'nerv-combobox',
    '(focusout)': 'onFocusOut($event)',
  },
  template: `
    <div class="field">
      <label class="label" [attr.for]="inputId">{{ label() }}</label>
      <div class="control">
        <input
          #inputEl
          [id]="inputId"
          type="text"
          role="combobox"
          autocomplete="off"
          [disabled]="disabled()"
          [placeholder]="placeholder()"
          [value]="displayText()"
          [attr.aria-expanded]="open()"
          [attr.aria-controls]="listboxId"
          aria-autocomplete="list"
          [attr.aria-activedescendant]="activeOptionId()"
          (focus)="openPopup()"
          (click)="openPopup()"
          (input)="onInput($event)"
          (keydown)="onKeydown($event)"
        />
        @if (open() && query()) {
          <button
            type="button"
            class="clear"
            [attr.aria-label]="clearLabel()"
            (mousedown)="$event.preventDefault()"
            (click)="clearFilter(inputEl)"
          >
            ×
          </button>
        }
      </div>
      @if (open()) {
        <div class="popup" (mousedown)="$event.preventDefault()">
          <div class="toolbar" role="group" [attr.aria-label]="sortLabel()">
            <span class="sort-label">{{ sortLabel() }}:</span>
            <button
              type="button"
              class="sort-btn"
              [class.active]="sort() === 'alpha'"
              [attr.aria-pressed]="sort() === 'alpha'"
              (click)="setSort('alpha')"
            >
              {{ sortAlphaLabel() }}
            </button>
            <button
              type="button"
              class="sort-btn"
              [class.active]="sort() === 'rank'"
              [attr.aria-pressed]="sort() === 'rank'"
              (click)="setSort('rank')"
            >
              {{ sortRankLabel() }}
            </button>
          </div>
          @if (filtered().length) {
            <div class="listbox" [id]="listboxId" role="listbox" [attr.aria-label]="label()">
              @for (grp of groups(); track grp.heading ?? '') {
                @if (grp.heading !== null) {
                  <div class="group" role="group" [attr.aria-labelledby]="groupId($index)">
                    <div class="group-head" [id]="groupId($index)" role="presentation">{{ grp.heading }}</div>
                    @for (opt of grp.items; track opt.value) {
                      <div
                        class="option"
                        role="option"
                        [id]="optionId(opt.value)"
                        [class.active]="activeValue() === opt.value"
                        [class.selected]="value() === opt.value"
                        [class.disabled]="opt.disabled"
                        [attr.aria-selected]="value() === opt.value"
                        [attr.aria-disabled]="opt.disabled ? 'true' : null"
                        (click)="selectOption(opt)"
                      >
                        <span class="opt-label">{{ opt.label }}</span>
                        @if (opt.hint) {
                          <span class="opt-hint">{{ opt.hint }}</span>
                        }
                      </div>
                    }
                  </div>
                } @else {
                  @for (opt of grp.items; track opt.value) {
                    <div
                      class="option"
                      role="option"
                      [id]="optionId(opt.value)"
                      [class.active]="activeValue() === opt.value"
                      [class.selected]="value() === opt.value"
                      [class.disabled]="opt.disabled"
                      [attr.aria-selected]="value() === opt.value"
                      [attr.aria-disabled]="opt.disabled ? 'true' : null"
                      (click)="selectOption(opt)"
                    >
                      <span class="opt-label">{{ opt.label }}</span>
                      @if (opt.hint) {
                        <span class="opt-hint">{{ opt.hint }}</span>
                      }
                    </div>
                  }
                }
              }
            </div>
          } @else {
            <p class="empty" role="status">{{ emptyText() }}</p>
          }
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .field {
      position: relative;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 4px;
      min-width: 0;
    }
    .label {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .control {
      position: relative;
      display: flex;
      align-items: center;
      min-width: 0;
    }
    input {
      box-sizing: border-box;
      width: 100%;
      max-width: 100%;
      min-width: 0;
      margin: 0;
      padding: 8px 30px 8px 10px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--bg);
      color: var(--text);
      font-size: 14px;
      line-height: 1.3;
    }
    input:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    input:disabled {
      opacity: 0.65;
      cursor: not-allowed;
    }
    @media (max-width: 850px), (pointer: coarse) {
      input {
        font-size: var(--control-font, 16px);
      }
    }
    .clear {
      position: absolute;
      right: 4px;
      border: 0;
      background: transparent;
      color: var(--muted);
      padding: 4px 8px;
      font-size: 16px;
      line-height: 1;
      border-radius: 4px;
      cursor: pointer;
    }
    .clear:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
    /* The popup overlays like a popover: out of flow under the control, at control width, so opening it moves
       nothing else on the page. Elevation reads the palette's glow token; the listbox keeps its own scroll. */
    .popup {
      position: absolute;
      top: 100%;
      left: 0;
      right: 0;
      z-index: 10;
      margin-top: 2px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--panel);
      box-shadow: 0 6px 16px var(--glow);
      color: var(--text);
      padding: 6px;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
      min-width: 0;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      padding-bottom: 6px;
      border-bottom: 1px solid var(--border);
    }
    .sort-label {
      font-size: 12px;
      color: var(--muted);
    }
    .sort-btn {
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .sort-btn.active {
      background: var(--brand-bg);
      color: var(--brand-fg);
      border-color: var(--brand-bg);
    }
    .sort-btn:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .listbox {
      /* F-154-T03: the picker lists local models plus the three cloud models; 240 px clipped the last options
         mid-row, which axe reports as undecided contrast. 320 px shows the full role list without scrolling. */
      max-height: 320px;
      overflow-y: auto;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 4px;
    }
    .group {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 2px;
    }
    .group-head {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--muted);
      padding: 4px 6px 2px;
    }
    .option {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: baseline;
      gap: 4px 8px;
      padding: 6px 8px;
      border-radius: 4px;
      cursor: pointer;
      font-size: 13px;
      color: var(--text);
      border-left: 3px solid transparent;
    }
    .option:hover:not(.disabled),
    .option.active:not(.disabled) {
      background: var(--panel2);
      border-left-color: var(--accent);
    }
    .option.selected {
      font-weight: 700;
      border-left-color: var(--accent);
    }
    .option.disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .opt-label {
      overflow-wrap: anywhere;
    }
    .opt-hint {
      font-size: 12px;
      color: var(--muted);
    }
    .empty {
      margin: 0;
      padding: 6px 8px;
      font-size: 13px;
      color: var(--muted);
    }
  `,
})
export class Combobox {
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly uid = `nerv-cb-${++nextComboboxId}`;
  protected readonly inputId = `${this.uid}-input`;
  protected readonly listboxId = `${this.uid}-list`;

  readonly options = input.required<readonly ComboboxOption[]>();
  readonly value = model('');
  readonly sort = model<ComboboxSort>('alpha');
  readonly label = input.required<string>();
  readonly placeholder = input('');
  readonly disabled = input(false);
  readonly emptyText = input('No matching models');
  readonly sortLabel = input('Sort');
  readonly sortAlphaLabel = input('A–Z');
  readonly sortRankLabel = input('Strongest');
  readonly clearLabel = input('Clear filter');
  readonly chosen = output<string>();

  protected readonly open = signal(false);
  protected readonly query = signal('');
  protected readonly activeIndex = signal(-1);

  protected readonly selectedOption = computed(() => this.options().find((o) => o.value === this.value()));
  protected readonly displayText = computed(() =>
    this.open() ? this.query() : (this.selectedOption()?.label ?? this.value()),
  );

  protected readonly filtered = computed(() => {
    const q = this.query().trim().toLowerCase();
    const list = q
      ? this.options().filter((o) => o.label.toLowerCase().includes(q) || (o.group?.toLowerCase().includes(q) ?? false))
      : this.options();
    return sortItems(list, this.sort());
  });

  protected readonly groups = computed<OptionGroup[]>(() => {
    const list = this.filtered();
    if (!list.length) return [];
    const hasGroups = list.some((o) => o.group !== undefined && o.group !== '');
    if (!hasGroups) return [{ heading: null, items: list }];

    const buckets = new Map<string, ComboboxOption[]>();
    const ungrouped: ComboboxOption[] = [];
    for (const opt of list) {
      if (opt.group) {
        let arr = buckets.get(opt.group);
        if (!arr) {
          arr = [];
          buckets.set(opt.group, arr);
        }
        arr.push(opt);
      } else {
        ungrouped.push(opt);
      }
    }
    const out: OptionGroup[] = [];
    if (ungrouped.length) out.push({ heading: null, items: ungrouped });
    for (const [heading, items] of buckets) {
      out.push({ heading, items });
    }
    return out;
  });

  protected readonly flatVisible = computed(() => this.groups().flatMap((g) => g.items));

  protected readonly activeValue = computed(() => {
    const list = this.flatVisible();
    const idx = this.activeIndex();
    return idx >= 0 && idx < list.length ? list[idx]!.value : null;
  });

  protected readonly activeOptionId = computed(() => {
    const val = this.activeValue();
    return this.open() && val !== null ? this.optionId(val) : null;
  });

  protected groupId(index: number): string {
    return `${this.uid}-grp-${index}`;
  }

  protected optionId(value: string): string {
    const idx = this.options().findIndex((o) => o.value === value);
    return `${this.uid}-opt-${idx >= 0 ? idx : 'x'}`;
  }

  protected openPopup(): void {
    if (this.disabled() || this.open()) return;
    this.open.set(true);
    this.query.set('');
    const list = this.flatVisible();
    const cur = list.findIndex((o) => o.value === this.value() && !o.disabled);
    this.activeIndex.set(cur >= 0 ? cur : list.findIndex((o) => !o.disabled));
  }

  protected closePopup(): void {
    this.open.set(false);
    this.query.set('');
    this.activeIndex.set(-1);
  }

  protected onInput(event: Event): void {
    const val = (event.target as HTMLInputElement).value;
    if (!this.open()) this.open.set(true);
    this.query.set(val);
    const list = this.flatVisible();
    this.activeIndex.set(list.findIndex((o) => !o.disabled));
  }

  protected clearFilter(inputEl: HTMLInputElement): void {
    this.query.set('');
    const list = this.flatVisible();
    this.activeIndex.set(list.findIndex((o) => !o.disabled));
    inputEl.focus();
  }

  protected setSort(next: ComboboxSort): void {
    this.sort.set(next);
    const list = this.flatVisible();
    const cur = list.findIndex((o) => o.value === this.value() && !o.disabled);
    this.activeIndex.set(cur >= 0 ? cur : list.findIndex((o) => !o.disabled));
  }

  protected selectOption(opt: ComboboxOption): void {
    if (opt.disabled) return;
    this.value.set(opt.value);
    this.chosen.emit(opt.value);
    this.closePopup();
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (this.disabled()) return;
    if (event.key === 'Escape') {
      if (this.open()) {
        event.preventDefault();
        this.closePopup();
      }
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!this.open()) {
        this.openPopup();
        return;
      }
      this.moveActive(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (event.key === 'Home' && this.open()) {
      event.preventDefault();
      this.activeIndex.set(this.flatVisible().findIndex((o) => !o.disabled));
      return;
    }
    if (event.key === 'End' && this.open()) {
      event.preventDefault();
      const list = this.flatVisible();
      for (let i = list.length - 1; i >= 0; i--) {
        if (!list[i]!.disabled) {
          this.activeIndex.set(i);
          break;
        }
      }
      return;
    }
    if (event.key === 'Enter' && this.open()) {
      const list = this.flatVisible();
      const idx = this.activeIndex();
      const opt = idx >= 0 && idx < list.length ? list[idx] : undefined;
      if (opt && !opt.disabled) {
        event.preventDefault();
        this.selectOption(opt);
      }
    }
  }

  protected onFocusOut(event: FocusEvent): void {
    const related = event.relatedTarget as Node | null;
    if (related && this.host.nativeElement.contains(related)) return;
    this.closePopup();
  }

  private moveActive(delta: 1 | -1): void {
    const list = this.flatVisible();
    if (!list.length) return;
    const len = list.length;
    let idx = this.activeIndex();
    for (let step = 0; step < len; step++) {
      idx = idx < 0 ? (delta > 0 ? 0 : len - 1) : (idx + delta + len) % len;
      if (!list[idx]!.disabled) {
        this.activeIndex.set(idx);
        return;
      }
    }
  }
}
