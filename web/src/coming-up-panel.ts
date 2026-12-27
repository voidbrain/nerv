import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { sameValue } from '../../src/dashboard-view.ts';
import { queuedLine, remindersLine, type QueueStatus } from '../../src/coming-up-view.ts';
import { formatDate } from '../../src/dates.ts';
import { nextAt } from '../../src/needs-view.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';
import { RemindersPanel } from './reminders-panel.ts';
import { Panel } from './ui.ts';

/**
 * F-130-T09: Coming up on /full: the requests waiting for a runner (GET /api/queue, each with Cancel), the reminders
 * delivered in the last 24 hours and not done (each with Done, which also stops the Telegram copy), then the next
 * reminders, as live.js renderNext. The queue is read again on each feed change; the reminders come with the feed.
 */
@Component({
  selector: 'nerv-coming-up',
  imports: [Panel, RemindersPanel],
  template: `
    <nerv-panel [heading]="t().cuTitle" headingId="dash-next" id="next">
      <span panel-meta class="cu-muted">{{ line() }}</span>
      @if (queued().length) {
        <h3 class="cu-head">{{ t().cuQueued }}</h3>
        <ul class="cu-rows">
          @for (q of queued(); track q.id) {
            <li [attr.data-queued]="q.id">
              <span
                ><b>{{ q.title }}</b> <span class="cu-muted">{{ ahead(q.ahead) }}</span></span
              >
              <button type="button" class="cu-btn" [disabled]="busy()" [attr.aria-label]="t().cuCancel + ': ' + q.title" (click)="cancel(q.id)">
                {{ t().cuCancel }}
              </button>
            </li>
          }
        </ul>
      }
      @if (recent().length) {
        <h3 class="cu-head">{{ t().cuDelivered }}</h3>
        <ul class="cu-rows">
          @for (r of recent(); track r.id) {
            <li [attr.data-recent]="r.id">
              <span
                >@let d = at(r.due);<time [attr.datetime]="r.due" [title]="d.full"
                  ><span class="bx-sr-only">{{ d.full }}</span><b aria-hidden="true">{{ d.text }}</b></time
                >
                {{ r.title }}</span
              >
              <button type="button" class="cu-btn" [disabled]="busy()" [attr.aria-label]="t().cuDone + ': ' + r.title" (click)="done(r.id)">
                {{ t().cuDone }}
              </button>
            </li>
          }
        </ul>
      }
      <nerv-reminders [embedded]="true" />
      <p role="status" class="cu-danger">{{ problem() }}</p>
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    .cu-muted {
      color: var(--muted);
    }
    .cu-danger {
      color: var(--danger);
      margin: 0;
    }
    .cu-head {
      margin: 6px 0 2px;
      font-size: 0.75rem;
      color: var(--muted);
    }
    nerv-reminders {
      display: block;
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-focus: var(--accent);
      --bx-danger: var(--danger);
      --bx-control-bg: var(--panel2);
      --bx-control-fg: var(--text);
      --bx-control-border: var(--border);
      --bx-list-row-bg: var(--panel2);
      --bx-list-row-border: var(--border);
      --bx-list-row-detail: var(--muted);
    }
    .cu-rows {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .cu-rows li {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 3px 0;
      overflow-wrap: anywhere;
    }
    .cu-btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .cu-btn:hover:not(:disabled),
    .cu-btn:focus-visible {
      border-color: var(--accent);
    }
  `,
})
export class ComingUp {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  private readonly queue = signal<QueueStatus | null>(null, { equal: sameValue });
  protected readonly queued = computed(() => this.queue()?.queued ?? []);
  protected readonly reminders = computed(() => this.feed.history()?.reminders ?? []);
  protected readonly recent = computed(() => this.feed.history()?.recent ?? []);
  protected readonly line = computed(() =>
    remindersLine(this.reminders().length, this.feed.history()?.pending ?? 0, this.language()),
  );
  protected readonly busy = signal(false);
  protected readonly problem = signal('');

  constructor() {
    effect(() => {
      this.feed.history(); // read again when the feed changes
      untracked(() => void this.readQueue());
    });
  }

  protected at(due: string): { text: string; full: string } {
    return { text: nextAt(due, Date.now(), this.language()), full: formatDate(due, this.language()).full };
  }
  protected ahead(n: number): string {
    return queuedLine(n, this.language());
  }

  private async readQueue(): Promise<void> {
    try {
      this.queue.set((await this.session.request('queue')) as QueueStatus);
    } catch {
      // The queue is a hint: Coming up keeps the last one read.
    }
  }

  protected cancel(id: string): Promise<void> {
    return this.act('queue/' + id, { method: 'DELETE' }, this.t().cuCancelFailed);
  }
  protected done(id: string): Promise<void> {
    return this.act('reminders/' + id + '/done', { method: 'POST' }, this.t().cuDoneFailed);
  }

  private async act(path: string, init: RequestInit, failed: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.session.request(path, init);
      this.problem.set('');
    } catch (e) {
      this.problem.set(`${failed} ${(e as Error).message}`);
    } finally {
      this.busy.set(false);
      await this.readQueue();
      void this.feed.refresh();
    }
  }
}
