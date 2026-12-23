import { Component, computed, DestroyRef, ElementRef, inject, model, signal, viewChild } from '@angular/core';
import { keyed, toSortie, type FeedSortie, type SortieRow } from '../../src/dashboard-view.ts';
import {
  actionCount,
  filterLabel,
  inFilter,
  matchesSearch,
  mergeSorties,
  rowWhen,
  SORTIE_FILTERS,
  SORTIE_PAGE,
  sortiesEmpty,
  sortiesLine,
  statusBadge,
  type SortieFilter,
} from '../../src/sorties-view.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

/**
 * F-130-T06: the sorties list on /full: the filters, the search box (the loaded rows at once, then every match in all
 * history from GET /api/sorties?q=) and Load older sorties (GET /api/sorties?before=, 50 at a time, kept until the page
 * reloads), as live.js. A row picks the sortie whose plan the detail shows. Rows are keyed, so a poll leaves them.
 */
@Component({
  selector: 'nerv-sorties-panel',
  imports: [Panel],
  host: { '(document:keydown)': 'find($event)' },
  template: `
    <nerv-panel [heading]="t().sortiesTitle" headingId="dash-sorties" id="sorties">
      <span panel-meta class="so-meta">{{ line() }}</span>
      <div class="so-filters" role="group" [attr.aria-label]="t().soFilter">
        @for (f of filters; track f) {
          <button type="button" class="so-btn" [attr.aria-pressed]="filter() === f" (click)="filter.set(f)">
            {{ label(f) }}
          </button>
        }
      </div>
      <label class="bx-sr-only" for="so-q">{{ t().soSearch }}</label>
      <input
        #box
        id="so-q"
        aria-keyshortcuts="/"
        class="so-search"
        type="search"
        autocomplete="off"
        [placeholder]="t().soSearch + (eva() ? ' ( / )' : '')"
        [value]="q()"
        (input)="search($any($event.target).value)"
        (keydown.escape)="search('')"
      />
      <ul class="so-rows">
        @for (s of listed(); track s.realId) {
          <li [attr.data-key]="s.realId">
            <button
              type="button"
              class="so-row"
              [attr.aria-pressed]="selected() === s.realId"
              (click)="selected.set(selected() === s.realId ? null : s.realId)"
            >
              @if (eva()) {
                <span class="so-title">{{ s.id }} · {{ s.title }}</span>
                <span class="so-state" [attr.data-state]="s.status">{{ badge(s) }}</span>
                <span class="so-sub">{{ when(s) }} · {{ actions(s) }}@for (p of s.patterns; track $index) {
                  <span class="so-pattern" role="img" [attr.data-pattern]="p" [title]="'Pattern ' + p" [attr.aria-label]="'Pattern ' + p">{{ p[0]?.toUpperCase() }}</span>}</span>
                @if (s.why) {
                  <span class="so-why">{{ s.why }}</span>
                }
              } @else {
                <span class="so-sid">{{ s.id }}</span><span class="so-title">{{ s.title }}</span
                ><span class="so-state" [attr.data-state]="s.status">{{ badge(s) }}</span>
                <span class="so-sub">{{ actions(s) }}@if (s.why) { · {{ s.why }}}</span>
              }
            </button>
          </li>
        } @empty {
          <li class="so-empty">{{ empty() }}</li>
        }
      </ul>
      @if (problem(); as p) {
        <p role="status" class="so-problem">{{ p }}</p>
      }
      @if (!q().trim() && rows().length && !noOlder()) {
        <button type="button" class="so-btn" [disabled]="loadingOlder()" (click)="loadOlder()">
          {{ loadingOlder() ? t().soLoading : t().soOlder }}
        </button>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
    }
    .so-meta,
    .so-sub {
      color: var(--muted);
    }
    .so-filters {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-bottom: 6px;
    }
    .so-btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      font-size: 0.8rem;
      cursor: pointer;
    }
    .so-btn[aria-pressed='true'],
    .so-btn:hover,
    .so-btn:focus-visible {
      border-color: var(--accent);
    }
    .so-search {
      box-sizing: border-box;
      width: 100%;
      margin-bottom: 6px;
      padding: 4px 8px;
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      font-size: 16px;
    }
    .so-row {
      display: grid;
      grid-template-columns: auto 1fr auto;
      gap: 2px 8px;
      width: 100%;
      padding: 4px 6px;
      background: transparent;
      color: inherit;
      border: 1px solid transparent;
      border-radius: 4px;
      text-align: left;
      font: inherit;
      cursor: pointer;
    }
    .so-row[aria-pressed='true'] {
      border-color: var(--accent);
    }
    .so-rows {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .so-rows li {
      border-top: 1px solid var(--border);
      font-size: 14px;
    }
    .so-sid {
      color: var(--muted);
      font-size: 12px;
    }
    .so-title {
      overflow-wrap: anywhere;
    }
    .so-state {
      text-transform: uppercase;
      font-size: 12px;
    }
    .so-empty {
      padding: 6px 0;
      color: var(--muted);
    }
    .so-sub {
      grid-column: 1 / -1;
      font-size: 0.75rem;
      overflow-wrap: anywhere;
    }
    .so-problem {
      color: var(--danger);
    }
  `,
})
export class SortiesPanel {
  private readonly session = inject(Session);
  protected readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly theme = inject(ThemeService);
  protected readonly eva = computed(() => this.theme.choice().theme === 'eva');
  protected readonly filters = SORTIE_FILTERS;
  /** The sortie whose plan the detail shows. */
  readonly selected = model<string | null>(null);
  protected readonly filter = signal<SortieFilter>('all');
  protected readonly q = signal('');
  private readonly older = signal<readonly SortieRow[]>([]);
  private readonly matches = signal<readonly SortieRow[]>([]);
  protected readonly loadingOlder = signal(false);
  protected readonly noOlder = signal(false);
  protected readonly problem = signal('');
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private searchSeq = 0;
  private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');

  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  protected readonly rows = computed(() => mergeSorties(this.feed.sorties(), this.older(), this.matches()));
  protected readonly listed = computed(() =>
    this.rows().filter((s) => inFilter(s, this.filter()) && matchesSearch(s, this.q())),
  );
  protected readonly line = computed(() => sortiesLine(this.rows(), this.listed().length, this.q(), this.language()));
  protected readonly empty = computed(() => sortiesEmpty(this.rows().length, this.filter(), this.q(), this.language()));

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.searchTimer));
  }

  /** The / key goes to the search, as on the old page; not while the owner types. */
  protected find(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    e.preventDefault();
    this.box().nativeElement.focus();
  }

  protected label(f: SortieFilter): string {
    return filterLabel(f, this.language());
  }
  protected badge(s: SortieRow): string {
    return statusBadge(s.status, this.language());
  }
  protected when(s: SortieRow): string {
    return rowWhen(s.started, Date.now(), this.language());
  }
  protected actions(s: SortieRow): string {
    return actionCount(s.actions, this.language());
  }

  /** The box filters what is loaded at once; after 250 ms the service finds matching titles in all history. */
  protected search(value: string): void {
    this.q.set(value);
    clearTimeout(this.searchTimer);
    const seq = ++this.searchSeq;
    const q = value.trim().slice(0, 200);
    if (!q) {
      this.matches.set([]);
      return;
    }
    this.searchTimer = setTimeout(async () => {
      try {
        const found = (await this.session.request(
          `sorties?limit=${SORTIE_PAGE}&q=${encodeURIComponent(q)}`,
        )) as FeedSortie[];
        if (seq === this.searchSeq) this.matches.set(keyed(this.matches(), found.map(toSortie), (s) => s.realId));
        this.problem.set('');
      } catch (e) {
        this.problem.set(`${this.t().soSearchFailed} ${(e as Error).message}`);
      }
    }, 250);
  }

  protected async loadOlder(): Promise<void> {
    const oldest = this.rows().at(-1);
    if (!oldest || this.loadingOlder()) return;
    this.loadingOlder.set(true);
    try {
      const page = (await this.session.request(
        `sorties?limit=${SORTIE_PAGE}&before=${encodeURIComponent(oldest.created)}`,
      )) as FeedSortie[];
      this.older.set([...this.older(), ...page.map(toSortie)]);
      if (page.length < SORTIE_PAGE) this.noOlder.set(true);
      this.problem.set('');
    } catch (e) {
      this.problem.set(`${this.t().soOlderFailed} ${(e as Error).message}`);
    } finally {
      this.loadingOlder.set(false);
    }
  }
}
