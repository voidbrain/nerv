import { NgTemplateOutlet } from '@angular/common';
import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  model,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { BxCard } from '@voidbrain/bricks/components';
import { keyed, sameValue, toSortie, type FeedSortie, type SortieRow } from '../../src/dashboard-view.ts';
import { elapsed, pilotsWords, thinkingBySortie } from '../../src/pilots-view.ts';
import {
  actionCount,
  filterLabel,
  inFilter,
  markWords,
  matchesSearch,
  mergeSorties,
  originLabel,
  sortieCost,
  patternLabel,
  rowWhen,
  showAllLabel,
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

/** How often who thinks now is read while a sortie is open. */
const THINKING_MS = 3_000;

/**
 * F-130-T42: a row also says where the sortie came from, when it started, each action's pattern, who thinks for it now
 * (GET /api/thinking) and the last line of the reply, with the searched words marked.
 *
 * F-130-T06: the sorties list on /full: the filters, the search box (the loaded rows at once, then every match in all
 * history from GET /api/sorties?q=) and Load older sorties (GET /api/sorties?before=, 50 at a time, kept until the page
 * reloads), as live.js. A row picks the sortie whose plan the detail shows. Rows are keyed, so a poll leaves them.
 */
@Component({
  selector: 'nerv-sorties-panel',
  imports: [NgTemplateOutlet, BxCard],
  host: { '(document:keydown)': 'find($event)' },
  template: `
    <bx-card class="nerv-panel" flow [heading]="t().sortiesTitle" headingId="dash-sorties" id="sorties">
      <span bx-card-meta class="so-meta">{{ line() }}</span>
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
                <span class="so-title">{{ s.id }} · <ng-container [ngTemplateOutlet]="marked" [ngTemplateOutletContext]="{ $implicit: s.title }" /></span>
              } @else {
                <span class="so-sid">{{ s.id }}</span><span class="so-title"><ng-container [ngTemplateOutlet]="marked" [ngTemplateOutletContext]="{ $implicit: s.title }" /></span>
              }
              <span class="so-state" [attr.data-state]="s.status">{{ badge(s) }}</span>
              <span class="so-sub">@if (origin(s); as from) {{{ from }} · }@if (eva() && cost(s); as usd) {{{ usd }} · }{{ when(s) }} · {{ actions(s) }}@for (p of s.patterns; track $index) {&ngsp;<span [class]="eva() ? 'so-pattern' : 'so-letter'" role="img" [attr.data-pattern]="p" [title]="pattern(p)" [attr.aria-label]="pattern(p)">{{ p[0]?.toUpperCase() }}</span>}</span>
              @for (e of thinking().get(s.realId); track e.id) {
                <span class="so-sub so-thinks">{{ e.text }} · {{ since(e.startedAt) }}</span>
              }
              @if (s.why) {
                <span [class]="eva() ? 'so-why' : 'so-sub'"><ng-container [ngTemplateOutlet]="marked" [ngTemplateOutletContext]="{ $implicit: s.why }" /></span>
              }
              @if (s.reply) {
                <span class="so-sub"><ng-container [ngTemplateOutlet]="marked" [ngTemplateOutletContext]="{ $implicit: s.reply }" /></span>
              }
            </button>
          </li>
        } @empty {
          <li class="so-empty">
            {{ empty() }}
            @if (rows().length && filter() !== 'all') {
              <button type="button" class="so-btn" (click)="filter.set('all')">{{ showAll() }}</button>
            }
          </li>
        }
      </ul>
      <ng-template #marked let-text>@for (part of parts(text); track $index) {@if (part.hit) {<mark>{{ part.text }}</mark>} @else {<span>{{ part.text }}</span>}}</ng-template>
      @if (problem(); as p) {
        <p role="status" class="so-problem">{{ p }}</p>
      }
      @if (!q().trim() && rows().length && !noOlder()) {
        <button type="button" class="so-btn" [disabled]="loadingOlder()" (click)="loadOlder()">
          {{ loadingOlder() ? t().soLoading : t().soOlder }}
        </button>
      }
    </bx-card>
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
    .so-sub.so-thinks {
      color: var(--accent);
    }
    /* Drawn, not text: it says nothing the words after it do not. */
    .so-thinks::before {
      content: '● ' / '';
    }
    .so-letter {
      padding: 0 4px;
      border: 1px solid var(--muted);
      border-radius: 4px;
      color: var(--text);
    }
    .so-letter[data-pattern='green'] {
      border-color: var(--ok);
    }
    .so-letter[data-pattern='orange'] {
      border-color: var(--warn);
    }
    .so-letter[data-pattern='blue'] {
      border-color: var(--accent);
    }
    mark {
      background: none;
      color: inherit;
      font-weight: 700;
      text-decoration: underline;
      text-decoration-color: var(--accent);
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
  /** The search box; Comms and Lilith filter by it too. */
  readonly q = signal('');
  private readonly thinkingBody = signal<unknown>(null, { equal: sameValue });
  private readonly now = signal(Date.now());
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

  protected readonly showAll = computed(() => showAllLabel(this.language()));
  protected readonly thinking = computed(() => thinkingBySortie(this.thinkingBody(), this.language(), this.eva()));

  constructor() {
    // Who thinks changes without a word from the stream when no page changed: read it on a timer too.
    const timer = setInterval(() => void this.readThinking(), THINKING_MS);
    effect(() => {
      this.feed.sorties();
      this.feed.trace();
      untracked(() => void this.readThinking());
    });
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.searchTimer);
      clearInterval(timer);
    });
  }

  /** GET /api/thinking while a sortie is open and the page is seen. */
  private async readThinking(): Promise<void> {
    const open = this.feed.sorties().some((s) => s.status === 'active' || s.status === 'waiting');
    if (document.hidden || (!open && !this.thinking().size)) return;
    try {
      this.thinkingBody.set(await this.session.request('thinking'));
    } catch {
      this.thinkingBody.set(null);
    }
    this.now.set(Date.now());
  }

  protected origin(s: SortieRow): string {
    return originLabel(s.origin, this.language(), this.eva());
  }
  protected cost(s: SortieRow): string {
    return sortieCost(s.spent);
  }
  protected pattern(p: string): string {
    return patternLabel(p, this.language());
  }
  protected parts(text: string) {
    return markWords(text, this.q());
  }
  protected since(startedAt: string): string {
    return pilotsWords(this.language(), this.eva()).thinkingFor(elapsed(startedAt, this.now()));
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
