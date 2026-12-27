import { Component, inject, signal } from '@angular/core';
import { BatteryCards, type BatteryCardItem } from './battery-cards.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/**
 * F-130-T33: the FPV battery cards on the Dashboard, moved from the simple page, until FPVBuddy holds the data
 * (F-101-T07, F-101-T08): read from GET /api/batteries, and one added with POST /api/batteries.
 */
@Component({
  selector: 'nerv-batteries-panel',
  imports: [BatteryCards],
  template: `
    <nerv-battery-cards [cards]="items()" [t]="t()" [language]="lang.lang()" (addBattery)="add($event)" />
    @if (problem()) {
      <p role="alert">{{ problem() }}</p>
    }
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    p {
      color: var(--danger);
    }
  `,
})
export class BatteriesPanel {
  private readonly session = inject(Session);
  protected readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly items = signal<BatteryCardItem[]>([]);
  protected readonly problem = signal('');

  constructor() {
    void this.read(() => this.session.request('batteries'));
  }

  protected add(battery: object): void {
    void this.read(() => this.session.request('batteries', { method: 'POST', body: JSON.stringify(battery) }));
  }

  /** Both answers carry the cards as they are now. */
  private async read(ask: () => Promise<unknown>): Promise<void> {
    this.problem.set('');
    try {
      this.items.set(((await ask()) as { items: BatteryCardItem[] }).items);
    } catch (e) {
      this.problem.set(e instanceof Error ? e.message : String(e));
    }
  }
}
