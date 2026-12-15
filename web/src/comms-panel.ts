import { Component, computed, effect, ElementRef, inject, input, signal, untracked, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { BxButton, BxComposer, BxMessage, BxTabPanel, BxTabs } from '@voidbrain/bricks/components';
import { BxChecklistCard } from '@voidbrain/bricks/surfaces';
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
  cancelLine,
  filterTrace,
  mergeTrace,
  queueLine,
  traceLines,
  tracedSorties,
  type TraceEvent,
  type TraceFilter,
  type TraceLine,
} from '../../src/comms-trace.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { RequestError, Session } from './session.ts';
import { Panel } from './ui.ts';

/** B-175: the conversation is kept for this tab, under the same key as the old dashboard, so a reload stays in it. */
const CONVERSATION = 'nerv.dashboard.conversation';

/** A line of this tab's chat (no sortie) or of the trace; a queue line carries the request it can cancel. */
interface Shown extends TraceLine {
  time: string;
  iso: string;
  cancel?: string;
}

const FILTERS: readonly TraceFilter[] = ['all', 'sortie', 'chat'];

/**
 * F-130-T08: the Comms chat on /full, moved from the old dashboard: the composer with its slash-command menu
 * (GET /api/commands), a request to Misato or a command to Maya (POST /api/chat, the tab's conversation), New
 * conversation, and the answers in a polite log. The words come from src/comms-view.ts, shared with its tests.
 * F-130-T26: the log is also Misato and Maya's trace, read from the sorties' events (GET /api/sorties/:id/events) as
 * live.js does, with its All, This sortie and Chat filter, the queue position with Cancel and Misato's checklist card.
 */
@Component({
  selector: 'nerv-comms-panel',
  imports: [Panel, BxComposer, BxMessage, BxTabs, BxTabPanel, BxButton, BxChecklistCard, NgTemplateOutlet],
  template: `
    <nerv-panel [heading]="t().cmTitle" headingId="dash-comms" id="comms">
      <bx-tabs [label]="t().cmFilter" [tabs]="filters()" [(selected)]="filter" data-testid="cm-filter">
        @for (f of filterIds; track f) {
          <!-- One log, in the selected tab's panel only, so the trace is drawn once. -->
          <ng-template [bxTabPanel]="f">
            @if (filter() === f) {
              <ng-container *ngTemplateOutlet="log" />
            }
          </ng-template>
        }
      </bx-tabs>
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
    <ng-template #log>
      <div class="log" role="log" aria-live="polite" tabindex="0" [attr.aria-label]="t().cmTitle" data-testid="cm-log" #logBox>
        @for (m of shown(); track m.key) {
          <bx-message
            [who]="m.name || name(m.who)"
            [own]="m.who === 'you'"
            [tone]="m.tone"
            [time]="m.time"
            [datetime]="m.iso"
            [context]="m.sortie ? sortieLabel(m.sortie) : ''"
            [attr.data-who]="m.who"
            [attr.data-sortie]="m.sortie || null"
            >{{ m.text }}
            @if (m.cancel) {
              <bx-button variant="ghost" size="sm" data-testid="cm-cancel-queue" (pressed)="cancel(m.cancel)">{{
                t().cmCancelQueued
              }}</bx-button>
            }
            @if (m.surface) {
              <bx-checklist-card [surface]="m.surface" (itemToggle)="toggle(m.key, $event)" />
            }
          </bx-message>
        } @empty {
          <p class="meta">{{ filter() === 'all' ? t().cmEmpty : filter() === 'sortie' ? t().cmEmptySortie : t().cmEmptyChat }}</p>
        }
      </div>
    </ng-template>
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
  private readonly feed = inject(LiveFeed);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly lang = computed(() => this.language.lang());
  private readonly catalog = signal<unknown>(null);
  protected readonly commands = computed(() => composerCommands(this.catalog(), this.lang()));
  /** F-130-T26: the sortie picked in Sorties (its full id), for the This sortie filter. */
  readonly picked = input<string | null>(null);
  protected readonly filterIds = FILTERS;
  protected readonly filter = signal<TraceFilter>('all');
  protected readonly filters = computed(() => {
    const t = this.t();
    return [
      { id: 'all', label: t.cmAll },
      { id: 'sortie', label: t.cmThisSortie },
      { id: 'chat', label: t.cmChat },
    ];
  });
  protected readonly lines = signal<readonly Shown[]>([]);
  protected readonly shown = computed(() => filterTrace(this.lines(), this.filter(), this.picked()) as Shown[]);
  private readonly logBox = viewChild<ElementRef<HTMLElement>>('logBox');
  private conversation = savedConversation(this.kept());
  private local = 0;
  /** The last event sequence read per sortie, so each read asks only for what is new. */
  private readonly after = new Map<string, number>();
  private firstTrace = true;
  private tracing = false;

  constructor() {
    this.session
      .request('commands')
      .then((body) => this.catalog.set(body))
      .catch(() => undefined);
    // The trace follows the feed: a changed sortie list or a new pick reads the events that are new.
    effect(() => {
      const sorties = this.feed.sorties();
      const picked = this.picked();
      if (!this.session.token() || (!sorties.length && !picked)) return;
      untracked(() => void this.trace(tracedSorties(sorties, this.firstTrace, picked)));
      this.firstTrace = false;
    });
  }

  protected name(who: CommsLine['who']): string {
    return speaker(who, this.lang());
  }

  protected sortieLabel(id: string): string {
    return 'S-' + id.slice(0, 4).toUpperCase();
  }

  /** Reads each sortie's events after the last one read, 50 a page, and merges their lines into the trace. */
  private async trace(ids: readonly string[]): Promise<void> {
    if (this.tracing) return;
    this.tracing = true;
    try {
      const lang = this.lang();
      const added: TraceLine[] = [];
      for (const id of ids) {
        const events: TraceEvent[] = [];
        for (;;) {
          const page = (await this.session.request(
            `sorties/${id}/events?after=${this.after.get(id) ?? 0}`,
          )) as TraceEvent[];
          if (!Array.isArray(page) || !page.length) break;
          events.push(...page);
          this.after.set(id, page[page.length - 1].sequence);
          if (page.length < 50) break;
        }
        added.push(...traceLines(id, events, lang));
      }
      if (added.length) this.show(added.map((l) => this.stamp(l)));
    } catch {
      // the next feed change reads again
    } finally {
      this.tracing = false;
    }
  }

  protected async send(text: string): Promise<void> {
    const message = text.trim();
    if (!message) return;
    const lang = this.lang();
    const requestId = crypto.randomUUID();
    this.add({ who: 'you', text: message, tone: 'none' }, pendingLine(message, lang));
    let settled = false;
    // As live.js: a request still unanswered shortly after it went says its place in the queue, with Cancel.
    const queueCheck = isCommand(message)
      ? null
      : setTimeout(() => {
          if (!settled) void this.queuePosition(requestId);
        }, 60);
    try {
      const reply = await this.session.request('chat', {
        method: 'POST',
        body: JSON.stringify({ message, conversation: this.conversation, requestId }),
      });
      this.add(...replyLines(reply, lang));
      const sortieId = (reply as { sortieId?: unknown } | null)?.sortieId;
      if (typeof sortieId === 'string' && sortieId) void this.trace([sortieId]);
    } catch (e) {
      this.add(failureLine(e instanceof RequestError ? e.message : String(e), lang));
    } finally {
      settled = true;
      if (queueCheck) clearTimeout(queueCheck);
    }
  }

  private async queuePosition(requestId: string): Promise<void> {
    try {
      const q = (await this.session.request('queue')) as { queued?: { id: string; ahead: number }[] };
      const entry = (q.queued ?? []).find((item) => item.id === requestId);
      if (entry && entry.ahead > 0) this.add({ ...queueLine(entry.ahead, this.lang()), cancel: requestId });
    } catch {
      // the queue check is a hint only
    }
  }

  protected async cancel(requestId: string): Promise<void> {
    let error: string | null = null;
    try {
      await this.session.request(`queue/${encodeURIComponent(requestId)}`, { method: 'DELETE' });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    this.lines.update((shown) => shown.map((l) => (l.cancel === requestId ? { ...l, cancel: undefined } : l)));
    this.add(cancelLine(error, this.lang()));
  }

  /** A tick on Misato's checklist card: saved by the service, whose card then replaces the shown one. */
  protected async toggle(key: string, tick: { listId: string; itemId: string; done: boolean }): Promise<void> {
    try {
      const r = (await this.session.request('lists/toggle', {
        method: 'POST',
        body: JSON.stringify({ itemId: tick.itemId, done: tick.done }),
      })) as { surface?: unknown };
      if (r?.surface)
        this.lines.update((shown) => shown.map((l) => (l.key === key ? { ...l, surface: r.surface } : l)));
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

  /** This tab's own lines: part of the chat, at the time they are shown. */
  private add(...lines: (CommsLine & { cancel?: string })[]): void {
    const at = Date.now();
    this.show(lines.map((l) => this.stamp({ ...l, key: `local-${++this.local}`, at, sortie: '', chat: true })));
  }

  private stamp(line: TraceLine & { cancel?: string }): Shown {
    const at = new Date(line.at);
    return { ...line, iso: at.toISOString(), time: at.toTimeString().slice(0, 8) };
  }

  private show(lines: readonly Shown[]): void {
    this.lines.update((shown) => mergeTrace(shown, lines) as readonly Shown[]);
    queueMicrotask(() => {
      const el = this.logBox()?.nativeElement;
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
