import { Component, computed, effect, inject, Injectable, signal, untracked } from '@angular/core';
import { BxCard } from '@voidbrain/bricks/components';
import { sameValue } from '../../src/dashboard-view.ts';
import { USAGE_PAGE, usageView, type UsagePage } from '../../src/coming-up-view.ts';
import { formatDate } from '../../src/dates.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';

/**
 * F-130-T09: the recorded model calls, one page at a time (GET /api/model-usage?limit=5&before=), shared by the Model
 * usage panel and the strip's tile. Newer goes back through the pages already seen, as live.js.
 */
@Injectable({ providedIn: 'root' })
export class ModelUsage {
  private readonly session = inject(Session);
  readonly page = signal<UsagePage | null>(null, { equal: sameValue });
  readonly failed = signal(false);
  readonly busy = signal(false);
  private before: number | null = null;
  readonly back = signal<readonly (number | null)[]>([]);

  /** Reads the current page again (each feed change), or the page before `before`. */
  async load(before = this.before, back = this.back()): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const page = (await this.session.request(
        `model-usage?limit=${USAGE_PAGE}${before === null ? '' : `&before=${before}`}`,
      )) as UsagePage;
      this.before = before;
      this.back.set(back);
      this.page.set(page);
      this.failed.set(false);
    } catch {
      this.failed.set(true);
    } finally {
      this.busy.set(false);
    }
  }

  older(): void {
    const next = this.page()?.next;
    if (next !== null && next !== undefined) void this.load(next, [...this.back(), this.before]);
  }

  newer(): void {
    const back = this.back();
    if (back.length) void this.load(back[back.length - 1]!, back.slice(0, -1));
  }
}

/** F-130-T09: Model usage on /full: the page's accounting line and each call (live.js renderBudget), read again on each feed change. */
@Component({
  selector: 'nerv-usage-panel',
  imports: [BxCard],
  template: `
    <bx-card class="nerv-panel" flow [heading]="t().muTitle" headingId="dash-usage" id="usage">
      <span bx-card-meta class="mu-muted">{{
        usage.failed() ? t().muFailed : usage.page() ? usage.page()!.items.length + ' ' + t().muCalls : t().muLoading
      }}</span>
      <p>{{ view().heading }}</p>
      <p class="mu-muted mu-small">{{ t().muNote }}</p>
      <ul class="mu-rows">
        @for (r of view().rows; track r.id) {
          <li [attr.data-usage]="r.id">
            <b>{{ r.title }}</b>
            <span class="mu-muted mu-small"
              >{{ r.operation }} ·
              @let d = when(r.started);
              <time [attr.datetime]="r.started" [title]="d.full"
                ><span class="bx-sr-only">{{ d.full }}</span><span aria-hidden="true">{{ d.text }}</span></time
              ></span
            >
            @if (r.requested) {
              <span>{{ r.requested }}</span>
            }
            <span class="mu-small">{{ r.tokens }}</span>
            <span class="mu-small">{{ r.cost }}</span>
          </li>
        }
      </ul>
      <nav class="mu-pager" [attr.aria-label]="t().muPages">
        <button type="button" class="mu-btn" [disabled]="!usage.back().length || usage.busy()" (click)="usage.newer()">
          {{ t().muNewer }}
        </button>
        <button
          type="button"
          class="mu-btn"
          [disabled]="usage.page()?.next == null || usage.busy()"
          (click)="usage.older()"
        >
          {{ t().muOlder }}
        </button>
      </nav>
    </bx-card>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    .mu-muted {
      color: var(--muted);
    }
    .mu-small {
      font-size: 0.75rem;
    }
    .mu-rows {
      margin: 0;
      padding-left: 18px;
    }
    .mu-rows li {
      display: flex;
      flex-direction: column;
      margin-bottom: 8px;
      overflow-wrap: anywhere;
    }
    .mu-pager {
      display: flex;
      gap: 6px;
    }
    .mu-btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .mu-btn:hover:not(:disabled),
    .mu-btn:focus-visible {
      border-color: var(--accent);
    }
  `,
})
export class UsagePanel {
  protected readonly usage = inject(ModelUsage);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  protected readonly view = computed(() => usageView(this.usage.page(), this.language()));

  constructor() {
    const feed = inject(LiveFeed);
    effect(() => {
      feed.history(); // the page shown is read again when the feed changes
      untracked(() => void this.usage.load());
    });
  }

  protected when(iso: string): { full: string; text: string } {
    const d = formatDate(iso, this.language());
    return { full: d.full, text: `${d.short} ${d.time}` };
  }
}
