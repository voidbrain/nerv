import { Component, computed, inject } from '@angular/core';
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
  host: { 'data-bx-host': '' },
  imports: [BxButton, BxChat, BxChatPopover],
  template: `
    <bx-chat-popover [buttonLabel]="t().wcButton" [panelLabel]="t().wcTitle" [(open)]="chat.open">
      <bx-button class="wc-new" size="sm" variant="secondary" data-testid="wc-new" [attr.title]="t().cmNewWhat" (pressed)="chat.fresh()">{{
        t().cmNew
      }}</bx-button>
      @if (!chat.lines().length) {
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
    .wc-new {
      display: block;
      margin-block-end: 8px;
      text-align: end;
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
