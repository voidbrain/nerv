import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, ElementRef, inject, Injector, input, signal, untracked } from '@angular/core';
import { BxCard, BxComposer, BxMessage, BxMessageLog } from '@voidbrain/bricks/components';
import { BxSurface, type ChecklistToggle } from '@voidbrain/bricks/surfaces';
import { composerCommands, failureLine, speaker } from '../../src/comms-view.ts';
import {
  filterLabel,
  filterTrace,
  TRACE_FILTERS,
  traceEmpty,
  traceLines,
  traceSpeaker,
  type TraceFilter,
  type TraceLine,
} from '../../src/comms-trace.ts';
import { TRACE_KEEP } from '../../src/trace-event.ts';
import { shortId } from '../../src/dashboard-view.ts';
import { markOf } from '../../src/pixel-mark.ts';
import { saidAt, saidFrom } from '../../src/older-messages.ts';
import { hasWords, searchNote } from '../../src/sorties-view.ts';
import { LiveFeed } from './live-feed.ts';
import { ChatPicture } from './chat-picture.ts';
import { Language } from './language.ts';
import { MisatoChat, type Said } from './misato-chat.ts';
import { showOlder } from './older-scroll.ts';
import { OwnerQuestions } from './owner-questions.ts';
import { PixelMark } from './pixel-mark.ts';
import { Session } from './session.ts';
import { surfacePhotos } from './surface-photos.ts';
import { ThemeService } from './theme.ts';

/**
 * F-130-T26: the trace of Misato and Maya (the live feed's sortie events, src/comms-trace.ts) joins the chat lines in
 * one log, with the All, This sortie and Chat only filter of live.js; a reply shows its checklist or recipe
 * (bx-surface), and a request queued behind others says how many are ahead, with Cancel.
 *
 * B-405-T03: under Eva as on the old page: its title, the filters in the title bar, each line on one row with the
 * speaker's portrait (web/src/eva-dashboard.css). The log and the field are the same elements in every theme.
 *
 * F-130-T08: the Comms chat on /full, moved from the old dashboard: the composer with its slash-command menu
 * (GET /api/commands), a request to Misato or a command to Maya, New conversation, and the
 * answers in a polite log. The words come from src/comms-view.ts, shared with its tests. The conversation is the
 * floating chat's (F-250-T01, misato-chat.ts): what is said in one shows in the other.
 */
@Component({
  selector: 'nerv-comms-panel',
  imports: [
    BxCard,
    PixelMark,
    NgTemplateOutlet,
    BxComposer,
    BxMessage,
    BxMessageLog,
    BxSurface,
    ChatPicture,
    OwnerQuestions,
  ],
  template: `
    <bx-card class="nerv-panel" flow [heading]="eva() ? t().cmTitleEva : t().cmTitle" headingId="dash-comms" id="comms">
      @if (eva()) {
        <div bx-card-meta class="cm-bar"><ng-container [ngTemplateOutlet]="filterBar" /></div>
      } @else {
        <ng-container [ngTemplateOutlet]="filterBar" />
      }
      @if (chat.unread()) {
        <p class="meta" role="status" data-testid="cm-unread">
          {{ t().wcUnread }}
          <button type="button" class="fresh" (click)="chat.older()">{{ t().smTryAgain }}</button>
        </p>
      }
      @if (find().trim()) {
        <p class="meta" data-testid="cm-find">{{ found() }}</p>
      }
      <bx-message-log [label]="t().cmTitle" data-testid="cm-log">
        @for (m of lines(); track m.key) {
          @if (memory()?.at === $index) {
            <bx-message who="Maya" data-who="memory">
              @if (eva()) {
                <nerv-pixel-mark bx-message-avatar key="maya" />
              }
              {{ memory()?.text }}</bx-message>
          }
          <bx-message
            [who]="name(m.who)"
            [own]="m.who === 'you'"
            [tone]="m.tone"
            [time]="clock(m.at)"
            [datetime]="iso(m.at)"
            [context]="where(m)"
            [attr.data-who]="m.who"
            [attr.data-sortie]="m.sortie || null"
            >
            @if (eva()) {
              <nerv-pixel-mark bx-message-avatar [key]="mark(m.who)" />
            }
            {{ m.text }}
            @if (m.cancel) {
              <button type="button" class="fresh" data-testid="cm-cancel" (click)="chat.cancel($any(m))">{{ t().cmCancel }}</button>
            }
            @if (m.surface) {
              <bx-surface [surface]="m.surface" [photoSources]="photos()" (checklistToggle)="toggle($event)" />
            }
          </bx-message>
        } @empty {
          @if (!find().trim()) {
            <p class="meta">{{ empty() }}</p>
          }
        }
        @if (memory()?.at === lines().length) {
          <bx-message who="Maya" data-who="memory">
              @if (eva()) {
                <nerv-pixel-mark bx-message-avatar key="maya" />
              }
              {{ memory()?.text }}</bx-message>
        }
      </bx-message-log>
      <nerv-owner-questions />
      <nerv-chat-picture />
      <bx-composer
        [label]="t().cmLabel"
        [placeholder]="t().cmPlaceholder"
        [sendLabel]="t().cmSend"
        [commands]="commands()"
        [commandsLabel]="t().cmCommands"
        (send)="send($event)"
      >
        @if (eva()) {
          <nerv-pixel-mark bx-composer-avatar key="you" />
        }
        <button bx-composer-actions type="button" class="fresh" data-testid="cm-new" [title]="t().cmNewWhat" (click)="chat.fresh()">
          {{ t().cmNew }}
        </button>
      </bx-composer>
    </bx-card>
    <ng-template #filterBar>
      <div class="cm-filters" role="group" [attr.aria-label]="t().cmFilter" data-testid="cm-filters">
        @for (f of filters; track f) {
          <button type="button" class="cm-btn" [attr.aria-pressed]="filter() === f" [attr.data-filter]="f" (click)="filter.set(f)">
            {{ label(f) }}
          </button>
        }
        @if (chat.more()) {
          <button type="button" class="cm-btn cm-older" data-testid="cm-older" (click)="older()">{{ t().cmOlder }}</button>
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
    /* bx-message-log keeps the end in view while the reader is there, and stays put once they scroll up. */
    bx-message-log {
      --bx-log-max-height: 22rem;
      --bx-log-padding: 0;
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
    .cm-older {
      margin-inline-start: auto;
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
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly theme = inject(ThemeService);
  protected readonly eva = computed(() => this.theme.choice().theme === 'eva');
  protected readonly mark = markOf;
  private readonly lang = computed(() => this.language.lang());
  private readonly catalog = signal<unknown>(null);
  protected readonly commands = computed(() => composerCommands(this.catalog(), this.lang()));
  /** The sortie picked in Sorties (its full id): This sortie shows its trace, and the feed keeps it current. */
  readonly sortie = input<string | null>(null);
  /** F-130-T42: the search in Sorties: only the lines with its words stay. */
  readonly find = input('');
  protected readonly filters = TRACE_FILTERS;
  protected readonly filter = signal<TraceFilter>('all');
  protected readonly chat = inject(MisatoChat);
  private readonly all = computed<readonly (TraceLine & Partial<Said>)[]>(() =>
    [...traceLines(this.feed.trace(), this.lang()), ...this.chat.said().filter((l) => !l.kept)]
      .sort((a, b) => a.at - b.at)
      .slice(-TRACE_KEEP),
  );
  /** F-250-T03: what was read back, without what the trace or this tab's own lines show already. */
  private readonly kept = computed(() => {
    const shown = new Set(this.all().map((l) => l.key));
    const answered = new Set(this.chat.said().flatMap((l) => (l.kept ? [] : (l.exchange ?? []))));
    return this.chat.said().filter((l) => l.kept && !shown.has(l.key) && !answered.has(l.exchange ?? ''));
  });
  protected readonly lines = computed(() => {
    const some = (lines: readonly (TraceLine & Partial<Said>)[], shown?: number) =>
      filterTrace(
        lines.filter((l) => hasWords(`${l.sortie} ${l.text}`, this.find())),
        this.filter(),
        this.sortie() ? shortId(this.sortie()!) : '',
        shown,
      );
    // The trace has lines of other channels too: what was read back knows from where.
    const from = new Map(this.chat.said().flatMap((l) => (l.kept && l.from ? [[l.exchange, l.from] as const] : [])));
    return [...some(this.kept(), Infinity), ...some(this.all())]
      .sort((a, b) => a.at - b.at)
      .map((l) => {
        // Every line of a request belongs to its exchange, so the line about her memory never stands inside one.
        const exchange = l.exchange ?? (l.sortie ? l.key.split(':')[0] : undefined);
        return { ...l, exchange, from: l.chat ? from.get(exchange) : undefined };
      });
  });
  protected readonly photos = surfacePhotos(() => this.lines().map((l) => l.surface));
  protected readonly memory = computed(() => (this.find().trim() ? null : this.chat.memory(this.lines())));
  protected readonly found = computed(() => searchNote(this.find(), this.lines().length, this.lang()));
  protected readonly empty = computed(() => traceEmpty(this.filter(), this.lang()));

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
    return saidAt(at, this.lang(), Date.now(), true);
  }

  protected where(m: TraceLine & Partial<Said>): string {
    return [m.sortie, saidFrom(m.from, this.lang())].filter(Boolean).join(' · ');
  }

  protected older(): void {
    void showOlder(this.host, this.injector, () => this.chat.older());
  }

  protected iso(at: number): string {
    return new Date(at).toISOString();
  }

  protected async send(text: string): Promise<void> {
    if (!text.trim()) return;
    const sortieId = await this.chat.send(text, '', undefined, true);
    if (sortieId) void this.feed.follow(sortieId);
    void this.feed.refresh();
  }

  /** A tick on a reply's checklist: POST /api/lists/toggle, as live.js; the card shows the tick at once. */
  protected async toggle(change: ChecklistToggle): Promise<void> {
    try {
      await this.session.request('lists/toggle', {
        method: 'POST',
        body: JSON.stringify({ itemId: change.itemId, done: change.done }),
      });
    } catch (e) {
      this.chat.say(failureLine(e instanceof Error ? e.message : String(e), this.lang()));
    }
  }
}
