import { Component, computed, effect, inject, model, signal } from '@angular/core';
import { BxButton, BxDisclosure } from '@voidbrain/bricks/components';
import { awayDebrief } from '../../src/comms-trace.ts';
import { formatDate } from '../../src/dates.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';
import { Panel } from './ui.ts';

/** The last visit on this device, under the same key as the old dashboard's Seen button (app.ts reads it at start). */
const VISIT = 'nerv.dashboard.lastVisit';

/**
 * F-130-T26: "while you were away" on /full, moved from the old dashboard (live.js renderAway): what ended since the
 * last visit with its counts, up to eight sorties to open, Mark as read (the reminders delivered since then and the
 * brief count as read, and the visit moves to now) and Hyuga's brief, read once it is opened. Words in
 * src/comms-trace.ts.
 */
@Component({
  selector: 'nerv-away-panel',
  imports: [Panel, BxButton, BxDisclosure],
  template: `
    <nerv-panel [heading]="t().awTitle" headingId="dash-away" id="away">
      <span panel-meta class="meta" data-testid="aw-since">{{ view().since }}</span>
      <p class="summary" data-testid="aw-summary">{{ view().summary }}</p>
      @for (r of view().rows; track r.id) {
        <p class="row" [attr.data-sortie]="r.id">
          <span><span class="dot" [attr.data-tone]="r.tone" aria-hidden="true"></span> {{ r.when }} · {{ r.title }}</span>
          <bx-button variant="ghost" size="sm" (pressed)="picked.set(r.id)">{{ t().awOpen }}</bx-button>
        </p>
      }
      <bx-button size="sm" data-testid="aw-seen" [disabled]="marking()" (pressed)="markRead()">{{
        t().awMarkRead
      }}</bx-button>
      @if (brief(); as b) {
        <bx-disclosure [summary]="briefSummary()" [(open)]="briefOpen" data-testid="aw-brief">
          <pre>{{ b.message }}</pre>
        </bx-disclosure>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .summary,
    .row {
      margin: 0 0 6px;
      font-size: 13px;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      overflow-wrap: anywhere;
    }
    .meta {
      font-size: 12px;
      color: var(--muted);
    }
    /* The sortie's outcome as a small square in its status colour (live.js renderAway). */
    .dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      background: var(--warn);
    }
    .dot[data-tone='ok'] {
      background: var(--ok);
    }
    .dot[data-tone='danger'] {
      background: var(--danger);
    }
    /* bx-button and bx-disclosure read the Bricks tokens: map them to the workspace's. */
    nerv-panel {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-danger: var(--danger);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-disclosure-fg: var(--accent);
      --bx-control-bg: var(--bg);
      --bx-control-fg: var(--text);
      --bx-control-border: var(--border);
    }
    pre {
      margin: 4px 0 0;
      white-space: pre-wrap;
      font-size: 12px;
    }
  `,
})
export class AwayPanel {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  /** Open picks the sortie in Sorties and its detail, as live.js's open link does. */
  readonly picked = model<string | null>(null);
  protected readonly marking = signal(false);
  protected readonly briefOpen = signal(false);
  protected readonly brief = computed(() => this.feed.history()?.brief ?? null);
  protected readonly view = computed(() =>
    awayDebrief(
      this.feed.sorties(),
      Date.parse(this.feed.since()),
      this.feed.history()?.delivered ?? 0,
      this.language.lang(),
      Date.now(),
    ),
  );
  protected readonly briefSummary = computed(() => {
    const b = this.brief();
    if (!b) return '';
    const d = formatDate(b.created, this.language.lang());
    return `${this.t().awBrief} · ${d.short} ${d.time}`;
  });
  private readonly briefsRead = new Set<string>();

  constructor() {
    // B-149: a newer brief arrives closed; the one the owner opened counts as read (once each).
    let shown: string | undefined;
    effect(() => {
      const b = this.brief();
      if (b?.id !== shown) {
        shown = b?.id;
        this.briefOpen.set(false);
      }
    });
    effect(() => {
      const b = this.brief();
      if (!this.briefOpen() || !b?.id || b.read_at || this.briefsRead.has(b.id)) return;
      this.briefsRead.add(b.id);
      this.session
        .request(`inbox/${encodeURIComponent(b.id)}/read`, { method: 'POST' })
        .catch(() => this.briefsRead.delete(b.id!));
    });
  }

  /** The reminders delivered since the last visit and the brief are read; the visit is now. */
  protected async markRead(): Promise<void> {
    if (this.marking()) return;
    this.marking.set(true);
    const since = Date.parse(this.feed.since());
    const ids = new Set<string>();
    try {
      let before = 0;
      for (;;) {
        const page = (await this.session.request(`inbox/history?before=${before}&limit=50`)) as {
          items?: { id: string; kind: string; created: string; sequence?: number }[];
          next?: number | null;
        };
        const items = Array.isArray(page.items) ? page.items : [];
        for (const item of items) if (item.kind === 'reminder' && Date.parse(item.created) > since) ids.add(item.id);
        const oldest = items.at(-1);
        if (!page.next || !oldest || Date.parse(oldest.created) <= since) break;
        before = page.next;
      }
      const brief = this.brief();
      if (brief?.id) ids.add(brief.id);
      await Promise.all(
        [...ids].map((id) => this.session.request(`inbox/${encodeURIComponent(id)}/read`, { method: 'POST' })),
      );
      const now = Date.now();
      try {
        localStorage.setItem(VISIT, String(now));
      } catch {
        // a private window forgets it on reload
      }
      await this.feed.markVisit(new Date(now).toISOString());
    } catch {
      // the visit stays where it was, so Mark as read can be tried again
    } finally {
      this.marking.set(false);
    }
  }
}
