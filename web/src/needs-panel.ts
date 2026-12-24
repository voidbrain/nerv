import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { BxSwipeConfirm } from '@voidbrain/bricks/components';
import { askedAgo, expiresIn, needCards, type NeedCard } from '../../src/needs-view.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';
import { SteadyCards } from './steady-cards.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

type Decision = 'approve' | 'reject' | 'edit' | 'use-fix';

/** The longest the buttons wait for the refreshed list after a decision. */
const LOCK_MS = 5000;

/**
 * F-130-T05: Misato's apartment on /full: each card that needs the owner, with its action, Sync Ratio, the MAGI votes,
 * why it stopped and when it expires; several facts of one sortie make one memory card. A decision posts to
 * /api/approvals/:id (the service applies its Scrolls) and the feed re-reads. Keys as on the old page: a approves, r
 * rejects, each pressed twice within 5 seconds (the focused card, else the first); any other key disarms.
 * B-599: one decision at a time, until the refreshed list is there; a card that has just moved takes no press.
 * F-191-T10: on a phone the Land card is a swipe (Bricks) that stands in for Approve once; Approve on a wide screen.
 */
@Component({
  selector: 'nerv-needs-panel',
  imports: [Panel, BxSwipeConfirm],
  host: { '(document:keydown)': 'key($event)', '(pointerdown)': 'steady.began($event)' },
  template: `
    <nerv-panel [heading]="t().ndTitle" headingId="dash-needs" id="needs">
      <span panel-meta class="nd-meta">{{ cards().length }}</span>
      @for (c of cards(); track c.id) {
        <article class="nd-card" [attr.data-card]="c.id" [attr.data-pattern]="c.pattern" [class.nd-armed]="armed()?.id === c.id" tabindex="-1">
          <p class="nd-row">
            <b class="nd-what">{{ c.kind === 'memory' ? t().ndRemember : c.tool }}</b>
            <span class="nd-badge">{{ t().ndPattern }} {{ c.pattern }}</span>
          </p>
          <p class="nd-meta">{{ c.sortie }} · {{ c.sortieTitle }}</p>
          @if (c.kind === 'single') {
            <pre class="nd-args">{{ eva() ? c.tool + ' ' : '' }}{{ c.args }}</pre>
            @if (c.fix) {
              <p class="nd-small">
                {{ t().ndFix }} <strong>{{ c.fix }}</strong>
                <button type="button" class="nd-btn" [disabled]="busy()" (click)="decide([c.id], 'use-fix')">{{ t().ndUseFix }}</button>
              </p>
            }
            <dl class="nd-kv">
              <dt>{{ t().ndEffect }}</dt>
              <dd>
                {{ c.effect }}
                @if (c.undo) {
                  · <span class="nd-undo">{{ t().ndUndo }} {{ c.undo }}</span>
                } @else if (c.undo === null) {
                  · <span class="nd-undo nd-danger">{{ t().ndNoUndo }}</span>
                }
              </dd>
              @if (c.sync; as s) {
                <dt>{{ t().ndSync }}</dt>
                <dd><b [class.nd-ok]="s.ok" [class.nd-warn]="!s.ok">{{ s.value }}%</b> = {{ s.formula }}</dd>
              }
            </dl>
            <p class="nd-verdicts">
              @for (v of c.verdicts; track v.label) {
                <span class="nd-chip" [attr.data-vote]="v.vote" [attr.title]="v.reason">{{ v.label }} {{ v.mark }}</span>
              }
            </p>
          } @else {
            <ul class="nd-facts">
              @for (f of c.facts; track f.id) {
                <li>
                  <span>{{ f.text }}@if (f.fix) { · {{ t().ndFix }} <strong>{{ f.fix }}</strong>}</span>
                  <span class="nd-acts">
                    @if (f.fix) {
                      <button type="button" class="nd-btn" [disabled]="busy()" (click)="decide([f.id], 'use-fix')">{{ t().ndUseFix }}</button>
                    }
                    <button type="button" class="nd-btn" [disabled]="busy()" [attr.aria-label]="t().ndEdit + ': ' + f.text" (click)="decide([f.id], 'edit')">{{ t().ndEdit }}</button>
                    <button type="button" class="nd-btn nd-danger" [disabled]="busy()" [attr.aria-label]="t().ndRemove + ': ' + f.text" (click)="decide([f.id], 'reject')">{{ t().ndRemove }}</button>
                  </span>
                </li>
              }
            </ul>
          }
          <p class="nd-why"><b>{{ t().ndWhy }}</b> {{ c.reason }}</p>
          @if (c.kind === 'single') {
            @let left = expiry(c.expires);
            <p class="nd-meta nd-row">
              @if (c.asked !== undefined) {
                <span class="nd-asked">{{ ago(c.asked) }}</span>
              }
              <span [class.nd-warn]="left.soon">{{ t().ndExpires }} {{ left.text }} · {{ t().ndNever }}</span>
            </p>
          }
          @if (armed()?.id === c.id) {
            <p class="nd-meta nd-warn" role="status">{{ armed()!.decision === 'approve' ? t().ndArmApprove : t().ndArmReject }}</p>
          }
          <p class="nd-acts">
            @if (c.kind === 'single') {
              @if (c.approveOnlyIn) {
                <!-- Owner 2026-12-14, "disable or hide, but keep it": only a Telegram tap turns a lane on. -->
                <button type="button" class="nd-btn nd-primary" disabled [attr.aria-describedby]="'nd-only-' + c.id">{{ t().ndApprove }}</button>
                <span class="nd-meta" [id]="'nd-only-' + c.id">{{ c.approveOnlyIn }}</span>
              } @else {
                @if (c.land) {
                  <!-- On a phone the Land card is a swipe (Bricks), its button the tap; Approve on a wide screen. -->
                  <bx-swipe-confirm
                    class="nd-swipe"
                    [label]="t().ndLand.replace('{pr}', '#' + c.land)"
                    [hint]="t().ndSwipeLand"
                    [disabled]="busy()"
                    (confirm)="decide([c.id], 'approve')"
                  />
                }
                <button type="button" class="nd-btn nd-primary" [class.nd-wide]="c.land" [disabled]="busy()" aria-keyshortcuts="a" (click)="decide([c.id], 'approve')">{{ t().ndApprove }}</button>
              }
              <button type="button" class="nd-btn" [disabled]="busy()" (click)="decide([c.id], 'edit')">{{ t().ndEditMisato }}</button>
              <button type="button" class="nd-btn nd-danger" [disabled]="busy()" aria-keyshortcuts="r" (click)="decide([c.id], 'reject')">{{ t().ndReject }}</button>
            } @else {
              <button type="button" class="nd-btn nd-primary" [disabled]="busy()" aria-keyshortcuts="a" (click)="decide(c.ids, 'approve')">{{ t().ndApproveAll }}</button>
              <button type="button" class="nd-btn nd-danger" [disabled]="busy()" aria-keyshortcuts="r" (click)="decide(c.ids, 'reject')">{{ t().ndRemoveAll }}</button>
            }
          </p>
        </article>
      } @empty {
        <p class="nd-meta">{{ t().ndNone }}</p>
      }
      <p role="status" class="nd-meta" [class.nd-danger]="note()?.bad">{{ note()?.text ?? '' }}</p>
      @if (cards().length) {
        <p class="nd-meta nd-small nd-keys">
          {{ t().ndKeys }} <kbd>a</kbd> {{ t().ndKeyA }} · <kbd>r</kbd> {{ t().ndKeyR }} · <kbd>/</kbd> {{ t().ndKeyFind }}
        </p>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    .nd-card {
      border: 1px solid var(--border);
      border-left: 3px solid var(--muted);
      border-radius: 4px;
      padding: 8px;
      margin: 0 0 8px;
      background: var(--panel2);
    }
    .nd-card[data-pattern='blue'] {
      border-left-color: var(--accent);
    }
    .nd-card[data-pattern='orange'] {
      border-left-color: var(--warn);
    }
    /* The Land card's swipe shows on a phone only, where it stands in for Approve once. */
    .nd-swipe {
      display: none;
    }
    @media (max-width: 640px) {
      .nd-swipe {
        display: block;
        margin-block-end: 6px;
      }
      .nd-wide {
        display: none;
      }
    }
    .nd-card.nd-armed {
      outline: 2px solid var(--warn);
    }
    .nd-card p {
      margin: 4px 0;
    }
    .nd-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .nd-badge {
      color: var(--muted);
      font-size: 0.75rem;
      text-transform: uppercase;
    }
    .nd-meta {
      color: var(--muted);
    }
    .nd-keys kbd {
      font: inherit;
    }
    .nd-small {
      font-size: 0.8rem;
    }
    .nd-ok {
      color: var(--ok);
    }
    .nd-warn {
      color: var(--warn);
    }
    .nd-danger {
      color: var(--danger);
    }
    .nd-args {
      margin: 4px 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      font-size: 0.75rem;
      color: var(--text);
    }
    .nd-kv {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 2px 8px;
      margin: 4px 0;
    }
    .nd-kv dt {
      color: var(--muted);
    }
    .nd-kv dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .nd-verdicts {
      display: flex;
      gap: 4px;
      flex-wrap: wrap;
    }
    .nd-chip {
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 0 6px;
      font-size: 0.75rem;
    }
    .nd-chip[data-vote='approve'] {
      border-color: var(--ok);
    }
    .nd-chip[data-vote='reject'] {
      border-color: var(--danger);
    }
    .nd-facts {
      list-style: none;
      padding: 0;
      margin: 4px 0;
    }
    .nd-facts li {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 2px 0;
    }
    .nd-acts {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .nd-btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .nd-btn:hover,
    .nd-btn:focus-visible {
      border-color: var(--accent);
    }
    .nd-btn.nd-primary {
      border-color: var(--accent);
    }
    .nd-btn.nd-danger {
      color: var(--danger);
    }
  `,
})
export class NeedsPanel {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly theme = inject(ThemeService);
  private readonly language = computed(() => (this.lang.lang() === 'it' ? 'it' : 'en'));
  protected readonly eva = computed(() => this.theme.choice().theme === 'eva');
  protected readonly cards = computed(() =>
    needCards(this.feed.approvals(), this.feed.sorties(), this.language(), this.eva()),
  );
  protected readonly steady = new SteadyCards(this.cards);
  protected readonly busy = signal(false);
  protected readonly armed = signal<{ id: string; decision: 'approve' | 'reject' } | null>(null);
  protected readonly note = signal<{ text: string; bad: boolean } | null>(null);
  private armTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.armTimer));
  }

  protected expiry(expires: number) {
    return expiresIn(expires, Date.now());
  }

  protected ago(asked: number): string {
    return askedAgo(asked, Date.now(), this.language());
  }

  /** a or r: the first press arms the focused card (else the first), the second decides it. */
  protected key(e: KeyboardEvent): void {
    const target = e.target as HTMLElement | null;
    if (e.metaKey || e.ctrlKey || e.altKey || target?.closest('input, textarea, select, [contenteditable="true"]'))
      return;
    const decision = e.key === 'a' ? 'approve' : e.key === 'r' ? 'reject' : null;
    // A held key, and one pressed while a decision runs or the cards have just moved, does nothing.
    if (decision && (e.repeat || this.busy() || !this.steady.settled(e.timeStamp))) return;
    clearTimeout(this.armTimer);
    if (!decision) {
      this.armed.set(null);
      return;
    }
    const focused = target?.closest<HTMLElement>('[data-card]')?.dataset['card'];
    const card: NeedCard | undefined = this.cards().find((c) => c.id === focused) ?? this.cards()[0];
    if (!card) return;
    // F-223-T04: the a key never approves a card that only Telegram can approve; it says where instead.
    if (decision === 'approve' && card.kind === 'single' && card.approveOnlyIn) {
      this.armed.set(null);
      this.note.set({ text: card.approveOnlyIn, bad: false });
      return;
    }
    const armed = this.armed();
    if (armed && armed.id === card.id && armed.decision === decision) {
      this.armed.set(null);
      void this.send(card.kind === 'memory' ? card.ids : [card.id], decision);
    } else {
      this.armed.set({ id: card.id, decision });
      this.armTimer = setTimeout(() => this.armed.set(null), 5000);
    }
  }

  /** A press on a card's button; the card is the one that holds these approvals. */
  protected decide(ids: string[], decision: Decision): void {
    const card = this.cards().find((c) => (c.kind === 'memory' ? c.ids : [c.id]).includes(ids[0]!));
    if (!this.busy() && this.steady.takes(card?.id)) void this.send(ids, decision);
  }

  private async send(ids: string[], decision: Decision): Promise<void> {
    this.busy.set(true);
    this.armed.set(null);
    this.note.set(null);
    const body = decision === 'use-fix' ? { decision: 'approve', useSuggestedFix: true } : { decision };
    try {
      const results = (await Promise.all(
        ids.map((id) => this.session.request('approvals/' + id, { method: 'POST', body: JSON.stringify(body) })),
      )) as {
        decision?: string;
        error?: string;
        failure?: { en: { reason: string; next: string }; it?: { reason: string; next: string } };
      }[];
      const failed = results.find((r) => r.failure || r.error);
      if (failed) {
        const words = failed.failure ? (this.lang.lang() === 'it' && failed.failure.it) || failed.failure.en : null;
        this.note.set({
          text: `${this.t().ndFailed} ${words ? words.reason + ' ' + words.next : failed.error}`,
          bad: true,
        });
      }
    } catch (e) {
      this.note.set({ text: `${this.t().ndDecisionFailed} ${(e as Error).message}`, bad: true });
    } finally {
      // The lock ends with the refreshed list, or after LOCK_MS when that read hangs.
      await Promise.race([this.feed.fresh(), new Promise((done) => setTimeout(done, LOCK_MS))]);
      this.busy.set(false);
    }
  }
}
