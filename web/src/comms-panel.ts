import { Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { BxComposer, BxMessage } from '@voidbrain/bricks/components';
import {
  composerCommands,
  failureLine,
  freshLine,
  newConversationId,
  pendingLine,
  replyLines,
  savedConversation,
  speaker,
  type CommsLine,
  type CommsWho,
} from '../../src/comms-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { Panel } from './ui.ts';

/** B-175: the conversation is kept for this tab, under the same key as the old dashboard, so a reload stays in it. */
const CONVERSATION = 'nerv.dashboard.conversation';

interface Shown extends CommsLine {
  time: string;
  at: string;
}

/**
 * F-130-T08: the Comms chat on /full, moved from the old dashboard: the composer with its slash-command menu
 * (GET /api/commands), a request to Misato or a command to Maya (POST /api/chat, the tab's conversation), New
 * conversation, and the answers in a polite log. The words come from src/comms-view.ts, shared with its tests.
 */
@Component({
  selector: 'nerv-comms-panel',
  imports: [Panel, BxComposer, BxMessage],
  template: `
    <nerv-panel [heading]="t().cmTitle" headingId="dash-comms" id="comms">
      <div class="log" role="log" aria-live="polite" [attr.aria-label]="t().cmTitle" data-testid="cm-log" #log>
        @for (m of lines(); track $index) {
          <bx-message
            [who]="name(m.who)"
            [own]="m.who === 'you'"
            [tone]="m.tone"
            [time]="m.time"
            [datetime]="m.at"
            [attr.data-who]="m.who"
            >{{ m.text }}</bx-message
          >
        } @empty {
          <p class="meta">{{ t().cmEmpty }}</p>
        }
      </div>
      <bx-composer
        [label]="t().cmLabel"
        [placeholder]="t().cmPlaceholder"
        [sendLabel]="t().cmSend"
        [commands]="commands()"
        [commandsLabel]="t().cmCommands"
        (send)="send($event)"
      >
        <button bx-composer-actions type="button" class="fresh" data-testid="cm-new" [title]="t().cmNewWhat" (click)="fresh()">
          {{ t().cmNew }}
        </button>
      </bx-composer>
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    /* B-182: a phone or touch screen reads 16 px in the composer, so iOS does not zoom in. */
    @media (max-width: 850px), (pointer: coarse) {
      :host {
        --bx-font-size-md: var(--control-font);
      }
    }
    /* bx-message and bx-composer read the Bricks tokens: map them to the workspace's. */
    nerv-panel {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-message-muted: var(--muted);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-control-bg: var(--bg);
      --bx-control-fg: var(--text);
      --bx-control-border: var(--border);
      --bx-border: var(--border);
      --bx-surface-raised: var(--panel2);
      --bx-listbox-bg: var(--panel);
      --bx-listbox-border: var(--border);
      --bx-listbox-active: var(--accent);
    }
    .log {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: 22rem;
      overflow-y: auto;
      margin-bottom: 12px;
      overflow-wrap: anywhere;
    }
    .meta {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    .fresh {
      min-height: 24px;
      padding: 4px 10px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      color: var(--text);
      font: inherit;
      font-size: 13px;
      cursor: pointer;
    }
  `,
})
export class CommsPanel {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly lang = computed(() => this.language.lang());
  private readonly catalog = signal<unknown>(null);
  protected readonly commands = computed(() => composerCommands(this.catalog(), this.lang()));
  protected readonly lines = signal<readonly Shown[]>([]);
  private readonly log = viewChild<ElementRef<HTMLElement>>('log');
  private conversation = savedConversation(this.kept());

  constructor() {
    this.session
      .request('commands')
      .then((body) => this.catalog.set(body))
      .catch(() => undefined);
  }

  protected name(who: CommsWho): string {
    return speaker(who, this.lang());
  }

  protected async send(text: string): Promise<void> {
    const message = text.trim();
    if (!message) return;
    const lang = this.lang();
    this.add({ who: 'you', text: message, tone: 'none' }, pendingLine(message, lang));
    try {
      const reply = await this.session.request('chat', {
        method: 'POST',
        body: JSON.stringify({ message, conversation: this.conversation, requestId: crypto.randomUUID() }),
      });
      this.add(...replyLines(reply, lang));
    } catch (e) {
      this.add(failureLine(e instanceof RequestError ? e.message : String(e), lang));
    }
  }

  protected fresh(): void {
    this.conversation = newConversationId(crypto.getRandomValues(new Uint8Array(8)));
    try {
      sessionStorage.setItem(CONVERSATION, this.conversation);
    } catch {
      // a private window keeps it until the reload
    }
    this.add(freshLine(this.lang()));
  }

  private add(...lines: CommsLine[]): void {
    const now = new Date();
    const time = now.toTimeString().slice(0, 8);
    this.lines.update((shown) => [...shown, ...lines.map((l) => ({ ...l, time, at: now.toISOString() }))]);
    queueMicrotask(() => {
      const el = this.log()?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }

  private kept(): string | null {
    try {
      return sessionStorage.getItem(CONVERSATION);
    } catch {
      return null;
    }
  }
}
