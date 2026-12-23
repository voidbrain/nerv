import { afterNextRender, Component, computed, ElementRef, inject, signal } from '@angular/core';
import { BxButton, BxChat, BxChatPopover, type ChatMessage } from '@voidbrain/bricks/components';
import { speaker, type CommsWho } from '../../src/comms-view.ts';
import { Language } from './language.ts';
import { MisatoChat } from './misato-chat.ts';

/**
 * F-164-T57, F-250-T01: talk to Misato from any page of the signed-in shell. A floating button opens a chat popover
 * (bx-chat-popover with bx-chat) on the tab's one conversation (misato-chat.ts), so its messages and whether it is open
 * follow from page to page; the page and what is selected there are the context chip and go with the message as an About
 * line. New conversation starts fresh.
 */
@Component({
  selector: 'nerv-workshop-chat',
  // Bricks' own component colours (the message list's) follow the tokens below only under a marked host.
  host: { 'data-bx-host': '', '[inert]': 'drawing()' },
  imports: [BxButton, BxChat, BxChatPopover],
  template: `
    <bx-chat-popover [buttonLabel]="t().wcButton" [panelLabel]="t().wcTitle" [(open)]="chat.open">
      <div class="wc-head">
        <bx-button size="sm" variant="secondary" data-testid="wc-new" [attr.title]="t().cmNewWhat" (pressed)="chat.fresh()">{{
          t().cmNew
        }}</bx-button>
        <bx-button class="wc-close" size="sm" variant="secondary" data-testid="wc-close" (pressed)="close()">{{
          t().wcClose
        }}</bx-button>
      </div>
      @if (chat.unread()) {
        <p class="wc-start" role="status" data-testid="wc-unread">
          {{ t().wcUnread }}
          <bx-button size="sm" variant="secondary" (pressed)="chat.remember()">{{ t().smTryAgain }}</bx-button>
        </p>
      } @else if (!chat.lines().length) {
        <p class="wc-start">{{ t().wcStart }}</p>
      }
      <bx-chat
        data-testid="wc-chat"
        [label]="t().wcTitle"
        [messages]="messages()"
        [pending]="chat.pending()"
        [pendingText]="t().wcPending"
        [context]="chat.about()"
        [contextLabel]="t().wcAbout"
        [clearContextLabel]="t().wcClearContext"
        [composerLabel]="t().wcMessage"
        [placeholder]="t().wcPlaceholder"
        [sendLabel]="t().wcSend"
        (send)="chat.send($event, chat.about())"
        (contextClear)="chat.about.set('')"
      />
    </bx-chat-popover>
  `,
  // B-318: Bricks reads its own tokens; without these the popover took Bricks' defaults (a white panel, a blue accent)
  // instead of NERV's theme, mode and accent.
  styles: `
    :host {
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel);
      --bx-surface-sunken: var(--panel2);
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-focus: var(--accent);
      --bx-control-bg: var(--panel2);
      --bx-control-fg: var(--text);
      --bx-control-border: var(--border);
      --bx-danger: var(--warn);
    }
    .wc-head {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-block-end: 8px;
    }
    /* On a phone the open chat lies over its round button, the only one that closes it. */
    @media (min-width: 480px) {
      .wc-close {
        display: none;
      }
      /* Beside an open step panel, as wide as that is (--wg-sheet-room), while the window has room for both. */
      bx-chat-popover {
        margin-inline-end: clamp(0px, var(--wg-sheet-room, 0px), 100vw - 26rem);
      }
    }
    .wc-start {
      margin: 0;
      color: var(--muted);
      font-size: 13px;
    }
  `,
})
export class WorkshopChat {
  protected readonly chat = inject(MisatoChat);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  /** Bricks' popover takes the focus when it is drawn already open (bricks:B-103-T01), as after a page change: while
   * it is drawn first it is inert, so the focus stays where it was. */
  protected readonly drawing = signal(true);
  constructor() {
    // A phone's next page starts with the chat closed, not under it: one tap opens the same conversation.
    if (matchMedia('(max-width: 479.98px)').matches) this.chat.open.set(false);
    afterNextRender(() => this.drawing.set(false));
  }
  /** As Bricks' own button closes it: the focus goes back to that button. */
  protected close(): void {
    this.chat.open.set(false);
    this.host.nativeElement.querySelector<HTMLElement>('.bx-chat-fab')?.focus();
  }
  protected readonly messages = computed((): ChatMessage[] =>
    this.chat.lines().map((l) => ({
      id: l.key,
      who: speaker(l.who as CommsWho, this.language.lang()),
      text: l.text,
      own: l.who === 'you',
      tone: l.tone,
    })),
  );
}
