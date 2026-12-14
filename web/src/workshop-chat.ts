import { Component, computed, effect, inject, model, signal, untracked } from '@angular/core';
import { BxChat, BxChatPopover, type ChatMessage } from '@voidbrain/bricks/components';
import {
  failureLine,
  newConversationId,
  replyLines,
  speaker,
  withContext,
  type CommsLine,
} from '../../src/comms-view.ts';
import { ChatOpen } from './chat-open.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/**
 * F-164-T57: talk to Misato from the Workshop. A floating button opens a chat popover (bx-chat-popover with bx-chat)
 * that sends to the admin /api/chat, the same Misato and gate as the dashboard chat; the selected card is the context
 * chip and goes with the message as an About line. One conversation per page load, not kept.
 */
@Component({
  selector: 'nerv-workshop-chat',
  imports: [BxChat, BxChatPopover],
  template: `
    <bx-chat-popover [buttonLabel]="t().wcButton" [panelLabel]="t().wcTitle" [(open)]="open">
      @if (!lines().length) {
        <p class="wc-start">{{ t().wcStart }}</p>
      }
      <bx-chat
        data-testid="wc-chat"
        [label]="t().wcTitle"
        [messages]="messages()"
        [pending]="pending()"
        [pendingText]="t().wcPending"
        [context]="context()"
        [contextLabel]="t().wcAbout"
        [clearContextLabel]="t().wcClearContext"
        [composerLabel]="t().wcMessage"
        [placeholder]="t().wcPlaceholder"
        [sendLabel]="t().wcSend"
        (send)="send($event)"
        (contextClear)="context.set('')"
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
    .wc-start {
      margin: 0;
      color: var(--muted);
      font-size: 13px;
    }
  `,
})
export class WorkshopChat {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  /** The selected card's id, if any: the context chip. */
  readonly context = model('');
  private readonly chatOpen = inject(ChatOpen);
  protected readonly open = this.chatOpen.open;

  constructor() {
    // F-181-T30: a run row's Ask Misato sets what the chat is about.
    effect(() => {
      const about = this.chatOpen.about();
      if (about) untracked(() => this.context.set(about));
    });
  }
  protected readonly pending = signal(false);
  protected readonly lines = signal<readonly CommsLine[]>([]);
  private readonly conversation = newConversationId(crypto.getRandomValues(new Uint8Array(8)));
  protected readonly messages = computed((): ChatMessage[] =>
    this.lines().map((l, i) => ({
      id: String(i),
      who: speaker(l.who, this.language.lang()),
      text: l.text,
      own: l.who === 'you',
      tone: l.tone,
    })),
  );

  protected async send(text: string): Promise<void> {
    const message = text.trim();
    if (!message || this.pending()) return;
    const lang = this.language.lang();
    this.lines.update((l) => [...l, { who: 'you', text: message, tone: 'none' }]);
    this.pending.set(true);
    try {
      const reply = await this.session.request('chat', {
        method: 'POST',
        body: JSON.stringify({
          message: withContext(message, this.context()),
          conversation: this.conversation,
          requestId: crypto.randomUUID(),
        }),
      });
      this.lines.update((l) => [...l, ...replyLines(reply, lang)]);
    } catch (e) {
      this.lines.update((l) => [...l, failureLine(e instanceof RequestError ? e.message : String(e), lang)]);
    } finally {
      this.pending.set(false);
    }
  }
}
