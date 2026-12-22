import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { BxBadge, BxButton, BxCard, BxDialog } from '@voidbrain/bricks/components';
import type { AppRow, AppsAnswer } from '../../src/app-row.ts';
import {
  APPS_CHANNEL,
  appCard,
  appsIntro,
  appsWords,
  fill,
  isAppAddress,
  isLoopbackHost,
  isOpeningMessage,
  openProblem,
  stopQuestion,
  type OpeningAnswer,
} from '../../src/apps-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/** While an app starts, the page asks each second; else this often, and never while it is hidden. */
const EVERY_MS = 10_000;
const STARTING_MS = 1_000;
/** A start has 60 seconds (src/apps-state.ts); a little more for the answers on the way. */
const OPEN_LIMIT_MS = 70_000;

/**
 * F-265-T05: the Apps page (/apps), the approved drawing in docs/design/F-265: a card per registered app with its state,
 * Open and Stop. Names and icons come from the registration; words in src/apps-view.ts. Open on an app that runs opens
 * its own address; on one that is off it opens NERV's waiting page at the tap, then starts the app from here, so a link
 * to the waiting page starts nothing. An opened page gets no opener, no referrer and no sign-in.
 */
@Component({
  selector: 'nerv-apps-page',
  imports: [BxBadge, BxButton, BxCard, BxDialog, NgTemplateOutlet],
  template: `
    <div>
      <h2>{{ w().title }}</h2>
      @if (answer(); as a) {
        <p class="muted" data-testid="apps-intro">{{ intro(a) }}</p>
      }
      <p #notice class="notice" role="status" tabindex="-1" data-testid="apps-notice">{{ said() }}</p>
    </div>
    @if (failure(); as text) {
      <p role="alert" class="failed" data-testid="apps-failed">{{ text }}</p>
    } @else if (!answer()) {
      <p class="muted" role="status">{{ w().loading }}</p>
    }
    <div class="grid" data-testid="apps">
      @for (c of cards(); track c.id) {
        <bx-card quiet compact stretch [heading]="c.heading" [headingLevel]="3" [attr.data-app]="c.id">
          <bx-badge bx-card-meta [tone]="c.tone">{{ c.state }}</bx-badge>
          <div class="line">
            <div>
              @if (c.what) {
                <p>{{ c.what }}</p>
              }
              <p class="muted">{{ c.note }}</p>
            </div>
            @if (phone()) {
              <ng-container [ngTemplateOutlet]="buttons" />
            }
          </div>
          @if (!phone()) {
            <ng-container ngProjectAs="[bx-card-grow]" [ngTemplateOutlet]="buttons" />
          }
          <ng-template #buttons>
            @if (c.open || c.opening || c.stop) {
              <div class="row">
                @if (c.open || c.opening) {
                  <bx-button variant="primary" [size]="size()" [disabled]="c.opening" data-act="open" (pressed)="open(c.id)">{{
                    c.opening ? w().opening : w().open
                  }}</bx-button>
                }
                @if (c.stop) {
                  <bx-button [size]="size()" data-act="stop" (pressed)="stop(c.id)">{{
                    stopping() === c.id ? w().stopping : w().stop
                  }}</bx-button>
                }
              </div>
            }
          </ng-template>
        </bx-card>
      }
    </div>
    @if (answer()?.mac && !cards().length) {
      <p class="muted">{{ w().none }}</p>
    }
    <bx-dialog [dismissible]="true" [open]="!!asked()" [heading]="asked()?.heading ?? ''" (closed)="asked.set(null)">
      <p>{{ asked()?.text }}</p>
      <div class="row" bx-dialog-actions>
        <bx-button (pressed)="asked.set(null)">{{ w().cancel }}</bx-button>
        <bx-button variant="danger" data-testid="apps-stop-anyway" (pressed)="stopAnyway()">{{ w().stopAnyway }}</bx-button>
      </div>
    </bx-dialog>
  `,
  styles: `
    /* The Bricks pieces read the Bricks tokens: map them to the workspace's. */
    :host {
      display: grid;
      gap: var(--bx-space-3);
      inline-size: 100%;
      max-inline-size: 1360px;
      margin-inline: auto;
      min-inline-size: 0;
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-info: var(--info);
      --bx-on-status: var(--on-danger);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel);
      --bx-surface-sunken: var(--bg);
      --bx-card-bg: var(--panel);
      --bx-card-fg: var(--text);
      --bx-card-border: var(--border);
      --bx-control-border: var(--border);
      --bx-dialog-bg: var(--panel);
      --bx-dialog-fg: var(--text);
      --bx-dialog-border: var(--border);
    }
    h2 {
      margin: 0;
      color: var(--text);
      font-size: 18px;
      letter-spacing: normal;
    }
    p {
      margin: 0;
      color: var(--text);
    }
    p.muted {
      color: var(--muted);
      font-size: var(--bx-font-size-sm);
    }
    /* Always there, also empty: a line that appears with its text may not be read out, and cannot take the focus. */
    .notice {
      font-size: var(--bx-font-size-sm);
    }
    .notice:not(:empty) {
      margin-block-start: var(--bx-space-1);
    }
    p.failed {
      color: var(--danger);
    }
    .grid {
      display: grid;
      gap: var(--bx-space-3);
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 250px), 1fr));
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: var(--bx-space-2);
    }
    /* On the phone the buttons stand beside the text, at its foot. */
    .line {
      display: flex;
      align-items: end;
      justify-content: space-between;
      gap: var(--bx-space-2);
    }
    .line > div:first-child {
      align-self: start;
      min-inline-size: 0;
    }
    .line > .row {
      flex: none;
      justify-content: end;
      max-inline-size: 60%;
    }
  `,
})
export class AppsPage {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly notice = viewChild.required<ElementRef<HTMLElement>>('notice');
  protected readonly w = computed(() => appsWords(this.language.lang()));
  protected readonly answer = signal<AppsAnswer | null>(null);
  protected readonly failure = signal('');
  protected readonly said = signal('');
  protected readonly stopping = signal<string | null>(null);
  protected readonly asked = signal<{ id: string; heading: string; text: string } | null>(null);
  private readonly narrow = matchMedia('(max-width: 640px)');
  protected readonly phone = signal(this.narrow.matches);
  protected readonly size = computed(() => (this.phone() ? 'lg' : 'sm'));
  private readonly onMac = isLoopbackHost(location.hostname);
  /** Apps this page was asked to open and that do not run yet: the tap's id, when the start was answered, when to give up. */
  private readonly pending = signal<ReadonlyMap<string, { tap: string; started: number; until: number }>>(new Map());
  /** What each waiting tab was told last, by the tap's id, for a tab that asks late. */
  private readonly told = new Map<string, OpeningAnswer>();
  private readonly channel = new BroadcastChannel(APPS_CHANNEL);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private reading: Promise<void> | null = null;
  private ended = false;

  protected readonly cards = computed(() =>
    (this.answer()?.apps ?? []).map((row) => {
      const card = appCard(row, this.language.lang(), this.onMac);
      const opening = this.onMac && (row.state === 'starting' || this.pending().has(row.id));
      return { ...card, opening, open: card.open && !opening };
    }),
  );

  constructor() {
    const width = () => this.phone.set(this.narrow.matches);
    this.narrow.addEventListener('change', width);
    const visible = () => {
      if (!document.hidden) void this.read();
    };
    document.addEventListener('visibilitychange', visible);
    this.channel.onmessage = (e: MessageEvent<unknown>) => {
      if (!isOpeningMessage(e.data) || !('ask' in e.data)) return;
      const last = this.told.get(e.data.ask);
      if (last) this.channel.postMessage(last);
    };
    inject(DestroyRef).onDestroy(() => {
      this.ended = true;
      clearTimeout(this.timer);
      this.channel.close();
      this.narrow.removeEventListener('change', width);
      document.removeEventListener('visibilitychange', visible);
    });
    void this.read();
  }

  protected intro(answer: AppsAnswer): string {
    return appsIntro(answer, this.language.lang(), this.onMac);
  }

  private row(id: string): AppRow | undefined {
    return this.answer()?.apps.find((a) => a.id === id);
  }

  /** A read that began after this call: one already on its way can still say how it was before a start or a stop. */
  private async readAgain(): Promise<void> {
    await this.reading;
    await this.read();
  }

  /** Reads the list, tells the waiting tabs, and plans the next read. One read at a time. */
  private read(): Promise<void> {
    clearTimeout(this.timer);
    this.reading ??= (async () => {
      const began = performance.now();
      try {
        this.answer.set((await this.session.request('apps')) as AppsAnswer);
        this.failure.set('');
        this.tell(began);
      } catch (e) {
        this.failure.set(`${this.w().failed} ${this.why(e)}`);
      } finally {
        this.reading = null;
      }
      const soon = this.pending().size > 0 || this.answer()?.apps.some((a) => a.state === 'starting');
      if (this.ended || (document.hidden && !this.pending().size)) return;
      this.timer = setTimeout(() => void this.read(), soon ? STARTING_MS : EVERY_MS);
    })();
    return this.reading;
  }

  private why(e: unknown): string {
    if (!(e instanceof RequestError)) return String(e);
    return e.status === 0 ? this.w().offline : e.message;
  }

  /** Each app that a tab waits for: it runs, it will not, or it may still. */
  private tell(began: number): void {
    for (const [id, { tap, started, until }] of this.pending()) {
      if (began < started) continue;
      const row = this.row(id);
      if (row?.state === 'running') this.finish(id, { tap, name: row.name, state: 'go', address: row.address });
      else {
        const why = openProblem(row, this.language.lang()) || (performance.now() > until ? this.w().noAnswer : '');
        if (why) this.finish(id, { tap, name: row?.name ?? id, state: 'failed', why });
      }
    }
  }

  private finish(id: string, message: OpeningAnswer): void {
    this.pending.update((all) => new Map([...all].filter(([other]) => other !== id)));
    this.told.set(message.tap, message);
    this.channel.postMessage(message);
    if ('why' in message) this.said.set(fill(this.w().startFailed, { name: message.name, why: message.why }));
  }

  protected async open(id: string): Promise<void> {
    const row = this.row(id);
    if (!row || !isAppAddress(row.address)) return;
    this.said.set('');
    if (row.kind === 'site' || row.state === 'running') {
      window.open(row.address, '_blank', 'noopener,noreferrer');
      return;
    }
    const tap = crypto.randomUUID();
    this.told.set(tap, { tap, name: row.name, state: 'waiting' });
    // Until the start is answered no read counts, and a second tap opens no second tab.
    this.pending.update((all) => new Map(all).set(id, { tap, started: Infinity, until: Infinity }));
    // The tab opens at the tap, before anything is asked, or the browser would block it.
    window.open(`/apps/open?tap=${tap}&lang=${this.language.lang()}`, '_blank', 'noopener');
    try {
      await this.session.request(`apps/${id}/start`, { method: 'POST', body: '{}' });
      const started = performance.now();
      this.pending.update((all) => new Map(all).set(id, { tap, started, until: started + OPEN_LIMIT_MS }));
      await this.readAgain();
    } catch (e) {
      await this.readAgain();
      const now = this.row(id);
      const why = (now && now.state !== 'off' && openProblem(now, this.language.lang())) || this.why(e);
      this.finish(id, { tap, name: row.name, state: 'failed', why });
    }
  }

  protected async stop(id: string, anyway = false): Promise<void> {
    // Its button is not disabled meanwhile: it would lose the focus, and the dialog could not give it back.
    if (this.stopping()) return;
    const name = this.row(id)?.name ?? id;
    this.said.set('');
    this.stopping.set(id);
    try {
      await this.session.request(`apps/${id}/stop`, { method: 'POST', body: anyway ? '{"anyway":true}' : '{}' });
      await this.readAgain();
      const w = this.w();
      const text = this.row(id)?.runs === 'always' ? w.stoppedAlways : w.stopped;
      this.said.set(`${fill(text, { name })} ${w.keepTab}`);
      // Its Stop button is gone, so the focus goes to what happened.
      this.notice().nativeElement.focus();
    } catch (e) {
      await this.readAgain();
      const row = this.row(id);
      // 409: NERV did nothing. When something could be lost, the owner is asked once more.
      const text =
        !anyway && row && e instanceof RequestError && e.status === 409 ? stopQuestion(row, this.language.lang()) : '';
      if (text) this.asked.set({ id, heading: fill(this.w().stopHeading, { name }), text });
      else this.said.set(fill(this.w().stopFailed, { name, why: this.why(e) }));
    } finally {
      this.stopping.set(null);
    }
  }

  protected stopAnyway(): void {
    const id = this.asked()?.id;
    this.asked.set(null);
    if (id) void this.stop(id, true);
  }
}
