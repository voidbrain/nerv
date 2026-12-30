import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  linkedSignal,
  model,
  output,
  Service,
  signal,
} from '@angular/core';
import { BxButton, BxRange, BxToggle } from '@voidbrain/bricks/components';
import { coarseWhen } from '../../src/dates.ts';
import { stepHours, type Forecast } from '../../src/forecast.ts';
import { holdsUp, lateRoom, type Room } from '../../src/holds-up.ts';
import { lateCardNote, lateMax, lateStep, type Late } from '../../src/late-step.ts';
import type { WorkGraphNode } from '../../src/live-index.ts';
import type { WorkshopArea } from '../../src/workshop-areas.ts';
import { Language } from './language.ts';
import { noDateText } from './measured-words.ts';

/**
 * F-275-T02: what the picked step's longer time moves, from its panel's slider to the cards of its chain: the answer of
 * the forecast run again, and for each card of the chain whose day moves its note, new date and days later in words.
 */
@Service()
export class LateNotes {
  readonly late = signal<Late | null>(null);
  private readonly now = signal(0);
  private readonly language = inject(Language);
  readonly cards = computed(() => {
    const [l, now, lang, t] = [this.late(), this.now(), this.language.lang(), this.language.t()];
    return new Map([...(l?.steps ?? [])].map(([id, s]) => [id, lateCardNote(s, now, lang, t)]));
  });

  set(late: Late | null, now = 0): void {
    if (late) this.now.set(now);
    this.late.set(late);
  }
}

/**
 * F-275-T01: in a picked step's panel, how many open steps wait for it, the areas whose closing it holds up with the
 * Summary's dates in full, and how much more work it can take before each moves (src/holds-up.ts). Only its chain draws its chain alone.
 */
@Component({
  selector: 'nerv-holds-up',
  imports: [BxRange, BxToggle, NgTemplateOutlet],
  template: `
    <section [attr.aria-label]="t().huTitle">
      @if (says(); as s) {
        <p class="hu-says" data-testid="hu-says">{{ s }}</p>
      }
      @if (lines().length) {
        <ul>
          @for (a of lines(); track a.ref) {
            <li data-testid="hu-area" [attr.data-area]="a.ref">
              @if (noDate()) {
                <strong>{{ a.title }}.</strong>
              } @else {
                <strong>{{ a.title }}</strong
                >,
                <span data-testid="hu-date">{{ a.date }}</span
                >:
                @if (a.room) {
                  <span data-testid="hu-room">{{ a.room }}</span
                  >.
                } @else {
                  <span class="hu-muted">{{ t().huReading }}</span>
                }
              }
              @if (a.rest) {
                <span class="hu-muted">{{ a.rest }}.</span>
              }
            </li>
          }
        </ul>
      }
      @if (noDate() && held()) {
        <p class="hu-muted" data-testid="hu-no-date">{{ noDate() }}</p>
      }
      <!-- The same forecast run again with this step longer; nothing is saved. -->
      @if (held() && !noDate()) {
        <div class="hu-late" data-testid="hu-late">
          <bx-range [label]="t().huLate" [min]="0" [max]="max()" [step]="1" unit="h" [(value)]="extra" />
          @if (lateOn()) {
            <p class="hu-says" data-testid="hu-late-says" aria-live="polite">{{ lateLines().says }}</p>
            <ng-container *ngTemplateOutlet="rows; context: { $implicit: lateLines().waits }" />
            @if (lateLines().apart.length) {
              <p class="hu-muted">{{ lateLines().apartHead }}</p>
              <ng-container *ngTemplateOutlet="rows; context: { $implicit: lateLines().apart }" />
            }
          } @else if (extra()) {
            <p class="hu-muted">{{ t().huLateReading }}</p>
          }
        </div>
      }
      <ng-template #rows let-list>
        @if (list.length) {
          <ul>
            @for (a of list; track a.ref) {
              <li data-testid="hu-late-area" [attr.data-area]="a.ref" [attr.data-waits]="a.waits">
                <strong>{{ a.title }}</strong
                >, {{ a.date }}, {{ a.days }}
              </li>
            }
          </ul>
        }
      </ng-template>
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
    .hu-late {
      display: grid;
      gap: 6px;
      inline-size: 100%;
      min-width: 0;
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
  /** F-275-T02: what the step's longer time moves, also for the cards of its chain; cleared as the panel opens and closes. */
  private readonly notes = inject(LateNotes);
  private readonly base = computed(() => this.run()(this.nodes()));
  protected readonly held = computed(() => holdsUp(this.nodes(), this.areas(), this.base(), this.step()));
  /** F-258-T10: why no day is said, nor how far it moves. */
  protected readonly noDate = computed(() => noDateText(this.base(), this.language.lang()));
  /** Hours of work more than estimated, from 0, on time; another pick starts on time again. */
  protected readonly extra = linkedSignal<string, number>({ source: this.step, computation: () => 0 });
  protected readonly max = computed(() => {
    const node = this.nodes().find((n) => n.id === this.step());
    return lateMax(node ? stepHours(node) : null);
  });
  /** The answer for the hours on the slider now; while it is worked out, none. */
  protected readonly lateOn = computed(() => {
    const l = this.notes.late();
    return l && this.extra() && l.step === this.step() && l.extra === this.extra() ? l : null;
  });
  protected readonly lateLines = computed(() => {
    const [t, l] = [this.t(), this.lateOn()];
    const line = (a: Late['areas'][number]) => ({
      ref: a.ref,
      title: a.title,
      waits: a.waits,
      date: (a.atLeast ? `${t.wgAtLeast} ` : '') + coarseWhen(a.end, a.endHigh, this.now(), this.language.lang()).full,
      days: a.days === 1 ? t.huLateDay : t.huLateDays.replace('{n}', String(a.days)),
    });
    const count = l?.areas.length ?? 0;
    const head = count === 0 ? t.huLateNone : count === 1 ? t.huLateOne : t.huLateSome;
    const waits = (l?.areas ?? []).filter((a) => a.waits).map(line);
    const apart = (l?.areas ?? []).filter((a) => !a.waits).map(line);
    return {
      says: l ? head.replace('{h}', String(l.extra)) : '',
      apartHead: apart.length === 1 ? t.huLateApart : t.huLateApartMany,
      waits,
      apart,
    };
  });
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
      // The whole day, however far: the day is what moves, so a month alone could stay as it is.
      const { full } = coarseWhen(a.end, a.endHigh, this.now(), this.language.lang());
      const room = rooms.step === this.step() ? rooms.of.get(a.ref) : undefined;
      return {
        ref: a.ref,
        title: a.title,
        date: (a.atLeast ? `${t.wgAtLeast} ` : '') + full,
        room: room ? this.roomWords(room) : '',
        rest: a.rest === 1 ? t.huRestOne : a.rest ? t.huRest.replace('{n}', String(a.rest)) : '',
      };
    });
  });
  protected readonly spoken = signal('');

  constructor() {
    this.notes.set(null);
    inject(DestroyRef).onDestroy(() => this.notes.set(null));
    // One forecast run on the whole graph, after the slider rests: another move of it drops the run not yet started, so an
    // older answer never lands over a newer one, and the slider stays usable meanwhile.
    effect((cleanup) => {
      const [step, extra, nodes, areas, base, run, held, now] = [
        this.step(),
        this.extra(),
        this.nodes(),
        this.areas(),
        this.base(),
        this.run(),
        this.held(),
        this.now(),
      ];
      this.notes.set(null);
      if (!extra || !held) return;
      const timer = setTimeout(() => this.notes.set(lateStep(nodes, areas, base, run, step, extra), now), 120);
      cleanup(() => clearTimeout(timer));
    });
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
      if (!held?.areas.length || this.noDate()) return;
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

  private roomWords(room: Room): string {
    const t = this.t();
    if ('missing' in room) return t.huRoomMissing.replace('{step}', () => room.missing);
    if (!room.hours) return t.huRoomNone;
    return (room.limit ? t.huRoomAtLeast : t.huRoom).replace('{h}', String(room.hours));
  }
}

/** What the views are narrowed to, on the toolbar: each picked area and the chain drawn alone; a click ends it. */
@Component({
  selector: 'nerv-graph-picks',
  imports: [BxButton],
  template: `
    @if (areas().length || chain()) {
      <span class="wg-area-chips" role="group" [attr.aria-label]="t().wgAreaChips">
        @for (a of areas(); track a.ref) {
          <bx-button
            size="sm"
            data-testid="wg-area-chip"
            [ariaLabel]="t().wgAreaChipOff + ' ' + a.title"
            (pressed)="areaOff.emit(a.ref)"
            >{{ a.title }}<span aria-hidden="true"> ×</span></bx-button
          >
        }
        @if (chain(); as id) {
          <bx-button
            size="sm"
            data-testid="wg-chain-chip"
            [ariaLabel]="t().huChainOff + ' ' + id"
            (pressed)="chainOff.emit()"
            >{{ t().huChain }} {{ id }}<span aria-hidden="true"> ×</span></bx-button
          >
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
