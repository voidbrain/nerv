import { afterNextRender, Component, computed, ElementRef, inject, Injector, input } from '@angular/core';
import { BxBadge, BxButton, BxCard, BxSwipeConfirm } from '@voidbrain/bricks/components';
import { askWords, expiryLine } from '../../src/home-view.ts';
import { needCards, type NeedCard, type SingleCard } from '../../src/needs-view.ts';
import { Approvals } from './approvals.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { QuestionLinks } from './owner-questions.ts';
import { SteadyCards } from './steady-cards.ts';

/**
 * F-130-T33: Needs you on Home: the cards of Misato's apartment (needs-panel.ts) in plain words, decided the same way
 * (approvals.ts). Every argument shows whole; the MAGI votes and the Sync Ratio stay on the Dashboard. Said here: the
 * request it comes from, that it cannot be undone, a vote against, a warning. F-191-T10: on a phone the Land card is a swipe that stands in for Approve once.
 */
@Component({
  selector: 'nerv-home-needs',
  host: { '(pointerdown)': 'steady.began($event)' },
  imports: [BxBadge, BxButton, BxCard, BxSwipeConfirm, QuestionLinks],
  template: `
    <bx-card [heading]="t().needsYou" [headingLevel]="2">
      <span bx-card-meta class="muted">{{ cards().length + asked() }}</span>
      <nerv-question-links />
      @for (c of cards(); track c.id) {
        <article class="ask" tabindex="-1" [attr.data-card]="c.id">
          @if (c.kind === 'single') {
            @let ask = words(c);
            <p class="row">
              <b>{{ ask.title }}</b>
              <bx-badge tone="warn">{{ c.approveOnlyIn ?? t().hmYourYes }}</bx-badge>
            </p>
            <!-- The named fields come first; one without a name is text: a list may not hold a value alone. -->
            @if (ask.fields[0]?.name) {
              <dl class="fields">
                @for (f of ask.fields; track $index) {
                  @if (f.name) {
                    <dt>{{ f.name }}:</dt>
                    <dd class="detail">{{ f.value }}</dd>
                  }
                }
              </dl>
            }
            @for (f of ask.fields; track $index) {
              @if (!f.name) {
                <p class="detail">{{ f.value }}</p>
              }
            }
            @if (c.fix) {
              <p class="acts">
                {{ t().ndFix }} <strong>{{ c.fix }}</strong>
                <bx-button size="sm" variant="secondary" [disabled]="busy()" (pressed)="decide([c.id], 'use-fix')">{{ t().ndUseFix }}</bx-button>
              </p>
            }
            @if (ask.undo) {
              <p class="undo">{{ ask.undo }}</p>
            }
            <p class="muted">{{ ask.why }} {{ expiry(c.expires) }}</p>
            <p class="acts">
              @if (!c.approveOnlyIn) {
                @if (c.land) {
                  <bx-swipe-confirm
                    class="swipe"
                    [label]="t().ndLand.replace('{pr}', '#' + c.land)"
                    [hint]="t().ndSwipeLand"
                    [disabled]="busy() || over(c.expires)"
                    (confirm)="decide([c.id], 'approve')"
                  />
                }
                <bx-button class="approve" [class.wide]="c.land" size="sm" variant="primary" [disabled]="busy() || over(c.expires)" (pressed)="decide([c.id], 'approve')">{{ t().ndApprove }}</bx-button>
              }
              <bx-button size="sm" variant="secondary" [disabled]="busy()" (pressed)="decide([c.id], 'edit')">{{ t().hmChange }}</bx-button>
              <bx-button class="reject" size="sm" variant="secondary" [disabled]="busy()" (pressed)="decide([c.id], 'reject')">{{ t().ndReject }}</bx-button>
            </p>
          } @else {
            <p class="row">
              <b>{{ t().ndRemember }}</b>
              <bx-badge tone="warn">{{ t().hmYourYes }}</bx-badge>
            </p>
            <ul class="facts">
              @for (f of c.facts; track f.id) {
                <li>
                  <span class="detail">{{ f.text }}@if (f.fix) {
                      · {{ t().ndFix }} <strong>{{ f.fix }}</strong>
                    }</span>
                  <span class="acts">
                    @if (f.fix) {
                      <bx-button size="sm" variant="ghost" [disabled]="busy()" [ariaLabel]="t().ndUseFix + ': ' + f.fix" (pressed)="decide([f.id], 'use-fix')">{{ t().ndUseFix }}</bx-button>
                    }
                    <bx-button size="sm" variant="ghost" [disabled]="busy()" [ariaLabel]="t().hmChange + ': ' + f.text" (pressed)="decide([f.id], 'edit')">{{ t().hmChange }}</bx-button>
                    <bx-button size="sm" variant="ghost" [disabled]="busy()" [ariaLabel]="t().ndRemove + ': ' + f.text" (pressed)="decide([f.id], 'reject')">{{ t().ndRemove }}</bx-button>
                  </span>
                </li>
              }
            </ul>
            <p class="muted">{{ c.reason }}</p>
            <p class="acts">
              <bx-button class="approve" size="sm" variant="primary" [disabled]="busy()" (pressed)="decide(c.ids, 'approve')">{{ t().ndApproveAll }}</bx-button>
              <bx-button class="reject" size="sm" variant="secondary" [disabled]="busy()" (pressed)="decide(c.ids, 'reject')">{{ t().ndRemoveAll }}</bx-button>
            </p>
          }
        </article>
      } @empty {
        @if (!asked()) {
          <p class="muted none" tabindex="-1">{{ t().hmNothing }}</p>
        }
      }
      <p role="status" class="bad">{{ approvals.note()?.text ?? '' }}</p>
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
    }
    .bad {
      color: var(--danger);
      font-size: 13px;
    }
    .bad:empty {
      display: none;
    }
    .ask {
      border: 1px solid var(--border);
      border-left: 3px solid var(--warn);
      border-radius: 4px;
      background: var(--panel2);
      padding: 12px;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }
    .ask:focus-visible,
    .none:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .ask + .ask {
      margin-top: 8px;
    }
    .row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      align-items: center;
    }
    /* Each value stands beside its name, so a line of a value never reads as a field. */
    .fields {
      display: grid;
      grid-template-columns: max-content minmax(0, 1fr);
      gap: 2px 8px;
      margin: 0;
      font-size: 14px;
      line-height: 1.5;
    }
    .fields dt {
      color: var(--muted);
    }
    .fields dd {
      margin: 0;
    }
    .undo {
      color: var(--warn);
      font-weight: 600;
    }
    .detail {
      white-space: pre-line;
      overflow-wrap: anywhere;
    }
    .acts {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .facts {
      list-style: none;
      margin: 0;
      padding: 0;
      font-size: 14px;
    }
    .facts li {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 2px 8px;
    }
    .swipe {
      display: none;
    }
    @media (max-width: 640px) {
      .swipe {
        display: block;
        flex-basis: 100%;
      }
      .wide {
        display: none;
      }
    }
  `,
})
export class HomeNeeds {
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** The page's clock: the time left moves with it. */
  readonly now = input.required<Date>();
  protected readonly approvals = inject(Approvals);
  protected readonly t = this.lang.t;
  protected readonly busy = this.approvals.busy;
  protected readonly cards = computed((): NeedCard[] =>
    needCards(this.feed.approvals(), this.feed.sorties(), this.lang.lang()),
  );

  protected readonly asked = computed(() => this.feed.history()?.questions.length ?? 0);

  protected readonly steady = new SteadyCards(this.cards, this.approvals.busy);

  constructor() {
    this.approvals.note.set(null);
  }

  protected words(c: SingleCard) {
    const row = this.feed.approvals().find((a) => a.id === c.id)!;
    const sortie = this.feed.sorties().find((s) => s.realId === row.sortieId);
    return askWords(row, this.lang.lang(), undefined, sortie);
  }
  protected expiry(expires: number): string {
    return expiryLine(expires, this.now().getTime(), this.lang.lang());
  }
  protected over(expires: number): boolean {
    return expires <= this.now().getTime();
  }
  protected decide(...[ids, decision]: Parameters<Approvals['decide']>): void {
    const card = this.cards().find((c) => (c.kind === 'memory' ? c.ids : [c.id]).includes(ids[0]!));
    if (this.busy() || !this.steady.takes(card?.id)) return;
    const place = this.cards().indexOf(card!);
    void this.approvals
      .decide(ids, decision)
      .then(() => afterNextRender(() => this.refocus(card!.id, place), { injector: this.injector }));
  }

  /**
   * The pressed button rested or went with its card: the focus goes to the card when it is still there, as after a failure,
   * else to the one now in its place, or to the empty list. To the card itself, never to a button, so that a key still
   * down decides nothing. Whoever moved on meanwhile, to write in the chat, keeps the place.
   */
  private refocus(id: string, place: number): void {
    const now = document.activeElement;
    if (now && now !== document.body && !this.host.contains(now)) return;
    const cards = [...this.host.querySelectorAll<HTMLElement>('[data-card]')];
    const next = cards.find((c) => c.dataset['card'] === id) ?? cards[Math.min(place, cards.length - 1)];
    (next ?? this.host.querySelector<HTMLElement>('.none'))?.focus();
  }
}
