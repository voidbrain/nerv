import {
  afterNextRender,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  untracked,
} from '@angular/core';
import { sameValue, shortId } from '../../src/dashboard-view.ts';
import type { Speared } from '../../src/speared.ts';
import { planView, spearText, spearWords, type FeedSortieDetail } from '../../src/sorties-view.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

/**
 * F-130-T06: Misato's plan for the sortie picked in Sorties (GET /api/sorties/:id, read again on each feed change): the
 * actions one at a time, then the current action's ballot (effect, pattern, executor, outcome, Sync Ratio against
 * its threshold, the MAGI votes), as dashboard.js renderDetail. The value keeps its identity when unchanged.
 * F-130-T37: an open sortie can be stopped here (POST /api/sorties/:id/spear); it asks once.
 */
@Component({
  selector: 'nerv-sortie-detail',
  imports: [Panel],
  template: `
    <nerv-panel [heading]="t().sdTitle" headingId="dash-detail" id="detail">
      @if (!sortie()) {
        <p class="sd-muted">{{ t().sdNone }}</p>
      } @else if (problem()) {
        <p role="status" class="sd-danger">{{ problem() }}</p>
      } @else if (plan(); as p) {
        <div class="sd-grid">
          <section aria-labelledby="sd-plan">
            <h3 id="sd-plan" class="sd-head">{{ t().sdPlan }}</h3>
            <ol class="sd-actions">
              @for (a of p.actions; track a.id) {
                <li [attr.data-action]="a.id">
                  <b>{{ a.tool }}</b> <span class="sd-badge">{{ a.status }}</span>
                  <span class="sd-args">{{ a.args }}</span>
                </li>
              }
            </ol>
          </section>
          <section aria-labelledby="sd-current">
            <h3 id="sd-current" class="sd-head">{{ t().sdCurrent }}</h3>
            @if (p.current; as c) {
              <dl class="sd-kv">
                <dt>{{ t().sdTool }}</dt>
                <dd>{{ c.tool }}</dd>
                <dt>{{ t().ndEffect }}</dt>
                <dd>{{ c.effect }}</dd>
                <dt>{{ t().sdPattern }}</dt>
                <dd><span class="sd-badge">{{ c.pattern }}</span> · {{ t().sdPatternWhy }}</dd>
                <dt>{{ t().sdExecutor }}</dt>
                <dd>{{ c.executor }}</dd>
                <dt>{{ t().sdOutcome }}</dt>
                <dd [class]="'sd-' + c.tone">{{ c.outcome }} · {{ c.reason }}</dd>
              </dl>
              @if (c.sync; as s) {
                <p>
                  {{ t().sdSync }} <b [class.sd-warn]="!s.ok">{{ s.value }}%</b>
                  <span class="sd-muted">({{ t().sdThreshold }} {{ c.threshold }}%) · {{ s.formula }}</span>
                </p>
              }
              <ul class="sd-votes">
                @for (v of c.verdicts; track v.seat) {
                  <li [attr.data-vote]="v.vote">{{ v.text }}</li>
                }
              </ul>
            } @else {
              <p class="sd-muted">{{ t().sdNoBallot }}</p>
            }
          </section>
        </div>
        @let w = spearing();
        @if (open() && asked() === sortie()) {
          <p data-testid="sd-spear-ask" id="sd-spear-ask">{{ w.ask(shortId(sortie()!)) }}</p>
          <p class="sd-acts" role="group" aria-labelledby="sd-spear-ask">
            <button type="button" class="nd-btn nd-danger" data-testid="sd-spear-yes" [disabled]="busy()" (click)="spear()">{{ w.yes }}</button>
            <button type="button" class="nd-btn" data-testid="sd-spear-no" [disabled]="busy()" (click)="ask(false)">{{ w.no }}</button>
          </p>
        } @else if (open()) {
          <p class="sd-acts">
            <button type="button" class="nd-btn nd-danger" data-testid="sd-spear" (click)="ask(true)">{{ w.button }}</button>
          </p>
        }
        <p role="status" tabindex="-1" data-testid="sd-spear-note" [class.sd-danger]="note()?.bad">{{ note()?.id === sortie() ? note()?.text : '' }}</p>
      } @else {
        <p role="status" class="sd-muted">{{ t().soLoading }}</p>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    .sd-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
      gap: 10px;
    }
    .sd-head {
      margin: 0 0 4px;
      font-size: 0.75rem;
      color: var(--muted);
      text-transform: uppercase;
    }
    .sd-muted {
      color: var(--muted);
    }
    .sd-ok {
      color: var(--ok);
    }
    .sd-warn {
      color: var(--warn);
    }
    .sd-danger {
      color: var(--danger);
    }
    .sd-acts {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin: 8px 0 0;
    }
    .nd-btn {
      min-height: 24px;
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .nd-btn:hover,
    .nd-btn:focus-visible {
      border-color: var(--accent);
    }
    .nd-btn.nd-danger {
      color: var(--danger);
    }
    .sd-actions {
      margin: 0;
      padding-left: 20px;
    }
    .sd-actions li {
      margin-bottom: 4px;
    }
    .sd-args {
      display: block;
      color: var(--muted);
      font-size: 0.75rem;
      overflow-wrap: anywhere;
    }
    .sd-badge {
      font-size: 0.75rem;
      text-transform: uppercase;
    }
    .sd-kv {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 2px 8px;
      margin: 0;
    }
    .sd-kv dt {
      color: var(--muted);
    }
    .sd-kv dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .sd-votes {
      list-style: none;
      margin: 4px 0 0;
      padding: 0;
    }
    .sd-votes li {
      border-left: 3px solid var(--border);
      padding-left: 6px;
      margin-bottom: 2px;
    }
    .sd-votes li[data-vote='approve'] {
      border-left-color: var(--ok);
    }
    .sd-votes li[data-vote='reject'] {
      border-left-color: var(--danger);
    }
  `,
})
export class SortieDetail {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  private readonly theme = inject(ThemeService);
  protected readonly t = this.lang.t;
  /** The picked sortie's id, or none. */
  readonly sortie = input<string | null>(null);
  private readonly detail = signal<FeedSortieDetail | null>(null, { equal: sameValue });
  protected readonly problem = signal('');
  protected readonly plan = computed(() => {
    const d = this.detail();
    return d && d.id === this.sortie()
      ? planView(d, this.lang.lang() === 'it' ? 'it' : 'en', this.theme.choice().theme === 'eva')
      : null;
  });

  protected readonly shortId = shortId;
  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  protected readonly spearing = computed(() => spearWords(this.language()));
  protected readonly open = computed(() => this.detail()?.status === 'open');
  /** The sortie whose stop waits for a yes, and what the last stop said, each for that sortie only. */
  protected readonly asked = signal<string | null>(null);
  protected readonly note = signal<{ id: string; text: string; bad: boolean } | null>(null);
  protected readonly busy = signal(false);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  constructor() {
    effect(() => {
      const id = this.sortie();
      this.feed.sorties(); // read again when the feed changes
      untracked(() => void this.read(id));
    });
    // A question left for another sortie is asked again, not found open on the way back.
    effect(() => {
      const id = this.sortie();
      untracked(() => this.asked() !== id && this.asked.set(null));
    });
  }

  /** Asks, with the focus on Cancel; or drops the question, with the focus back on the button. */
  protected ask(on: boolean): void {
    this.asked.set(on ? this.sortie() : null);
    this.note.set(null);
    this.focus(on ? 'sd-spear-no' : 'sd-spear');
  }

  private focus(name: string): void {
    afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(`[data-testid=${name}]`)?.focus(), {
      injector: this.injector,
    });
  }

  protected async spear(): Promise<void> {
    const d = this.detail();
    if (!d || this.busy()) return;
    this.busy.set(true);
    try {
      const result = (await this.session.request(`sorties/${d.id}/spear`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Spear from the dashboard' }),
      })) as Speared;
      // What it had done is told from the sortie as it is now, not as it was when the question opened.
      const now = (await this.session.request('sorties/' + d.id).catch(() => d)) as FeedSortieDetail;
      this.note.set({ id: d.id, text: spearText(now, result, this.language()), bad: false });
      if (d.id === this.sortie()) this.focus('sd-spear-note');
    } catch (e) {
      this.note.set({ id: d.id, text: `${this.spearing().failed} ${(e as Error).message}`, bad: true });
      if (d.id === this.sortie()) this.focus('sd-spear');
    } finally {
      this.busy.set(false);
      this.asked.set(null);
      void this.feed.refresh();
      void this.read(this.sortie());
    }
  }

  private async read(id: string | null): Promise<void> {
    if (!id) return;
    try {
      const d = (await this.session.request('sorties/' + id)) as FeedSortieDetail;
      if (id === this.sortie()) {
        this.detail.set(d);
        this.problem.set('');
      }
    } catch (e) {
      if (id === this.sortie()) this.problem.set(`${this.t().sdFailed} ${(e as Error).message}`);
    }
  }
}
