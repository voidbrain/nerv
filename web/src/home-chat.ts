import {
  afterRenderEffect,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
  Injector,
} from '@angular/core';
import { BxButton, BxCard, BxComposer, BxMessage, BxMessageLog, BxToggle } from '@voidbrain/bricks/components';
import { BxSurface, type ChecklistToggle } from '@voidbrain/bricks/surfaces';
import { composerCommands, failureLine, speaker, type CommsWho } from '../../src/comms-view.ts';
import { traceLines, type TraceSurface } from '../../src/comms-trace.ts';
import { shortId } from '../../src/dashboard-view.ts';
import { saidAt, saidFrom } from '../../src/older-messages.ts';
import { CHAT_PICTURE_WORDS } from './chat-picture-words.ts';
import { ChatPicture } from './chat-picture.ts';
import { HeldKey } from './held-key.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { MisatoChat, type Said } from './misato-chat.ts';
import { showOlder } from './older-scroll.ts';
import { OwnerQuestions } from './owner-questions.ts';
import { Session } from './session.ts';
import { surfacePhotos } from './surface-photos.ts';
import { Voice } from './voice.ts';

/** A tick, told to the other tabs that show the same list (F-082). */
interface Tick {
  listId: string;
  itemId: string;
  done: boolean;
}

/**
 * F-130-T33, F-130-T34: the chat with Misato on Home: the tab's one conversation (misato-chat.ts), the slash commands,
 * an answer's checklist or recipe (from its sortie's trace), and speaking (voice.ts): the heard words wait here for a
 * yes.
 */
@Component({
  selector: 'nerv-home-chat',
  imports: [BxButton, BxCard, BxComposer, BxMessage, BxMessageLog, BxSurface, BxToggle, ChatPicture, OwnerQuestions],
  template: `
    <bx-card heading="Misato" [headingLevel]="2" [stretch]="true">
      @if (chat.more()) {
        <bx-button bx-card-meta class="older" size="sm" variant="ghost" (pressed)="older()">{{ t().cmOlder }}</bx-button>
      }
      <bx-button bx-card-meta class="fresh" size="sm" variant="ghost" [attr.title]="t().cmNewWhat" (pressed)="chat.fresh()">{{ t().cmNew }}</bx-button>
      <div class="talk">
        <bx-message-log [label]="t().hmChatLog">
          @for (m of chat.lines(); track m.key) {
            @if (memory()?.at === $index) {
              <bx-message who="Maya" data-who="memory">{{ memory()?.text }}</bx-message>
            }
            <bx-message [who]="name(m)" [own]="m.who === 'you'" [tone]="tone(m)" [time]="time(m)" [datetime]="iso(m)" [context]="from(m)" [attr.data-who]="m.who"
              >{{ m.text }}
              @if (surfaces().get(m.key); as surface) {
                <bx-surface [surface]="surface" [photoSources]="photos()" (checklistToggle)="tick($event)" />
              }
            </bx-message>
          } @empty {
            <p class="muted">{{ t().hmChatStart }}</p>
          }
          @if (memory()?.at === chat.lines().length) {
            <bx-message who="Maya" data-who="memory">{{ memory()?.text }}</bx-message>
          }
        </bx-message-log>
        <nerv-owner-questions />
        <p class="muted wait" role="status">
          @if (chat.pending()) {
            {{ chat.queued()?.text ?? t().wcPending }}
            @if (chat.queued(); as q) {
              <bx-button class="unqueue" size="sm" variant="secondary" (pressed)="chat.cancel(q)">{{ t().cmCancel }}</bx-button>
            }
          }
        </p>
        @if (chat.unread()) {
          <p class="muted" role="status">
            {{ t().wcUnread }}
            <bx-button size="sm" variant="secondary" (pressed)="chat.older()">{{ t().smTryAgain }}</bx-button>
          </p>
        }
        @if (voice.draft(); as d) {
          <div class="heard" role="group" [attr.aria-label]="t().voHeard">
            <p role="status">
              <span class="muted">{{ t().voHeard }}</span> {{ d.transcript }}
            </p>
            @if (d.refused) {
              <p class="warn">{{ t().voRefused }}</p>
            }
            <p class="acts">
              @if (!d.refused) {
                <bx-button class="yes" size="sm" variant="primary" (pressed)="answer(true)">{{ t().voYes }}</bx-button>
              }
              <bx-button class="no" size="sm" variant="secondary" (pressed)="answer(false)">{{ t().voNo }}</bx-button>
            </p>
          </div>
        }
        <nerv-chat-picture />
        <bx-composer
          [label]="t().cmLabel"
          [placeholder]="t().hmPlaceholder"
          [sendLabel]="t().cmSend"
          [commands]="commands()"
          [commandsLabel]="t().cmCommands"
          (send)="send($event)"
        >
          <span bx-composer-actions class="acts">
            @if (voice.canListen) {
              <bx-button class="speak" size="sm" variant="secondary" (pressed)="voice.listening() ? voice.deafen() : voice.listen()">{{
                voice.listening() ? t().voStopListening : t().voSpeak
              }}</bx-button>
            }
          </span>
        </bx-composer>
        @if (voice.listening()) {
          <p class="listening" role="status">● {{ t().voListening }}</p>
        }
        @if (voice.unheard(); as why) {
          <p class="warn" role="status">{{ why === 'blocked' ? t().voBlocked : t().voNothing }}</p>
        }
        @if (voice.unread()) {
          <p class="warn" role="status">{{ t().voUnread }}</p>
        }
        @if (voice.keptQuiet()) {
          <p class="muted" role="status">{{ pictureWords().notAloud }}</p>
        }
        <p class="acts">
          <bx-toggle class="aloud" [checked]="voice.aloud()" (checkedChange)="voice.setAloud($event)">{{ t().voAloud }}</bx-toggle>
          @if (voice.speaking()) {
            <bx-button class="stop" size="sm" variant="secondary" (pressed)="voice.stop()">{{ t().voStop }}</bx-button>
          }
        </p>
        @if (voice.canListen) {
          <p class="muted">{{ t().voMaker }}</p>
        }
        @if (voice.voiceIsOnline()) {
          <p class="muted" role="status">{{ t().voOnline }}</p>
        }
      </div>
    </bx-card>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
    }
    bx-card {
      flex: 1;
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
    .warn {
      color: var(--warn);
      font-size: 13px;
    }
    .listening {
      color: var(--accent);
      font-size: 13px;
    }
    .wait:empty {
      display: none;
    }
    .talk {
      flex: 1 0 auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    /* The log takes the height left, 8rem at least, and scrolls; the card grows with all the rest. */
    bx-message-log {
      --bx-log-padding: 0;
      --bx-log-max-height: none;
      flex: 1 1 0;
      min-height: 8rem;
      display: flex;
      flex-direction: column;
      gap: 10px;
      overflow-wrap: anywhere;
    }
    bx-message-log:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    bx-surface {
      display: block;
      margin-top: 4px;
    }
    .acts {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 12px;
      align-items: center;
    }
    /* Wholly in view after the scroll, also when its place falls between two pixels. */
    .heard .acts {
      scroll-margin-block: 4px;
    }
    .heard {
      display: grid;
      gap: 6px;
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-left: 3px solid var(--warn);
      border-radius: 4px;
      background: var(--panel2);
      overflow-wrap: anywhere;
    }
    @media (max-width: 850px), (pointer: coarse) {
      bx-composer {
        --bx-font-size-md: var(--control-font);
      }
    }
    /* On a phone the message box has the row for itself: Speak shares the next one with Send. */
    @media (max-width: 480px) {
      bx-composer .acts {
        flex: 1 1 60%;
      }
    }
    /* On a phone the page scrolls, so the chat has a least height of its own. */
    @media (max-width: 700px) {
      :host {
        flex: none;
        min-height: 30rem;
      }
    }
  `,
})
export class HomeChat {
  private readonly session = inject(Session);
  private readonly key = inject(HeldKey);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly feed = inject(LiveFeed);
  private readonly language = inject(Language);
  protected readonly chat = inject(MisatoChat);
  protected readonly voice = inject(Voice);
  protected readonly t = this.language.t;
  protected readonly pictureWords = computed(() => CHAT_PICTURE_WORDS[this.language.lang()]);
  private readonly catalog = signal<unknown>(null);
  protected readonly commands = computed(() => composerCommands(this.catalog(), this.language.lang()));
  /** What was ticked here or in another tab since the lists were read, by item. */
  private readonly ticked = signal<ReadonlyMap<string, boolean>>(new Map());
  private readonly tabs = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('nerv-lists');

  /** Each answer's card, by the line it belongs to; a checklist with the ticks since. */
  protected readonly surfaces = computed(() => {
    const cards = new Map<string, TraceSurface>();
    for (const l of traceLines(this.feed.trace(), this.language.lang())) if (l.surface) cards.set(l.sortie, l.surface);
    const ticked = this.ticked();
    const out = new Map<string, unknown>();
    for (const line of this.chat.lines()) {
      const surface = line.answers && cards.get(shortId(line.answers));
      if (!surface) continue;
      const props = (surface as { props?: { items?: { id: string; done: boolean }[] } }).props;
      const items = props?.items?.map((i) => ({ ...i, done: ticked.get(i.id) ?? i.done }));
      out.set(line.key, items ? { ...surface, props: { ...props, items } } : surface);
    }
    return out;
  });

  protected readonly photos = surfacePhotos(() => [...this.surfaces().values()]);

  protected readonly memory = computed(() => this.chat.memory(this.chat.lines()));

  constructor() {
    this.session
      .request('commands')
      .then((body) => this.catalog.set(body))
      .catch(() => undefined);
    // The last answer's sortie stays current in the feed, so its checklist arrives.
    effect(() => {
      const sortie = this.chat
        .lines()
        .filter((l) => l.answers)
        .at(-1)?.answers;
      if (sortie) untracked(() => void this.feed.follow(sortie));
    });
    // On a low screen the heard words push their buttons below the edge; `nearest` leaves a page that shows them as it is.
    afterRenderEffect(() => {
      if (this.voice.draft()) this.host.querySelector('.heard .acts')?.scrollIntoView({ block: 'nearest' });
    });
    if (this.tabs)
      this.tabs.onmessage = ({ data }: MessageEvent<Partial<Tick> | null>) => {
        if (typeof data?.itemId === 'string' && typeof data.done === 'boolean') this.mark(data.itemId, data.done);
      };
    inject(DestroyRef).onDestroy(() => {
      this.tabs?.close();
      this.voice.leave();
    });
  }

  protected name(m: Said): string {
    return speaker(m.who as CommsWho, this.language.lang());
  }
  /** Only what went wrong or waits has a colour: a plain answer needs none. */
  protected tone(m: Said) {
    return m.tone === 'ok' ? 'none' : m.tone;
  }
  protected time(m: Said): string {
    return saidAt(m.at, this.language.lang());
  }
  protected from(m: Said): string {
    return saidFrom(m.from, this.language.lang());
  }
  protected iso(m: Said): string {
    return new Date(m.at).toISOString();
  }

  protected older(): void {
    void showOlder(this.host, this.injector, () => this.chat.older());
  }

  protected send(text: string): void {
    void this.chat.send(text, '', undefined, true).then(() => this.feed.refresh());
  }

  /**
   * The owner's answer to the heard words. Their buttons go, so the focus returns to Speak, for the next request, once
   * the key is up; not from where the owner has gone meanwhile.
   */
  protected answer(yes: boolean): void {
    this.key.whenUp(() => {
      const now = document.activeElement;
      if (!now || now === document.body || now.closest('.heard'))
        this.host.querySelector<HTMLElement>('.speak button')?.focus();
    });
    if (yes) void this.voice.confirm();
    else this.voice.draft.set(null);
  }

  private mark(itemId: string, done: boolean): void {
    this.ticked.update((all) => new Map(all).set(itemId, done));
  }

  protected async tick(change: ChecklistToggle): Promise<void> {
    this.mark(change.itemId, change.done);
    this.tabs?.postMessage({ listId: change.listId, itemId: change.itemId, done: change.done } satisfies Tick);
    try {
      await this.session.request('lists/toggle', {
        method: 'POST',
        body: JSON.stringify({ itemId: change.itemId, done: change.done }),
      });
    } catch (e) {
      this.mark(change.itemId, !change.done);
      this.chat.say(failureLine(e instanceof Error ? e.message : String(e), this.language.lang()));
    }
  }
}
