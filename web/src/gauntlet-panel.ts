import { Component, computed, inject, signal } from '@angular/core';
import { BxDataTable } from '@voidbrain/bricks/patterns';
import type { GauntletJson } from '../../src/gauntlet-results.ts';
import { gauntletView } from '../../src/gauntlet-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { Panel } from './ui.ts';

/**
 * F-202-T01: the Gauntlet page (/gauntlet): the packs with their case counts, the evaluated models and the
 * pack-by-model results, from GET /api/gauntlet (the committed ledger and NERV's pack files). Words in
 * src/gauntlet-view.ts; a model with no run on a pack reads "not evaluated", never zero.
 */
@Component({
  selector: 'nerv-gauntlet-panel',
  imports: [Panel, BxDataTable],
  template: `
    <nerv-panel [heading]="t().gaTitle" headingId="gauntlet-title" id="gauntlet">
      <p class="meta">{{ t().gaIntro }}</p>
      @if (failure(); as text) {
        <p role="alert" class="warn" data-testid="ga-failed">{{ text }}</p>
      } @else if (!view()) {
        <p class="meta" role="status">{{ t().gaLoading }}</p>
      }
      @if (view(); as v) {
        <h3>{{ t().gaPacks }}</h3>
        <div class="scroll">
          <bx-data-table data-testid="ga-packs" [label]="t().gaPacks" [columns]="v.packColumns" [rows]="v.packRows" />
        </div>
        <h3>{{ t().gaModels }}</h3>
        <ul class="models" data-testid="ga-models">
          @for (m of v.models; track m.id) {
            <li>{{ m.label }}</li>
          } @empty {
            <li>{{ t().gaNoModels }}</li>
          }
        </ul>
        <h3>{{ t().gaResults }}</h3>
        <div class="scroll">
          <bx-data-table
            data-testid="ga-results"
            [label]="t().gaResults"
            [columns]="v.resultColumns"
            [rows]="v.resultRows"
          />
        </div>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    /* bx-data-table reads the Bricks tokens: map them to the workspace's. */
    nerv-panel {
      --bx-data-table-bg: var(--panel);
      --bx-data-table-fg: var(--text);
      --bx-data-table-border: var(--border);
      --bx-data-table-header-fg: var(--muted);
      --bx-data-table-sort: var(--accent);
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-accent: var(--accent);
      --bx-border: var(--border);
    }
    h3 {
      margin: 16px 0 6px;
      font-size: 14px;
    }
    .meta {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    .warn {
      color: var(--warn);
    }
    .scroll {
      overflow-x: auto;
      max-width: 100%;
    }
    .models {
      margin: 0;
      padding-left: 18px;
      font-size: 13px;
    }
  `,
})
export class GauntletPanel {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly data = signal<GauntletJson | null>(null);
  protected readonly failure = signal('');
  protected readonly view = computed(() => {
    const d = this.data();
    return d ? gauntletView(d, this.language.lang()) : null;
  });

  constructor() {
    this.session
      .request('gauntlet')
      .then((body) => this.data.set(body as GauntletJson))
      .catch((e) => this.failure.set(`${this.t().gaFailed} ${e instanceof RequestError ? e.message : String(e)}`));
  }
}
