import { Component, computed, inject, signal } from '@angular/core';
import { BxBadge, BxButton } from '@voidbrain/bricks/components';
import { BxSurface, type SurfaceAnswer } from '@voidbrain/bricks/surfaces';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { RequestError, Session } from './session.ts';

const title = (surface: unknown) => (surface as { props?: { title?: string } } | null)?.props?.title ?? '';

/**
 * F-193-T06: what NERV asks the owner (a stopped part of a plan, say), in the chat with Misato: the whole text and the
 * choices of Bricks' input surface. The answer goes to the inbox item; the live feed takes a question away once it is
 * answered, here or on Telegram, or no longer waits. Every text is shown as text.
 */
@Component({
  selector: 'nerv-owner-questions',
  imports: [BxSurface],
  template: `
    @for (q of questions(); track q.id) {
      <article tabindex="-1" [attr.data-question]="q.id" [attr.aria-label]="title(q.surface)">
        <p class="text">{{ rest(q) }}</p>
        <bx-surface [surface]="q.surface" [labels]="labels()" (answered)="send(q.id, $event)" />
        <p class="bad" role="status">{{ failed().get(q.id) ?? '' }}</p>
      </article>
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
    }
    :host(:empty) {
      display: none;
    }
    article {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-left: 3px solid var(--warn);
      border-radius: 4px;
      background: var(--panel2);
    }
    article:focus {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    p {
      margin: 0;
      color: inherit;
      font-size: 14px;
      line-height: 1.5;
    }
    .text {
      max-height: 14rem;
      overflow-y: auto;
      white-space: pre-line;
      overflow-wrap: anywhere;
    }
    .bad {
      color: var(--danger);
      font-size: 13px;
    }
    .bad:empty {
      display: none;
    }
  `,
})
export class OwnerQuestions {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly t = inject(Language).t;
  protected readonly title = title;
  protected readonly questions = computed(() => this.feed.history()?.questions ?? []);
  protected readonly failed = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly labels = computed(() => ({ choice: { send: this.t().cmSend } }));
  private readonly sending = new Set<string>();

  /** The card below says the title. */
  protected rest(q: { message: string; surface: unknown }): string {
    const first = title(q.surface);
    return q.message.startsWith(first + '\n') ? q.message.slice(first.length + 1) : q.message;
  }

  protected async send(id: string, { answer }: SurfaceAnswer): Promise<void> {
    if (this.sending.has(id)) return;
    this.sending.add(id);
    const say = (text: string) => this.failed.update((all) => new Map(all).set(id, text));
    say('');
    try {
      await this.session.request(`inbox/${encodeURIComponent(id)}/answer`, {
        method: 'POST',
        body: JSON.stringify({ answer }),
      });
    } catch (e) {
      say(e instanceof RequestError && e.status ? e.message : this.t().connectionError);
    } finally {
      this.sending.delete(id);
      void this.feed.refresh();
    }
  }
}

/** The same questions in Needs you: a line each, whose button leads to the card in the chat. */
@Component({
  selector: 'nerv-question-links',
  imports: [BxBadge, BxButton],
  template: `
    @for (q of questions(); track q.id) {
      <p [attr.data-question]="q.id">
        <b>{{ title(q.surface) }}</b>
        <bx-badge tone="warn">{{ t().hmYourYes }}</bx-badge>
        <bx-button size="sm" variant="primary" [ariaLabel]="t().oqAnswer + ': ' + title(q.surface)" (pressed)="go(q.id)">{{ t().oqAnswer }}</bx-button>
      </p>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: 8px;
    }
    p {
      margin: 0;
      padding: 10px 12px;
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
      border: 1px solid var(--border);
      border-left: 3px solid var(--warn);
      border-radius: 4px;
      background: var(--panel2);
      color: inherit;
      font-size: 14px;
    }
    b {
      flex: 1 1 12rem;
      overflow-wrap: anywhere;
    }
  `,
})
export class QuestionLinks {
  protected readonly t = inject(Language).t;
  private readonly feed = inject(LiveFeed);
  protected readonly title = title;
  protected readonly questions = computed(() => this.feed.history()?.questions ?? []);

  protected go(id: string): void {
    const card = document.querySelector<HTMLElement>(`nerv-owner-questions [data-question="${CSS.escape(id)}"]`);
    card?.scrollIntoView({ block: 'nearest' });
    card?.focus({ preventScroll: true });
  }
}
