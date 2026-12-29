import { BxButton } from '@voidbrain/bricks/components';
import { Component, computed, input, output, signal } from '@angular/core';
import { formatDate as formatDay, type FormattedDate } from '../../src/dates.ts';

export interface BatteryCardItem {
  id: string;
  packNumber: number;
  series?: string;
  seriesColor?: string;
  label: string;
  brand: string;
  batteryType: string;
  cellCount: number;
  capacityMah: number;
  currentState: 'charged' | 'discharged' | 'stored';
  cycles: number;
  lastResistance: {
    valuesMohm: number[];
    recordedAt: string;
    cyclesAtRecord: number;
  } | null;
  resistanceDueAt: string | null;
  resistanceOverdue: boolean;
  resistanceDueReasons: Array<'days' | 'cycles'>;
  storageReminderActive: boolean;
  healthStatus: 'no_records' | 'healthy' | 'warning' | 'strong_warning' | 'retire';
  photos?: Array<{ id: string; url: string; caption?: string }>;
}

export interface BatteryCardsLabels {
  batteriesTitle: string;
  batteriesEmpty: string;
  batteriesAdd?: string;
  batteriesAddHint?: string;
  batteriesPackNumber?: string;
  batteriesBrand?: string;
  batteriesCells?: string;
  batteriesMah?: string;
  batteriesFilterSeries: string;
  batteriesFilterType: string;
  batteriesAll: string;
  batteriesCycles: string;
  batteriesLastResistance: string;
  batteriesNoResistance: string;
  batteriesResistanceDue: string;
  batteriesOverdue: string;
  batteriesStorageDue: string;
  batteriesStored: string;
  batteriesCharged: string;
  batteriesDischarged: string;
}

@Component({
  selector: 'nerv-battery-cards',
  imports: [BxButton],
  template: `
    <section class="panel batteries" [attr.aria-label]="t().batteriesTitle">
      <div class="batteries-head">
        <h3>{{ t().batteriesTitle }}</h3>
        @if (cards().length > 0) {
          <div class="batteries-filters">
            <label for="bat-filter-series">
              {{ t().batteriesFilterSeries }}
              <select
                id="bat-filter-series"
                [value]="seriesFilter()"
                (change)="seriesFilter.set($any($event.target).value)"
              >
                <option value="">{{ t().batteriesAll }}</option>
                @for (s of seriesOptions(); track s) {
                  <option [value]="s">{{ s }}</option>
                }
              </select>
            </label>
            <label for="bat-filter-type">
              {{ t().batteriesFilterType }}
              <select id="bat-filter-type" [value]="typeFilter()" (change)="typeFilter.set($any($event.target).value)">
                <option value="">{{ t().batteriesAll }}</option>
                @for (tp of typeOptions(); track tp) {
                  <option [value]="tp">{{ tp }}</option>
                }
              </select>
            </label>
          </div>
        }
      </div>

      <form class="battery-add-form" (submit)="submitAdd($event)">
        <label>
          {{ t().batteriesPackNumber ?? 'Pack #' }}
          <input type="number" min="1" required [value]="newPack()" (input)="newPack.set($any($event.target).value)" />
        </label>
        <label>
          {{ t().batteriesFilterSeries }}
          <input type="text" [value]="newSeries()" (input)="newSeries.set($any($event.target).value)" placeholder="blu" />
        </label>
        <label>
          {{ t().batteriesFilterType }}
          <input type="text" required [value]="newType()" (input)="newType.set($any($event.target).value)" placeholder="LiPo 6S" />
        </label>
        <label>
          {{ t().batteriesCells ?? 'Cells' }}
          <input type="number" min="1" max="12" required [value]="newCells()" (input)="newCells.set($any($event.target).value)" />
        </label>
        <label>
          {{ t().batteriesMah ?? 'mAh' }}
          <input type="number" min="50" required [value]="newMah()" (input)="newMah.set($any($event.target).value)" />
        </label>
        <label>
          {{ t().batteriesBrand ?? 'Brand' }}
          <input type="text" required [value]="newBrand()" (input)="newBrand.set($any($event.target).value)" placeholder="Tattu" />
        </label>
        <bx-button type="submit">{{ t().batteriesAdd ?? 'Add battery' }}</bx-button>
      </form>

      @if (cards().length === 0) {
        <p class="empty">{{ t().batteriesAddHint ?? t().batteriesEmpty }}</p>
      } @else if (filteredCards().length === 0) {
        <p class="empty">{{ t().batteriesEmpty }}</p>
      } @else {
        <div class="battery-grid">
          @for (b of filteredCards(); track b.id) {
            <article class="battery-card" [attr.data-battery-id]="b.id" [class.warn]="b.healthStatus !== 'healthy' && b.healthStatus !== 'no_records'">
              <div class="battery-card-head">
                <strong>#{{ b.packNumber }}@if (b.series || b.seriesColor) { ({{ b.series ?? b.seriesColor }})}</strong>
                <span class="battery-state">{{ stateLabel(b.currentState) }}</span>
              </div>
              <p class="battery-meta">{{ b.brand }} · {{ b.batteryType }} · {{ b.capacityMah }} mAh · {{ b.cycles }} {{ t().batteriesCycles }}</p>
              <p class="battery-res">
                <span>{{ t().batteriesLastResistance }}: </span>
                @if (b.lastResistance; as res) {
                  <span>{{ res.valuesMohm.join(', ') }} mΩ (<time [attr.datetime]="res.recordedAt" [title]="formatDate(res.recordedAt).full"><span class="bx-sr-only">{{ formatDate(res.recordedAt).full }}</span><span aria-hidden="true">{{ formatDate(res.recordedAt).short }}</span></time>)</span>
                } @else {
                  <span>{{ t().batteriesNoResistance }}</span>
                }
              </p>
              @if (b.resistanceDueAt) {
                <p class="battery-due">
                  {{ t().batteriesResistanceDue }}: <time [attr.datetime]="b.resistanceDueAt" [title]="formatDate(b.resistanceDueAt).full"><span class="bx-sr-only">{{ formatDate(b.resistanceDueAt).full }}</span><span aria-hidden="true">{{ formatDate(b.resistanceDueAt).short }}</span></time>
                  @if (b.resistanceOverdue) {
                    <strong> · {{ t().batteriesOverdue }}</strong>
                  }
                </p>
              }
              @if (b.storageReminderActive) {
                <p class="battery-storage">{{ t().batteriesStorageDue }}</p>
              }
              @if (b.photos?.length) {
                <div class="battery-photos">
                  @for (p of b.photos; track p.id) {
                    <img class="battery-photo" [src]="p.url" [alt]="p.caption || b.label" loading="lazy" />
                  }
                </div>
              }
            </article>
          }
        </div>
      }
    </section>
  `,
})
export class BatteryCards {
  readonly cards = input<readonly BatteryCardItem[]>([]);
  readonly t = input.required<BatteryCardsLabels>();
  readonly language = input<'it' | 'en'>('en');
  readonly addBattery = output<{
    packNumber: number;
    series?: string;
    batteryType: string;
    cellCount: number;
    capacityMah: number;
    brand: string;
  }>();

  readonly seriesFilter = signal('');
  readonly typeFilter = signal('');
  readonly newPack = signal('1');
  readonly newSeries = signal('');
  readonly newType = signal('LiPo 6S');
  readonly newCells = signal('6');
  readonly newMah = signal('1300');
  readonly newBrand = signal('Generic');

  submitAdd(event: Event): void {
    event.preventDefault();
    const packNumber = Number(this.newPack());
    const cellCount = Number(this.newCells());
    const capacityMah = Number(this.newMah());
    const batteryType = this.newType().trim();
    const brand = this.newBrand().trim() || 'Generic';
    const series = this.newSeries().trim();
    if (!Number.isInteger(packNumber) || packNumber < 1 || !batteryType) return;
    this.addBattery.emit({
      packNumber,
      ...(series ? { series } : {}),
      batteryType,
      cellCount,
      capacityMah,
      brand,
    });
  }

  readonly seriesOptions = computed(() => {
    const set = new Set<string>();
    for (const c of this.cards()) {
      const s = c.series ?? c.seriesColor;
      if (s) set.add(s);
    }
    return [...set].sort();
  });

  readonly typeOptions = computed(() => {
    const set = new Set<string>();
    for (const c of this.cards()) {
      if (c.batteryType) set.add(c.batteryType);
    }
    return [...set].sort();
  });

  readonly filteredCards = computed(() => {
    const sf = this.seriesFilter();
    const tf = this.typeFilter();
    return this.cards().filter((c) => {
      const series = c.series ?? c.seriesColor ?? '';
      if (sf && series !== sf) return false;
      if (tf && c.batteryType !== tf) return false;
      return true;
    });
  });

  stateLabel(state: BatteryCardItem['currentState']): string {
    const labels = this.t();
    if (state === 'charged') return labels.batteriesCharged;
    if (state === 'discharged') return labels.batteriesDischarged;
    return labels.batteriesStored;
  }

  /** F-166-T15: a date as NERV writes it. */
  formatDate(iso: string): FormattedDate {
    return formatDay(iso, this.language());
  }
}
