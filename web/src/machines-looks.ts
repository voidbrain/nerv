import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { BxAlert, BxDisclosure } from '@voidbrain/bricks/components';
import { BxDataTable, type TableColumn, type TableRow } from '@voidbrain/bricks/patterns';
import type { MachineView } from '../../src/machine-keeper.ts';
import { ageCell } from './age-cell.ts';
import { Language } from './language.ts';
import { lookCell } from './looks-cells.ts';
import { LOOKS_WORDS } from './looks-words.ts';
import { Session } from './session.ts';

const READ_EVERY_MS = 60_000;

/**
 * F-256-T19: on the Health card, what the keeper of the machine last read of each base: load, disk, backups and restores,
 * when, and what it found. A look that is late, stuck, not read or not proven is said and never green.
 */
@Component({
  selector: 'nerv-machines-looks',
  imports: [BxAlert, BxDataTable, BxDisclosure],
  template: `
    <bx-disclosure [summary]="w().machines" [open]="true" data-testid="ml">
      @if (failed(); as why) {
        <bx-alert tone="warn" data-testid="ml-failed">{{ w().failed }} {{ why }}</bx-alert>
      } @else if (rows().length) {
        <bx-alert data-testid="ml-all" [tone]="bad() ? 'warn' : 'ok'">{{ headline() }}</bx-alert>
        <bx-data-table data-testid="ml-rows" [label]="w().machines" [columns]="columns()" [rows]="rows()" />
      } @else if (read()) {
        <bx-alert tone="warn" data-testid="ml-none">{{ w().none }}</bx-alert>
      }
    </bx-disclosure>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      margin-block-start: var(--bx-space-2);
    }
    bx-data-table {
      display: block;
      position: relative;
      margin-block-start: var(--bx-space-2);
    }
  `,
})
export class MachinesLooks {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly w = computed(() => LOOKS_WORDS[this.language.lang()]);
  protected readonly read = signal(false);
  protected readonly failed = signal('');
  private readonly machines = signal<readonly MachineView[]>([]);
  private readonly now = signal(new Date());

  constructor() {
    void this.load();
    const timer = setInterval(() => void this.load(), READ_EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async load(): Promise<void> {
    try {
      const { machines } = (await this.session.request('machines')) as { machines: MachineView[] | null };
      this.machines.set(machines ?? []);
      this.failed.set('');
    } catch (e) {
      this.failed.set(e instanceof Error ? e.message : 'Request failed');
    }
    this.now.set(new Date());
    this.read.set(true);
  }

  private readonly looks = computed(() =>
    this.machines().flatMap((m) => m.looks.map((look) => ({ ...look, base: m.base }))),
  );
  protected readonly bad = computed(() => this.looks().filter((l) => l.state !== 'ok').length);
  protected readonly headline = computed(() =>
    this.bad()
      ? this.w().notGood.replace('{n}', String(this.bad())).replace('{all}', String(this.looks().length))
      : this.w().allGood,
  );
  protected readonly columns = computed((): TableColumn[] => {
    const w = this.w();
    return [
      { id: 'base', label: w.base, sortable: true },
      { id: 'look', label: w.look, sortable: true },
      { id: 'state', label: w.state, hint: w.stateHint, sortable: true },
      { id: 'last', label: w.last, hint: w.lastHint, sortable: true },
      { id: 'found', label: w.found, wrap: true },
    ];
  });
  protected readonly rows = computed((): TableRow[] =>
    this.looks().map((l) => ({
      id: `${l.base}/${l.kind}`,
      cells: {
        base: l.base,
        look: this.w().kinds[l.kind] ?? l.kind,
        state: lookCell(l.state, this.language.lang()),
        last: ageCell(l.at, this.now(), this.language.lang(), this.w()),
        found:
          [...(l.why ? [l.why] : []), ...l.findings.map((f) => `${f.what} ${this.w().clears} ${f.clears}`)].join(' ') ||
          '–',
      },
      sort: { last: l.at ? Date.parse(l.at) : 0 },
    })),
  );
}
