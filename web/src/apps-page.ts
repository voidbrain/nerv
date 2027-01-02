import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, DestroyRef, ElementRef, inject, signal, viewChild } from '@angular/core';
import { BxBadge, BxButton, BxCard, BxDialog } from '@voidbrain/bricks/components';
import type { AppChange, AppRow, AppsAnswer } from '../../src/app-row.ts';
import {
  APPS_CHANNEL,
  appCard,
  appsIntro,
  appsWords,
  backQuestion,
  changeLines,
  fill,
  isAppAddress,
  isLoopbackHost,
  isOpeningMessage,
  isPanelAddress,
  openProblem,
  panelCard,
  stopQuestion,
  updateQuestion,
  updateResult,
  type AppQuestion,
  type OpeningAnswer,
} from '../../src/apps-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/** While an app starts, the page asks each second; else this often, and never while it is hidden. */
const EVERY_MS = 10_000;
const STARTING_MS = 1_000;
type Act = 'stop' | 'update' | 'back' | 'register';
/** A start has 60 seconds (src/apps-state.ts); a little more for the answers on the way. */
const OPEN_LIMIT_MS = 70_000;

/**
 * F-265-T05: the Apps page (/apps), the approved drawing in docs/design/F-265: a card per registered app with its state,
 * Open, Stop, and Update or Put back (F-265-T07). Names and icons come from the registration; words in src/apps-view.ts. Open on an app that runs opens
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
          @if (c.state) {
            <bx-badge bx-card-meta [tone]="c.tone">{{ c.state }}</bx-badge>
          }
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
            @if (c.open || c.opening || c.register || c.stop || c.update || c.back) {
              <div class="row">
                @if (c.open || c.opening) {
                  <bx-button variant="primary" [size]="size()" [disabled]="c.opening" data-act="open" (pressed)="open(c.id)">{{
                    c.opening ? w().opening : w().open
                  }}</bx-button>
                }
                @if (c.register) {
                  <bx-button variant="primary" [size]="size()" data-act="register" (pressed)="look(c.id)">{{
                    acting().get(c.id) === 'register' ? w().registering : w().register
                  }}</bx-button>
                }
                @if (c.stop) {
                  <bx-button [size]="size()" data-act="stop" (pressed)="stop(c.id)">{{
                    acting().get(c.id) === 'stop' ? w().stopping : w().stop
                  }}</bx-button>
                }
                @if (c.update) {
                  <bx-button [size]="size()" data-act="update" (pressed)="ask(c.id, 'update')">{{
                    acting().get(c.id) === 'update' ? w().updating : w().update
                  }}</bx-button>
                }
                @if (c.back) {
                  <bx-button [size]="size()" data-act="back" (pressed)="ask(c.id, 'back')">{{
                    acting().get(c.id) === 'back' ? w().updating : w().putBack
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
        <bx-button [variant]="asked()?.act === 'stop' ? 'danger' : 'primary'" data-testid="apps-yes" (pressed)="yes()">{{
          asked()?.yes
        }}</bx-button>
      </div>
    </bx-dialog>
    <bx-dialog [dismissible]="true" [open]="!!changed()" [heading]="changed()?.heading ?? ''" (closed)="leave()">
      @if (changed(); as c) {
        <p>{{ w().registerText }}</p>
        <dl>
          @for (line of c.lines; track $index) {
            <dt>{{ line.label }}</dt>
            <dd>{{ line.value }}</dd>
          }
        </dl>
        <p data-testid="apps-same">{{ c.change.sameWay ? w().registerSame : w().registerOther }}</p>
        <p role="status" data-testid="apps-code">{{ c.code ? codeText(c.code) : '' }}</p>
      }
      <div class="row" bx-dialog-actions>
        <bx-button data-testid="apps-register-no" (pressed)="leave()">{{ w().cancel }}</bx-button>
        <bx-button variant="primary" [disabled]="!!changed()?.asks" data-testid="apps-register" (pressed)="register()">{{
          w().registerYes
        }}</bx-button>
      </div>
    </bx-dialog>
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--bx-space-3);
      inline-size: 100%;
      max-inline-size: 1360px;
      margin-inline: auto;
      min-inline-size: 0;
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
    dl {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: var(--bx-space-1) var(--bx-space-3);
      margin-block: var(--bx-space-3);
      font-size: var(--bx-font-size-sm);
    }
    dt {
      color: var(--muted);
    }
    dd {
      margin: 0;
      color: var(--text);
      overflow-wrap: anywhere;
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
  /** What was asked of each app and is not answered yet: a second tap on the same app does nothing. */
  protected readonly acting = signal<ReadonlyMap<string, Act>>(new Map());
  protected readonly asked = signal<(AppQuestion & { id: string; act: Exclude<Act, 'register'> }) | null>(null);
  /** B-665-T01: a changed app as it would be registered; `code`: the Mac asks now, with these digits. */
  protected readonly changed = signal<{
    id: string;
    name: string;
    heading: string;
    change: AppChange;
    lines: { label: string; value: string }[];
    code?: string;
    asks?: AbortController;
  } | null>(null);
  /** Apps that are updated or put back, and since when: a read that began later says once how it ended. */
  private readonly updating = new Map<string, number>();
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

  protected readonly cards = computed(() => [
    ...(this.answer()?.apps ?? []).map((row) => {
      const card = appCard(row, this.language.lang(), this.onMac);
      const opening = this.onMac && (row.state === 'starting' || this.pending().has(row.id));
      return { ...card, opening, open: card.open && !opening };
    }),
    ...(this.answer()?.panels ?? []).map((p) => ({ ...panelCard(p, this.language.lang()), opening: false })),
  ]);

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
      this.changed()?.asks?.abort();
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
        this.sayUpdates(began);
      } catch (e) {
        this.failure.set(`${this.w().failed} ${this.why(e)}`);
      } finally {
        this.reading = null;
      }
      const soon =
        this.pending().size > 0 || this.answer()?.apps.some((a) => a.state === 'starting' || a.state === 'updating');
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
    const panel = this.answer()?.panels?.find((p) => `panel-${p.id}` === id);
    if (panel) {
      if (isPanelAddress(panel.address)) window.open(panel.address, '_blank', 'noopener,noreferrer');
      return;
    }
    const row = this.row(id);
    // A second tap can come before Open is drawn as disabled.
    if (!row || !isAppAddress(row.address) || this.pending().has(id)) return;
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

  private sayUpdates(began: number): void {
    for (const row of this.answer()?.apps ?? []) {
      const since = this.updating.get(row.id);
      if (row.state === 'updating') this.updating.set(row.id, since ?? began);
      else if (since !== undefined && since <= began) {
        this.updating.delete(row.id);
        this.said.set(updateResult(row, this.language.lang()));
      }
    }
  }

  protected ask(id: string, act: 'update' | 'back'): void {
    const row = this.row(id);
    if (!row || this.acting().has(id)) return;
    const question = act === 'update' ? updateQuestion : backQuestion;
    this.asked.set({ id, act, ...question(row, this.language.lang()) });
  }
  protected yes(): void {
    const asked = this.asked();
    this.asked.set(null);
    if (asked?.act === 'stop') void this.stop(asked.id, true);
    else if (asked) void this.update(asked.id, asked.act);
  }

  /** One request about an app, and then the list as it is after it. */
  private async act(id: string, act: Act, body = '{}'): Promise<unknown> {
    this.said.set('');
    this.acting.update((all) => new Map(all).set(id, act));
    try {
      await this.session.request(`apps/${id}/${act}`, { method: 'POST', body });
      // It can end before the next read: then that read says how.
      if (act !== 'stop') this.updating.set(id, performance.now());
      return undefined;
    } catch (e) {
      return e;
    } finally {
      await this.readAgain();
      this.acting.update((all) => new Map([...all].filter(([other]) => other !== id)));
    }
  }
  /** The tapped button is gone, so the focus goes to what happened. */
  private sayHere(text: string): void {
    this.said.set(text);
    this.notice().nativeElement.focus();
  }

  private async update(id: string, act: 'update' | 'back'): Promise<void> {
    const failed = await this.act(id, act);
    const row = this.row(id);
    const [w, name] = [this.w(), row?.name ?? id];
    if (failed) {
      const why = row?.busy ? fill(w.notUpdated, { why: w.failures.busy }) : this.why(failed);
      this.said.set(fill(w.updateRefused, { name, why }));
    } else this.sayHere(this.said() || fill(act === 'update' ? w.updateBegun : w.backBegun, { name }));
  }

  protected codeText(code: string): string {
    return fill(this.w().registerCode, { code });
  }

  /** Shows what a changed app would run. Nothing is registered before the yes at the Mac. */
  protected async look(id: string): Promise<void> {
    const row = this.row(id);
    if (!row || this.acting().has(id)) return;
    this.said.set('');
    const [w, name] = [this.w(), row.name];
    try {
      const { change } = (await this.session.request(`apps/${id}/register`)) as { change: AppChange };
      const lines = changeLines(change, this.language.lang());
      this.changed.set({ id, name, heading: fill(w.registerHeading, { name }), change, lines });
    } catch (e) {
      this.said.set(fill(w.registerFailed, { name, why: this.why(e) }));
      await this.readAgain();
    }
  }

  /** Cancel also takes the question back: a yes at the Mac after it registers nothing. */
  protected leave(): void {
    this.changed()?.asks?.abort();
    this.changed.set(null);
  }

  protected async register(): Promise<void> {
    const shown = this.changed();
    if (!shown || shown.asks || this.acting().has(shown.id)) return;
    const { id, name, change } = shown;
    const asks = new AbortController();
    this.changed.set({ ...shown, asks });
    const send = (body: object) =>
      this.session.request(`apps/${id}/register`, {
        method: 'POST',
        body: JSON.stringify(body),
        signal: asks.signal,
      });
    const mark = (act?: Act) =>
      this.acting.update((all) => new Map([...all].filter(([other]) => other !== id).concat(act ? [[id, act]] : [])));
    mark('register');
    let text: string;
    try {
      const { question, code } = (await send({ seen: change.seen })) as { question: string; code: string };
      this.changed.update((now) => (now?.asks === asks ? { ...now, code } : now));
      await send({ seen: change.seen, question });
      text = fill(this.w().registered, { name });
    } catch (e) {
      text = fill(this.w().registerFailed, { name, why: this.why(e) });
    }
    await this.readAgain();
    mark();
    if (asks.signal.aborted) return;
    this.changed.set(null);
    this.sayHere(text);
  }

  protected async stop(id: string, anyway = false): Promise<void> {
    // Its button is not disabled meanwhile: it would lose the focus, and the dialog could not give it back.
    if (this.acting().has(id)) return;
    const failed = await this.act(id, 'stop', anyway ? '{"anyway":true}' : '{}');
    const row = this.row(id);
    const [w, name] = [this.w(), row?.name ?? id];
    if (!failed)
      return this.sayHere(`${fill(row?.runs === 'always' ? w.stoppedAlways : w.stopped, { name })} ${w.keepTab}`);
    // 409: NERV did nothing. When something could be lost, the owner is asked once more.
    const refused = !anyway && row && failed instanceof RequestError && failed.status === 409;
    const text = refused ? stopQuestion(row, this.language.lang()) : '';
    if (text) this.asked.set({ id, act: 'stop', heading: fill(w.stopHeading, { name }), text, yes: w.stopAnyway });
    else this.said.set(fill(w.stopFailed, { name, why: this.why(failed) }));
  }
}
