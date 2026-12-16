import {
  afterNextRender,
  Component,
  DestroyRef,
  effect,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { messages } from './i18n';
import { keyed } from '../../src/dashboard-view.ts';
import { actorLine, type Actor } from '../../src/actor.ts';
import { Session } from './session.ts';

type Messages = { [K in keyof (typeof messages)['en']]: string };
interface InboxItem {
  id: string;
  message: string;
  read_at?: string | null;
  /** F-173-T04: who acted, on a coding job's line. */
  actor?: Actor;
}
interface Page<T> {
  items: T[];
  next: number | null;
}

/**
 * F-130-T17: the inbox of the simple page as its own component: its pages (/api/inbox/history) through the shared
 * Session of F-130-T01, rows keyed by id so an unchanged read leaves them in place, and B-149's read receipts: a row
 * at least half on screen in a visible page is reported read once. `reload` re-reads the first page; `failed` gives
 * the page's alert its text ('' clears it).
 */
@Component({
  selector: 'nerv-inbox',
  host: { style: 'display: contents' },
  template: `<section class="panel inbox"><h3>{{t().inbox}}</h3>@for(item of inbox();track item.id){<p [attr.data-inbox-id]="item.id">{{item.message}}@if(item.actor){<small class="actor">{{t().actedBy}}: {{actor(item.actor)}}</small>}</p>}@empty{<p class="hint">{{t().inboxHint}}</p>}<div role="group" data-history="inbox" [attr.aria-label]="t().inboxPages"><button class="quiet" (click)="page(false)" [disabled]="before().length===1" [attr.aria-disabled]="paging()||busy()||before().length===1">{{t().previous}}</button><button class="quiet" (click)="page(true)" [disabled]="next()===null" [attr.aria-disabled]="paging()||busy()||next()===null">{{t().next}}</button></div><div role="status">{{paging()||busy()?t().loading:t().pageReady}}</div></section>`,
})
export class InboxPanel {
  private readonly session = inject(Session);
  private readonly injector = inject(Injector);
  readonly t = input.required<Messages>();
  readonly language = input.required<string>();
  /** Changes when the page refreshes: the component re-reads its first page. */
  readonly reload = input(0);
  /** The page's own refresh runs: paging waits, as when one guard served the whole page. */
  readonly busy = input(false);
  readonly failed = output<string>();
  actor(actor: Actor): string {
    return actorLine(actor, this.language() === 'it' ? 'it' : 'en');
  }
  readonly inbox = signal<readonly InboxItem[]>([]);
  readonly before = signal([0]);
  readonly next = signal<number | null>(null);
  readonly paging = signal(false);
  private revision = 0;
  /** B-149: the items already reported read, so each is reported once. */
  private readonly readReported = new Set<string>();
  /** B-149 review: the ids of inbox items at least half on screen, from an IntersectionObserver. */
  private readonly onScreen = new Set<string>();
  private observer?: IntersectionObserver;

  constructor() {
    effect(() => {
      this.reload();
      untracked(() => void this.read([0]));
    });
    const report = () => this.reportRead();
    document.addEventListener('visibilitychange', report);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', report);
      this.observer?.disconnect();
    });
  }

  private async read(before: number[]) {
    const revision = ++this.revision;
    this.paging.set(true);
    try {
      const page = (await this.session.request(
        'inbox/history' + (before.at(-1) ? '?before=' + before.at(-1) : ''),
      )) as Page<InboxItem>;
      if (revision !== this.revision) return;
      this.inbox.set(keyed(this.inbox(), page.items, (i) => i.id));
      this.next.set(page.next);
      this.before.set(before);
      afterNextRender(() => this.observe(), { injector: this.injector });
    } catch {
      if (revision === this.revision) this.failed.emit(this.t().connectionError);
    } finally {
      if (revision === this.revision) this.paging.set(false);
    }
  }

  async page(next: boolean) {
    if (this.paging() || this.busy()) return;
    const focused = document.activeElement;
    const group = document.querySelector('[data-history=inbox]');
    const restoreFocus = focused instanceof HTMLButtonElement && group?.contains(focused);
    const stack = this.before();
    const cursor = this.next();
    if (next ? cursor === null : stack.length === 1) return;
    this.failed.emit('');
    await this.read(next ? [...stack, cursor!] : stack.slice(0, -1));
    if (restoreFocus)
      requestAnimationFrame(() => {
        if (document.activeElement === document.body || document.activeElement === focused) {
          const button = focused as HTMLButtonElement;
          (button.disabled ? group?.querySelector<HTMLButtonElement>('button:not(:disabled)') : button)?.focus();
        }
      });
  }

  /** B-149 review: watch the inbox rows now in the page; the observer reports each one's first on-screen state. */
  private observe() {
    if (typeof IntersectionObserver === 'undefined') return;
    this.observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset['inboxId'];
          if (!id) continue;
          if (entry.isIntersecting) this.onScreen.add(id);
          else this.onScreen.delete(id);
        }
        this.reportRead();
      },
      { threshold: 0.5 },
    );
    this.observer.disconnect();
    this.onScreen.clear();
    for (const row of document.querySelectorAll<HTMLElement>('.inbox [data-inbox-id]')) this.observer.observe(row);
  }

  /**
   * B-149: an inbox item the owner sees counts as read, so its Telegram fallback is skipped. Only rows at least half
   * on screen (IntersectionObserver) in a visible page; a hidden tab reports them when it becomes visible again.
   */
  private reportRead() {
    if (document.visibilityState !== 'visible') return;
    for (const item of this.inbox()) {
      if (item.read_at || !this.onScreen.has(item.id) || this.readReported.has(item.id)) continue;
      this.readReported.add(item.id);
      this.session
        .request('inbox/' + encodeURIComponent(item.id) + '/read', { method: 'POST' })
        .catch(() => this.readReported.delete(item.id));
    }
  }
}
