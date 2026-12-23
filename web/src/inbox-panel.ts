import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
  untracked,
} from '@angular/core';
import { BxButton, BxCard, BxListRow } from '@voidbrain/bricks/components';
import { actorLine, type Actor } from '../../src/actor.ts';
import { keyed } from '../../src/dashboard-view.ts';
import { formatDate } from '../../src/dates.ts';
import { approvalMessage, messageRow, messageWhen } from '../../src/home-view.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';

interface InboxItem {
  id: string;
  sequence: number;
  message: string;
  created: string;
  read_at?: string | null;
  /** F-173-T04: who acted, on a coding job's line. */
  actor?: Actor;
  /** The card this message is about. */
  approval?: { id: string; tool?: string };
}
interface Page {
  items: InboxItem[];
  next: number | null;
}

/** How many messages show at a time, and how many of the newest are read to count the new ones. */
const SHOWN = 3;
const NEWEST = 20;

/**
 * F-130-T17, F-130-T33: Messages on Home: the inbox (/api/inbox/history) three at a time, newest first, with Older and
 * Newer; a new one arrives by the live feed while the newest show. Rows are keyed by id. B-149: a message on screen in a
 * visible page is reported read once, so its Telegram copy is skipped; a long one only when it is opened.
 */
@Component({
  selector: 'nerv-inbox',
  imports: [BxButton, BxCard, BxListRow],
  template: `
    <bx-card [heading]="t().hmMessages" [headingLevel]="2">
      <span bx-card-meta class="acts">
        @if (fresh(); as n) {
          <span class="muted">{{ t().hmNewCount.replace('{n}', n) }}</span>
        }
        @if (before().length > 1) {
          <bx-button class="newer" size="sm" variant="secondary" [disabled]="reading()" (pressed)="page(false)">{{ t().hmNewer }}</bx-button>
        }
        @if (next() !== null) {
          <bx-button class="older" size="sm" variant="secondary" [disabled]="reading()" (pressed)="page(true)">{{ t().hmOlder }}</bx-button>
        }
      </span>
      @if (failed()) {
        <p role="alert" class="bad">{{ t().connectionError }}</p>
      }
      <div class="rows">
        @for (item of items(); track item.id) {
          @let row = short(item);
          <div [attr.data-inbox-id]="item.id">
            <bx-list-row [label]="row.text" [detail]="at(item)">
              <span bx-list-row-trailing class="acts">
                <time class="bx-sr-only" [attr.datetime]="item.created">{{ full(item.created) }}</time>
                @if (row.more) {
                  <bx-button size="sm" variant="ghost" [expanded]="open() === item.id" [ariaLabel]="(open() === item.id ? t().hmClose : t().hmRead) + ': ' + row.text" (pressed)="read(item)">{{
                    open() === item.id ? t().hmClose : t().hmRead
                  }}</bx-button>
                }
              </span>
            </bx-list-row>
            @if (open() === item.id) {
              <p class="whole">{{ item.message }}</p>
            }
          </div>
        } @empty {
          <p class="muted">{{ reading() ? t().loading : t().hmNoMessages }}</p>
        }
      </div>
    </bx-card>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    p {
      margin: 0;
      color: inherit;
      font-size: 14px;
      line-height: 1.5;
    }
    .muted {
      color: var(--muted);
      font-size: 13px;
      letter-spacing: normal;
    }
    .bad {
      color: var(--danger);
      margin-bottom: 8px;
    }
    .rows {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }
    .acts {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .whole {
      padding: 8px 12px;
      white-space: pre-line;
      overflow-wrap: anywhere;
    }
  `,
})
export class InboxPanel {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly t = this.lang.t;
  protected readonly items = signal<readonly InboxItem[]>([]);
  /** The cursors walked: the newest page, then one per Older. */
  protected readonly before = signal<readonly number[]>([0]);
  protected readonly next = signal<number | null>(null);
  protected readonly reading = signal(false);
  protected readonly failed = signal(false);
  protected readonly open = signal('');
  /** The messages that were unread when this visit first read them: they stay new while the page is open. */
  private readonly unread = signal<ReadonlySet<string>>(new Set());
  protected readonly fresh = computed(() => {
    const n = this.unread().size;
    return n >= NEWEST ? `${NEWEST}+` : n ? String(n) : '';
  });
  private readonly newest = computed(() => this.feed.history()?.newest);
  private revision = 0;
  /** B-149: the items already reported read, so each is reported once, and the ids now at least half on screen. */
  private readonly reported = new Set<string>();
  private readonly onScreen = new Set<string>();
  private observer?: IntersectionObserver;

  constructor() {
    effect(() => {
      if (this.newest() !== undefined) untracked(() => this.before().length === 1 && void this.load([0]));
    });
    const report = () => this.report();
    document.addEventListener('visibilitychange', report);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', report);
      this.observer?.disconnect();
    });
  }

  /** A card's message names the card: "Open NERV" is for the phone, and the card stands on this page. */
  protected short({ message, approval }: InboxItem) {
    if (approval?.tool) {
      const waiting = this.feed.approvals().some((a) => a.id === approval.id);
      return { text: approvalMessage(approval.tool, waiting, this.lang.lang()), more: false };
    }
    return messageRow(message);
  }
  protected at(item: InboxItem): string {
    const when = messageWhen(item.created, new Date(), this.lang.lang());
    return item.actor ? `${when} · ${this.t().actedBy}: ${actorLine(item.actor, this.lang.lang())}` : when;
  }
  protected full(created: string): string {
    return formatDate(created, this.lang.lang()).full;
  }

  private async load(before: readonly number[]): Promise<void> {
    const revision = ++this.revision;
    const first = before.length === 1;
    this.reading.set(true);
    this.failed.set(false);
    try {
      const page = (await this.session.request(
        `inbox/history?limit=${first ? NEWEST : SHOWN}` + (first ? '' : `&before=${before.at(-1)}`),
      )) as Page;
      if (revision !== this.revision) return;
      const shown = page.items.slice(0, SHOWN);
      const more = page.items.length > shown.length || page.next !== null;
      this.items.set(keyed(this.items(), shown, (i) => i.id));
      this.next.set(more ? shown.at(-1)!.sequence : null);
      this.before.set(before);
      if (first)
        this.unread.update((seen) => new Set([...seen, ...page.items.filter((i) => !i.read_at).map((i) => i.id)]));
      afterNextRender(() => this.observe(), { injector: this.injector });
    } catch {
      if (revision === this.revision) this.failed.set(true);
    } finally {
      if (revision === this.revision) this.reading.set(false);
    }
  }

  protected async page(older: boolean): Promise<void> {
    const cursor = this.next();
    this.open.set('');
    await this.load(older && cursor !== null ? [...this.before(), cursor] : this.before().slice(0, -1));
    // The pressed button may be gone (the last page, the newest one): the other one takes the focus.
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      this.host.nativeElement.querySelector<HTMLElement>('.older button, .newer button')?.focus();
    });
  }

  protected read(item: InboxItem): void {
    this.open.update((id) => (id === item.id ? '' : item.id));
    this.report();
  }

  /** B-149 review: the observer reports each row's first on-screen state, then its changes. */
  private observe(): void {
    if (typeof IntersectionObserver === 'undefined') return;
    this.observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset['inboxId']!;
          if (entry.isIntersecting) this.onScreen.add(id);
          else this.onScreen.delete(id);
        }
        this.report();
      },
      { threshold: 0.5 },
    );
    this.observer.disconnect();
    this.onScreen.clear();
    for (const row of this.host.nativeElement.querySelectorAll('[data-inbox-id]')) this.observer.observe(row);
  }

  private report(): void {
    if (document.visibilityState !== 'visible') return;
    for (const item of this.items()) {
      if (item.read_at || !this.onScreen.has(item.id) || this.reported.has(item.id)) continue;
      if (messageRow(item.message).more && this.open() !== item.id) continue;
      this.reported.add(item.id);
      this.session
        .request('inbox/' + encodeURIComponent(item.id) + '/read', { method: 'POST' })
        .catch(() => this.reported.delete(item.id));
    }
  }
}
