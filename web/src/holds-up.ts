import { Component, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { BxToggle } from '@voidbrain/bricks/components';
import { coarseWhen } from '../../src/dates.ts';
import type { Forecast } from '../../src/forecast.ts';
import { holdsUp, lateRoom, type HeldArea, type Room } from '../../src/holds-up.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import type { WorkshopArea } from '../../src/workshop-areas.ts';
import { Language } from './language.ts';

/**
 * F-275-T01: in a picked step's panel, how many open steps wait for it, the areas whose closing it holds up with the
 * Summary's dates, and how late it can be before each date moves (src/holds-up.ts). Only its chain draws its chain alone.
 */
@Component({
  selector: 'nerv-holds-up',
  imports: [BxToggle],
  template: `
    <section [attr.aria-label]="t().huTitle">
      @if (says(); as s) {
        <p class="hu-says" data-testid="hu-says">{{ s }}</p>
      }
      @if (lines().length) {
        <ul>
          @for (a of lines(); track a.ref) {
            <li data-testid="hu-area" [attr.data-area]="a.ref">
              <strong>{{ a.title }}</strong
              >,
              <span data-testid="hu-date" [title]="a.full">{{ a.date }}</span
              >:
              @if (a.room) {
                <span data-testid="hu-room">{{ a.room }}</span
                >.
              } @else {
                <span class="hu-muted">{{ t().huReading }}</span>
              }
              @if (a.rest) {
                <span class="hu-muted">{{ a.rest }}.</span>
              }
            </li>
          }
        </ul>
      }
      <bx-toggle data-testid="hu-only" [(checked)]="only">{{ t().huOnly }}</bx-toggle>
      <!-- Said once for each pick, after the focus is on the panel; a later reading of the graph is not said again. -->
      <p class="bx-sr-only" role="status" data-testid="hu-spoken">{{ spoken() }}</p>
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    section {
      display: grid;
      gap: 6px;
      justify-items: start;
      font-size: 13px;
    }
    p,
    ul {
      margin: 0;
    }
    .hu-says {
      color: var(--text);
      font-size: 14px;
    }
    ul {
      display: grid;
      gap: 6px;
      padding-inline-start: 18px;
    }
    .hu-muted {
      color: var(--muted);
    }
    /* The Bricks toggle's own transition: its rule for reduced motion is in a sheet NERV does not load. */
    @media (prefers-reduced-motion: reduce) {
      :host {
        --bx-duration-fast: 0s;
      }
    }
  `,
})
export class HoldsUpPanel {
  readonly nodes = input.required<readonly WorkGraphNode[]>();
  readonly areas = input.required<readonly WorkshopArea[]>();
  readonly step = input.required<string>();
  /** The page's own forecast, so the dates are the Summary's, also for a longer step. */
  readonly run = input.required<(nodes: readonly WorkGraphNode[]) => Forecast>();
  readonly now = input.required<number>();
  /** Only this step's chain is drawn. */
  readonly only = model(false);

  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly held = computed(() => holdsUp(this.nodes(), this.areas(), this.run()(this.nodes()), this.step()));
  protected readonly says = computed(() => {
    const [h, t] = [this.held(), this.t()];
    if (!h) return '';
    const names = new Intl.ListFormat(this.language.lang(), { type: 'conjunction' }).format(
      h.areas.map((a) => a.title),
    );
    const fill = (words: string) => words.replace('{n}', String(h.waiting)).replace('{areas}', () => names);
    if (h.waiting) return fill(h.waiting === 1 ? t.huOne : t.huMany);
    return h.areas.length ? `${t.huNone} ${fill(t.huLast)}` : t.huNone;
  });
  /** The rooms worked out so far, with the step they are of. */
  private readonly rooms = signal<{ step: string; of: ReadonlyMap<string, Room> }>({ step: '', of: new Map() });
  protected readonly lines = computed(() => {
    const [t, rooms] = [this.t(), this.rooms()];
    return (this.held()?.areas ?? []).map((a) => {
      const when = coarseWhen(a.end, a.endHigh, this.now(), this.language.lang());
      const least = a.atLeast ? `${t.wgAtLeast} ` : '';
      const room = rooms.step === this.step() ? rooms.of.get(a.ref) : undefined;
      return {
        ref: a.ref,
        title: a.title,
        date: least + when.short,
        full: least + when.full,
        room: room ? this.roomWords(a, room) : '',
        rest: a.rest === 1 ? t.huRestOne : a.rest ? t.huRest.replace('{n}', String(a.rest)) : '',
      };
    });
  });
  protected readonly spoken = signal('');

  constructor() {
    let said = '';
    effect((cleanup) => {
      const [step, words] = [this.step(), this.says()];
      if (step === said) return;
      this.spoken.set('');
      const timer = setTimeout(() => {
        said = step;
        this.spoken.set(words);
      }, 150);
      cleanup(() => clearTimeout(timer));
    });
    // Up to 40 forecasts: one at a time, so the page answers between them; another pick stops them.
    effect((cleanup) => {
      const [step, held] = [this.step(), this.held()];
      if (!held?.areas.length) return;
      const work = lateRoom(
        this.nodes(),
        this.run(),
        step,
        held.areas.map((a) => a.ref),
      );
      let timer: ReturnType<typeof setTimeout>;
      const next = () => {
        const at = work.next();
        if (at.done) this.rooms.set({ step, of: at.value });
        else timer = setTimeout(next);
      };
      timer = setTimeout(next);
      cleanup(() => clearTimeout(timer));
    });
  }

  /** A date the forecast gives as "at least" gives its room as "at least" too. */
  private roomWords(area: HeldArea, room: Room): string {
    const t = this.t();
    if (!room.hours) return t.huLateNone;
    return (room.limit || area.atLeast ? t.huLateAtLeast : t.huLate).replace('{h}', String(room.hours));
  }
}

/** What the views are narrowed to, on the toolbar: each picked area and the chain drawn alone; a click ends it. */
@Component({
  selector: 'nerv-graph-picks',
  template: `
    @if (areas().length || chain()) {
      <span class="wg-area-chips" role="group" [attr.aria-label]="t().wgAreaChips">
        @for (a of areas(); track a.ref) {
          <button
            type="button"
            class="wg-area-chip"
            data-testid="wg-area-chip"
            [attr.aria-label]="t().wgAreaChipOff + ' ' + a.title"
            (click)="areaOff.emit(a.ref)"
          >
            {{ a.title }}<span aria-hidden="true"> ×</span>
          </button>
        }
        @if (chain(); as id) {
          <button
            type="button"
            class="wg-area-chip"
            data-testid="wg-chain-chip"
            [attr.aria-label]="t().huChainOff + ' ' + id"
            (click)="chainOff.emit()"
          >
            {{ t().huChain }} {{ id }}<span aria-hidden="true"> ×</span>
          </button>
        }
      </span>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    .wg-area-chips {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .wg-area-chip {
      min-height: 24px;
      padding: 0 8px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--panel2);
      color: var(--text);
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    .wg-area-chip:hover {
      border-color: var(--accent);
    }
    .wg-area-chip:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
  `,
})
export class GraphPicks {
  readonly areas = input.required<readonly { ref: string; title: string }[]>();
  /** The step whose chain alone is drawn, or ''. */
  readonly chain = input.required<string>();
  readonly areaOff = output<string>();
  readonly chainOff = output();
  protected readonly t = inject(Language).t;
}
