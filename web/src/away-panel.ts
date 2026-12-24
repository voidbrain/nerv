import { Component, computed, DestroyRef, effect, inject, model, signal } from '@angular/core';
import { BxButton, BxDisclosure } from '@voidbrain/bricks/components';
import { BxStatusRow } from '@voidbrain/bricks/patterns';
import { awayDebrief, lastReplies, seenIds, type AwayRow } from '../../src/away-view.ts';
import { nearWhen } from '../../src/dates.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';
import { Panel } from './ui.ts';

/** The last visit, kept in this browser under the old dashboard's key, so both count from the same moment. */
const VISIT = 'nerv.dashboard.lastVisit';

/**
 * F-130-T26: the "while you were away" debrief on /full, as live.js renderAway: the line that counts what ended since
 * the last visit and the reminders Pen Pen delivered, the sorties that ended (each opens in Sorties) with Misato's
 * last reply, Mark as read (the delivered reminders and the brief are read, the visit moves to now) and Hyuga's
 * latest brief, which counts as read once opened in a visible page. The words come from src/away-view.ts.
 */
@Component({
  selector: 'nerv-away-panel',
  imports: [Panel, BxButton, BxDisclosure, BxStatusRow],
  template: `
    <nerv-panel [heading]="t().awTitle" headingId="dash-away" id="away">
      <span panel-meta class="aw-muted" data-testid="aw-since">{{ t().awSince }} {{ when(since()) }}</span>
      <p class="aw-summary" data-testid="aw-summary">@for (p of debrief().parts; track $index) {<span [attr.data-tone]="p.tone">{{ p.text }}</span>}</p>
      <ul class="aw-rows">
        @for (s of debrief().rows; track s.realId) {
          <li [attr.data-away]="s.realId">
            <bx-status-row [label]="s.title" [status]="s.said" [tone]="tones[s.status]" [detail]="detail(s)">
              <bx-button
                bx-status-row-actions
                variant="ghost"
                size="sm"
                [ariaLabel]="t().awOpen + ': ' + s.title"
                (pressed)="selected.set(s.realId)"
                >{{ t().awOpen }}</bx-button
              >
            </bx-status-row>
          </li>
        }
      </ul>
      <bx-button variant="secondary" size="sm" data-testid="aw-seen" [disabled]="busy()" (pressed)="seen()">{{
        t().awSeen
      }}</bx-button>
      @if (brief(); as b) {
        <bx-disclosure
          class="aw-brief"
          data-testid="aw-brief"
          [summary]="t().awBrief + ' · ' + when(b.created)"
          [open]="briefOpen()"
          (openChange)="toggled($event)"
        >
          <pre>{{ b.message }}</pre>
        </bx-disclosure>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    .aw-muted {
      color: var(--muted);
    }
    .aw-summary {
      margin: 0 0 6px;
    }
    /* bx-status-row, bx-badge and bx-button read the Bricks tokens: map them to the workspace's. */
    nerv-panel {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-on-status: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--bg);
      --bx-control-border: var(--border);
      --bx-list-row-bg: transparent;
      --bx-list-row-border: transparent;
      --bx-list-row-detail: var(--muted);
    }
    .aw-rows {
      list-style: none;
      margin: 0 0 6px;
      padding: 0;
      overflow-wrap: anywhere;
    }
    .aw-brief {
      display: block;
      margin-top: 6px;
    }
    .aw-brief pre {
      margin: 4px 0 0;
      white-space: pre-wrap;
      font-size: 0.75rem;
    }
  `,
})
export class AwayPanel {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  /** The sortie picked in Sorties: open picks one of the ended sorties. */
  readonly selected = model<string | null>(null);
  protected readonly since = computed(() => Date.parse(this.feed.since));
  protected readonly debrief = computed(() =>
    awayDebrief(
      this.feed.sorties(),
      this.since(),
      this.feed.history()?.delivered ?? 0,
      lastReplies(this.feed.trace()),
      this.language(),
    ),
  );
  protected readonly brief = computed(() => this.feed.history()?.brief ?? null);
  /** The badge's tone hint; its words say the outcome. */
  protected readonly tones = { done: 'ok', failed: 'danger', 'stood-down': 'warn' } as const;
  protected readonly briefOpen = signal(false);
  protected readonly busy = signal(false);
  /** B-149: each brief is marked read once per page. */
  private readonly briefsRead = new Set<string>();
  private briefId: string | undefined;

  constructor() {
    // B-149 review: an open box belongs to the brief the owner opened; a newer brief arrives closed.
    effect(() => {
      const id = this.brief()?.id;
      if (id !== this.briefId) this.briefOpen.set(false);
      this.briefId = id;
    });
    const visible = () => this.readBrief();
    document.addEventListener('visibilitychange', visible);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('visibilitychange', visible));
  }

  protected when(at: number | string): string {
    return nearWhen(typeof at === 'string' ? Date.parse(at) : at, Date.now(), this.language());
  }

  /** When it ended, then Misato's last reply. */
  protected detail(s: AwayRow): string {
    return s.outcome ? `${this.when(s.ended)} · ${s.outcome}` : this.when(s.ended);
  }

  protected toggled(open: boolean): void {
    this.briefOpen.set(open);
    this.readBrief();
  }

  /** The brief the owner opened in a visible page counts as read, so its Telegram fallback is skipped. */
  private readBrief(): void {
    const b = this.brief();
    if (!b?.id || b.read_at || !this.briefOpen() || document.visibilityState !== 'visible') return;
    if (this.briefsRead.has(b.id)) return;
    this.briefsRead.add(b.id);
    this.session
      .request('inbox/' + encodeURIComponent(b.id) + '/read', { method: 'POST' })
      .catch(() => this.briefsRead.delete(b.id!));
  }

  /** Mark as read (live.js liveSeen): the reminders delivered since the visit and the brief are read; the visit is now. */
  protected async seen(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    const since = this.since();
    try {
      const ids = new Set<string>();
      let before = 0;
      for (;;) {
        const page = (await this.session.request(`inbox/history?before=${before}&limit=50`)) as {
          items?: { id: string; kind: string; created: string }[];
          next?: number;
        };
        const items = Array.isArray(page.items) ? page.items : [];
        for (const id of seenIds(items, since)) ids.add(id);
        const oldest = items.at(-1);
        if (!page.next || !oldest || Date.parse(oldest.created) <= since) break;
        before = page.next;
      }
      const briefId = this.brief()?.id;
      if (briefId) ids.add(briefId);
      await Promise.all(
        [...ids].map((id) => this.session.request('inbox/' + encodeURIComponent(id) + '/read', { method: 'POST' })),
      );
      const now = new Date().toISOString();
      try {
        localStorage.setItem(VISIT, String(Date.parse(now)));
      } catch {
        // a private window forgets it on reload
      }
      await this.feed.seen(now);
    } catch {
      // the visit stays where it was, so Mark as read can be tried again
    } finally {
      this.busy.set(false);
    }
  }
}
