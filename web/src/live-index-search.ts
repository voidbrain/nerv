import { Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';
import { BxInput } from '@voidbrain/bricks/components';
import { orderHits, type LiveIndexSearchView } from '../../src/live-index.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** Waits this long after the last key before asking the index. */
const TYPE_PAUSE_MS = 300;

/**
 * F-169-T01: the search box of Work across projects: open records and steps of every project by their text, through
 * the live index's `search` (coordinator:F-036, `GET /api/live-index/search`). Results follow the queue order; one asks the card to open it in
 * the task panel.
 */
@Component({
  selector: 'nerv-live-index-search',
  imports: [BxInput],
  template: `
    <div class="search" role="search" data-testid="li-search">
      <label for="li-search-input">{{ t().liSearch }}</label>
      <bx-input
        inputId="li-search-input"
        type="search"
        [placeholder]="t().liSearchHint"
        [value]="query()"
        (valueChange)="onQuery($event)"
      />
      <div role="status" aria-live="polite" class="meta">
        @if (busy()) {
          {{ t().liSearching }}
        } @else if (view(); as v) {
          @if (v.state === 'missing') {
            <span class="warn">{{ v.reason }}</span>
          } @else if (!v.hits.length) {
            {{ t().liSearchNone }}
          }
        }
      </div>
      @if (view(); as v) {
        @if (v.state === 'ready' && v.hits.length) {
          <ul class="hits" data-testid="li-search-hits">
            @for (h of hits(); track h.ref) {
              <li>
                <button type="button" class="hit" data-testid="li-search-hit" (click)="open.emit(h.ref)">
                  <span class="ref">{{ h.ref }}</span>
                  <span class="kind">{{ h.kind === 'step' ? t().liSearchStep : t().liSearchRecord }}</span>
                  <span class="title">{{ h.title }}</span>
                  <span class="snippet">{{ h.snippet }}</span>
                </button>
              </li>
            }
          </ul>
          @if (v.truncated) {
            <p class="meta">{{ t().liSearchMore }}</p>
          }
          @if (v.skipped.length) {
            <p class="meta">{{ t().liSearchSkipped }} {{ v.skipped.join(', ') }}</p>
          }
        }
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      --bx-control-border: var(--border);
      --bx-control-fg: var(--text);
      --bx-control-bg: var(--bg);
      --bx-text-muted: var(--muted);
    }
    /* A phone or touch screen reads 16 px in every field, so iOS does not zoom in. */
    @media (max-width: 850px), (pointer: coarse) {
      :host {
        --bx-font-size-md: var(--control-font);
      }
    }
    .search {
      display: grid;
      gap: 4px;
      min-width: 0;
      margin-bottom: 8px;
    }
    label,
    .meta {
      font-size: 0.8rem;
      color: var(--muted);
    }
    label {
      margin: 0;
    }
    .warn {
      color: var(--warn);
    }
    .hits {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
      max-height: 40vh;
      overflow-y: auto;
    }
    .hit {
      display: flex;
      flex-wrap: wrap;
      gap: 2px 8px;
      width: 100%;
      text-align: start;
      padding: 4px 6px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      overflow-wrap: anywhere;
      min-width: 0;
    }
    .ref {
      font-weight: 600;
    }
    .kind,
    .snippet {
      color: var(--muted);
    }
    .snippet {
      flex-basis: 100%;
    }
  `,
})
export class LiveIndexSearch {
  /** Step ids in queue order; results follow it. */
  readonly order = input<readonly string[]>([]);
  /** A result's repo:ID; the card opens it in the task panel. */
  readonly open = output<string>();

  protected readonly t = inject(Language).t;
  private readonly session = inject(Session);
  protected readonly query = signal('');
  protected readonly busy = signal(false);
  protected readonly view = signal<LiveIndexSearchView | null>(null);
  protected readonly hits = computed(() => {
    const v = this.view();
    return v?.state === 'ready' ? orderHits(v.hits, this.order()) : [];
  });
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  protected onQuery(value: string): void {
    this.query.set(value);
    clearTimeout(this.timer);
    const q = value.trim();
    if (q.length < 2) {
      this.view.set(null);
      this.busy.set(false);
      return;
    }
    this.busy.set(true);
    this.timer = setTimeout(() => void this.search(q), TYPE_PAUSE_MS);
  }

  private async search(q: string): Promise<void> {
    let answer: LiveIndexSearchView;
    try {
      answer = (await this.session.request(
        `live-index/search?${new URLSearchParams({ q }).toString()}`,
      )) as LiveIndexSearchView;
    } catch (e) {
      answer = { state: 'missing', reason: e instanceof Error ? e.message : '' };
    }
    if (this.query().trim() !== q) return; // a newer query is on its way
    this.view.set(answer);
    this.busy.set(false);
  }
}
