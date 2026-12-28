import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import { BxButton, BxSelect } from '@voidbrain/bricks/components';
import type { SavedWindow, TerminalList } from '../../src/terminal-view.ts';
import { TALK_WORDS } from './agents-talk-words.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { windowTitle } from './window-title.ts';

/**
 * F-174-T43: in an agent's window: connect it with another agent window, by the owner's press each time; then with whom,
 * since when, how many messages, and End. A wish of the agent is a line that takes no focus.
 */
@Component({
  selector: 'nerv-agents-talk',
  imports: [BxButton, BxSelect],
  template: `
    @if (talk()?.with; as link) {
      <div class="strip" role="group" [attr.aria-label]="connected()" data-testid="at-link">
        <span class="who">{{ connected() }}</span>
        <span role="status" data-testid="at-count">{{ count() }}</span>
        @if (link.messages >= link.limit) {
          <bx-button size="sm" data-testid="at-more" [disabled]="busy()" (click)="press({ do: 'more' })">{{
            w().more
          }}</bx-button>
        }
        <bx-button
          size="sm"
          data-testid="at-end"
          [ariaLabel]="w().endOf.replace('{name}', name(link.id))"
          [disabled]="busy()"
          (click)="press({ do: 'end' })"
          >{{ w().end }}</bx-button
        >
        <span class="meta">{{ link.messages ? w().hides : w().start }}</span>
      </div>
    } @else if (talk(); as free) {
      @if (free.wish || asking()) {
        <div class="strip" role="group" [attr.aria-label]="w().group" data-testid="at-ask">
          @if (free.wish) {
            <span class="who" role="status" data-testid="at-wish">{{ w().wish }}</span>
          }
          @if (others().length) {
            <bx-select
              size="sm"
              data-testid="at-with"
              [ariaLabel]="w().which"
              [options]="others()"
              [value]="other()"
              (valueChange)="other.set($event)"
            />
            <bx-button
              size="sm"
              variant="primary"
              data-testid="at-connect"
              [disabled]="busy()"
              (click)="press({ do: 'connect', with: other() })"
              >{{ w().connect }}</bx-button
            >
          } @else {
            <span>{{ w().alone }}</span>
          }
          <bx-button size="sm" data-testid="at-no" [disabled]="busy()" (click)="no()">{{
            free.wish ? w().later : w().cancel
          }}</bx-button>
          <span class="meta" data-testid="at-why">{{ w().why }}</span>
        </div>
      } @else if (others().length) {
        <div class="offer">
          <bx-button size="sm" variant="ghost" data-testid="at-open" (click)="ask()">{{ w().ask }}</bx-button>
        </div>
      }
    }
    <p role="status" data-testid="at-note">{{ note() }}</p>
  `,
  styles: `
    .strip,
    .offer {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 12px;
      padding: 4px 8px;
      font-size: 12px;
      color: var(--text);
      border-bottom: 1px solid var(--border);
    }
    .strip {
      background: color-mix(in srgb, var(--accent) 12%, var(--panel));
      border-block: 1px solid var(--accent);
    }
    .offer {
      justify-content: flex-end;
      padding-block: 0;
    }
    .who {
      flex: 1 1 200px;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .meta {
      flex-basis: 100%;
      color: var(--text);
    }
    p {
      margin: 0;
      padding: 4px 8px;
      font-size: 12px;
      color: var(--warn);
    }
    p:empty {
      display: none;
    }
  `,
})
export class AgentsTalk {
  private readonly language = inject(Language);
  private readonly session = inject(Session);
  readonly terminal = input.required<string>();
  readonly list = input.required<TerminalList | null>();
  /** For the names, which count a second window of the same agent and folder. */
  readonly windows = input.required<readonly SavedWindow[]>();
  /** The list may have changed. */
  readonly changed = output<void>();

  protected readonly w = computed(() => TALK_WORDS[this.language.lang()]);
  protected readonly talk = computed(() => this.list()?.terminals.find((x) => x.id === this.terminal())?.talk);
  /** The other agent windows that are free. */
  protected readonly others = computed(() =>
    (this.list()?.terminals ?? [])
      .filter((x) => x.id !== this.terminal() && x.talk && !x.talk.with)
      .map((x) => ({ value: x.id, label: this.name(x.id) })),
  );
  /** The one picked, while it is free. */
  protected readonly other = linkedSignal<{ value: string }[], string>({
    source: this.others,
    computation: (all, before) => all.find((x) => x.value === before?.value)?.value ?? all[0]?.value ?? '',
  });
  protected readonly asking = signal(false);
  protected readonly busy = signal(false);
  protected readonly note = signal('');

  protected name(id: string): string {
    const window = this.windows().find((x) => x.id === id);
    if (window) return windowTitle(window, this.windows(), this.list(), this.language.t());
    return this.list()?.terminals.find((x) => x.id === id)?.label ?? '';
  }
  protected readonly connected = computed(() => {
    const link = this.talk()?.with;
    if (!link) return '';
    const time = new Date(link.at).toLocaleTimeString(this.language.lang(), {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return this.w()
      .connected.replace('{name}', () => this.name(link.id))
      .replace('{time}', time);
  });
  protected readonly count = computed(() => {
    const { messages = 0, limit = 0 } = this.talk()?.with ?? {};
    const text = messages >= limit ? this.w().stopped : this.w().count;
    return text.replace('{n}', String(messages)).replace('{max}', String(limit));
  });

  /** The owner's press took the button away: the keyboard goes on at the first control of what came instead. */
  private pressed = false;
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  constructor() {
    effect(() => {
      const linked = !!this.talk()?.with;
      this.asking();
      if (this.busy()) return;
      untracked(() => {
        if (linked) this.asking.set(false);
        if (!this.pressed) return;
        const go = () => {
          if (document.activeElement !== document.body) return;
          this.pressed = false;
          this.host.querySelector<HTMLElement>('select, button')?.focus();
        };
        afterNextRender(go, { injector: this.injector });
      });
    });
  }
  protected ask(): void {
    this.pressed = true;
    this.asking.set(true);
  }
  protected no(): void {
    this.pressed = true;
    this.asking.set(false);
    this.note.set('');
    if (this.talk()?.wish) void this.press({ do: 'later' });
  }
  protected async press(what: { do: 'connect' | 'end' | 'more' | 'later'; with?: string }): Promise<void> {
    this.pressed = true;
    this.busy.set(true);
    this.note.set('');
    try {
      await this.session.request(`terminals/${this.terminal()}/talk`, { method: 'POST', body: JSON.stringify(what) });
    } catch (e) {
      this.pressed = false;
      this.note.set(e instanceof RequestError && e.status ? e.message : this.w().offline);
    } finally {
      this.busy.set(false);
      this.changed.emit();
    }
  }
}
