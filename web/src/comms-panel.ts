import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { BxComposer, BxMessage, BxMessageLog } from '@voidbrain/bricks/components';
import { BxSurface, type ChecklistToggle } from '@voidbrain/bricks/surfaces';
import {
  composerCommands,
  failureLine,
  freshLine,
  isCommand,
  newConversationId,
  pendingLine,
  replyLines,
  savedConversation,
  speaker,
  type CommsLine,
} from '../../src/comms-view.ts';
import {
  cancelledLine,
  filterLabel,
  filterTrace,
  queuedLine,
  TRACE_FILTERS,
  traceEmpty,
  traceLines,
  traceSpeaker,
  type TraceFilter,
  type TraceLine,
} from '../../src/comms-trace.ts';
import { TRACE_KEEP } from '../../src/trace-event.ts';
import { shortId } from '../../src/dashboard-view.ts';
import { LiveFeed } from './live-feed.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { Panel } from './ui.ts';

/** B-175: the conversation is kept for this tab, under the same key as the old dashboard, so a reload stays in it. */
const CONVERSATION = 'nerv.dashboard.conversation';

/** A line said in this tab; a queued request's line offers Cancel until it is used. */
interface Said extends TraceLine {
  cancel?: string;
}

/**
 * F-130-T26: the trace of Misato and Maya (the live feed's sortie events, src/comms-trace.ts) joins the chat lines in
 * one log, with the All, This sortie and Chat only filter of live.js; a reply shows its checklist (bx-surface), and a
 * request queued behind others says how many are ahead, with Cancel.
 *
 * F-130-T08: the Comms chat on /full, moved from the old dashboard: the composer with its slash-command menu
 * (GET /api/commands), a request to Misato or a command to Maya (POST /api/chat, the tab's conversation), New
 * conversation, and the answers in a polite log. The words come from src/comms-view.ts, shared with its tests.
 */
@Component({
  selector: 'nerv-comms-panel',
  imports: [Panel, BxComposer, BxMessage, BxMessageLog, BxSurface],
  template: `
    <nerv-panel [heading]="t().cmTitle" headingId="dash-comms" id="comms">
      <div class="cm-filters" role="group" [attr.aria-label]="t().cmFilter" data-testid="cm-filters">
        @for (f of filters; track f) {
          <button type="button" class="cm-btn" [attr.aria-pressed]="filter() === f" [attr.data-filter]="f" (click)="filter.set(f)">
            {{ label(f) }}
          </button>
        }
      </div>
      <bx-message-log [label]="t().cmTitle" data-testid="cm-log">
        @for (m of lines(); track m.key) {
          <bx-message
            [who]="name(m.who)"
            [own]="m.who === 'you'"
            [tone]="m.tone"
            [time]="clock(m.at)"
            [datetime]="iso(m.at)"
            [context]="m.sortie"
            [attr.data-who]="m.who"
            [attr.data-sortie]="m.sortie || null"
            >{{ m.text }}
            @if (m.cancel) {
              <button type="button" class="fresh" data-testid="cm-cancel" (click)="cancel(m)">{{ t().cmCancel }}</button>
            }
            @if (m.surface) {
              <bx-surface [surface]="m.surface" (checklistToggle)="toggle($event)" />
            }
          </bx-message>
        } @empty {
          <p class="meta">{{ empty() }}</p>
        }
      </bx-message-log>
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
    /* A phone or touch screen reads 16 px in the composer, so iOS does not zoom in. */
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
      /* A reply's checklist (bx-surface in a bx-card): Bricks declares the card tokens on :root, so map them here. */
      --bx-card-bg: var(--panel2);
      --bx-card-fg: var(--text);
      --bx-card-border: var(--border);
      --bx-card-title: var(--text);
      --bx-card-header-fg: var(--muted);
    }
    /* bx-message-log keeps the end in view while the reader is there, and stays put once they scroll up. */
    bx-message-log {
      --bx-log-max-height: 22rem;
      --bx-log-padding: 0;
      --bx-log-border: transparent;
      --bx-log-bg: transparent;
      gap: 8px;
      margin-bottom: 12px;
      overflow-wrap: anywhere;
    }
    bx-message-log:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .cm-filters {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-bottom: 8px;
    }
    .cm-btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      font-size: 0.8rem;
      cursor: pointer;
    }
    .cm-btn[aria-pressed='true'],
    .cm-btn:hover,
    .cm-btn:focus-visible {
      border-color: var(--accent);
    }
    bx-surface {
      display: block;
      margin-top: 4px;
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
  private readonly feed = inject(LiveFeed);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly lang = computed(() => this.language.lang());
  private readonly catalog = signal<unknown>(null);
  protected readonly commands = computed(() => composerCommands(this.catalog(), this.lang()));
  /** The sortie picked in Sorties (its full id): This sortie shows its trace, and the feed keeps it current. */
  readonly sortie = input<string | null>(null);
  protected readonly filters = TRACE_FILTERS;
  protected readonly filter = signal<TraceFilter>('all');
  /** What was said in this tab, in the order it was said. */
  private readonly said = signal<readonly Said[]>([]);
  private readonly all = computed<readonly Said[]>(() =>
    [...traceLines(this.feed.trace(), this.lang()), ...this.said()].sort((a, b) => a.at - b.at).slice(-TRACE_KEEP),
  );
  protected readonly lines = computed(() =>
    filterTrace(this.all(), this.filter(), this.sortie() ? shortId(this.sortie()!) : ''),
  );
  protected readonly empty = computed(() => traceEmpty(this.filter(), this.lang()));
  private conversation = savedConversation(this.kept());
  private seq = 0;

  constructor() {
    this.session
      .request('commands')
      .then((body) => this.catalog.set(body))
      .catch(() => undefined);
    effect(() => {
      const picked = this.sortie();
      untracked(() => void this.feed.follow(picked));
    });
  }

  protected name(who: string): string {
    return who === 'you' || who === 'misato' || who === 'maya'
      ? speaker(who, this.lang())
      : traceSpeaker(who, this.lang());
  }

  protected label(f: TraceFilter): string {
    return filterLabel(f, this.lang());
  }

  protected clock(at: number): string {
    return new Date(at).toTimeString().slice(0, 8);
  }

  protected iso(at: number): string {
    return new Date(at).toISOString();
  }

  protected async send(text: string): Promise<void> {
    const message = text.trim();
    if (!message) return;
    const lang = this.lang();
    this.add({ who: 'you', text: message, tone: 'none' }, pendingLine(message, lang));
    const requestId = crypto.randomUUID();
    let settled = false;
    // As live.js: a request still unanswered shortly after it went says how many requests wait ahead of it.
    const queueTimer = isCommand(message)
      ? null
      : setTimeout(async () => {
          const queued = await this.session
            .request('queue')
            .then((q) => queuedLine(q, requestId, lang))
            .catch(() => null);
          if (queued && !settled) this.add({ who: 'misato', text: queued, tone: 'warn', cancel: requestId });
        }, 60);
    try {
      const reply = await this.session.request('chat', {
        method: 'POST',
        body: JSON.stringify({ message, conversation: this.conversation, requestId }),
      });
      this.add(...replyLines(reply, lang));
      const sortieId = (reply as { sortieId?: unknown } | null)?.sortieId;
      if (typeof sortieId === 'string' && sortieId) void this.feed.follow(sortieId);
    } catch (e) {
      this.add(failureLine(e instanceof RequestError ? e.message : String(e), lang));
    } finally {
      settled = true;
      if (queueTimer) clearTimeout(queueTimer);
      void this.feed.refresh();
    }
  }

  /** Cancel on a queued request's line: DELETE /api/queue/<id>, and the trace says how it went. */
  protected async cancel(line: Said): Promise<void> {
    const id = line.cancel;
    if (!id) return;
    this.said.update((all) => all.map((l) => (l === line ? { ...l, cancel: undefined } : l)));
    try {
      await this.session.request('queue/' + encodeURIComponent(id), { method: 'DELETE' });
      this.add({ who: 'misato', ...cancelledLine(this.lang()) });
    } catch (e) {
      this.add({ who: 'misato', ...cancelledLine(this.lang(), e instanceof Error ? e.message : String(e)) });
    }
  }

  /** A tick on a reply's checklist: POST /api/lists/toggle, as live.js; the card shows the tick at once. */
  protected async toggle(change: ChecklistToggle): Promise<void> {
    try {
      await this.session.request('lists/toggle', {
        method: 'POST',
        body: JSON.stringify({ itemId: change.itemId, done: change.done }),
      });
    } catch (e) {
      this.add(failureLine(e instanceof Error ? e.message : String(e), this.lang()));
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

  private add(...lines: (CommsLine & { cancel?: string })[]): void {
    const at = Date.now();
    this.said.update((shown) => [
      ...shown,
      ...lines.map((l) => ({ ...l, at, key: `tab:${this.seq++}`, sortie: '', chat: true })),
    ]);
  }

  private kept(): string | null {
    try {
      return sessionStorage.getItem(CONVERSATION);
    } catch {
      return null;
    }
  }
}
