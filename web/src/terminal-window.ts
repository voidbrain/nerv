import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import type { TerminalSize } from '@voidbrain/bricks/terminal';
import { isOwnerTyping, PasteMode } from '../../src/terminal-paste.ts';
import type { AgentSays, DropAnswer, HostKeyTrouble, TerminalSocketMessage } from '../../src/terminal-view.ts';
import { TREE_FILE } from './files-window.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { droppedItems, type DropAsk } from './terminal-dropped.ts';
import { typingElsewhere } from './terminal-focus.ts';
import { TerminalScreen } from './terminal-screen.ts';
import { TicketWaiter } from './terminal-ticket.ts';
import { TerminalUnguarded } from './terminal-unguarded.ts';

const FRAME = 32 * 1024;
/** F-174-T72: the pauses before each further try to join again; the last one repeats. */
const JOIN_AFTER_MS = [1000, 2000, 4000, 8000, 15_000];
/** The base closed the connection for a reason that trying again does not change: too many pages, bad input. */
const REFUSED = [1013, 1003];

/**
 * F-174-T03: one terminal in its window: the emulator, its socket and what it says when the connection broke or the
 * terminal ended. A terminal goes on without it; shown again it brings back its last output. A connection that broke, as
 * in an update of NERV, is made again by itself (F-174-T72). Each one takes a new one-time ticket. Nothing typed or shown is kept here. Escape belongs to the program in the terminal, so
 * Shift+Escape leaves it for the window's frame.
 */
@Component({
  selector: 'nerv-terminal-window',
  imports: [BxButton, TerminalScreen, TerminalUnguarded],
  host: { '(dragover)': 'over($event)', '(drop)': 'drop($event)' },
  template: `
    <ng-content />
    @if (unguarded()) {
      <nerv-terminal-unguarded [terminal]="terminal()" [locked]="running() && locked()" (confirmed)="confirmed.emit($event)" />
    }
    @if (running() && locked()) {
      <!-- Nothing is connected yet: the line above asks. -->
    } @else if (!running() || lost() || joining()) {
      <div class="bar" role="status" data-testid="tm-state">
        <span>{{ !running() ? ended() || t().tmEnded : joining() ? t().tmJoining : t().tmLost }}</span>
        @if (running() && joining() !== 'host') {
          <bx-button size="sm" data-testid="tm-again" (click)="connect()">{{ t().tmAgain }}</bx-button>
        } @else {
          @if (past()?.again) {
            <bx-button size="sm" data-testid="tm-continue" [disabled]="busy()" (click)="continues.emit()">{{
              t().tmContinue
            }}</bx-button>
          }
          <bx-button size="sm" data-testid="tm-reopen" [disabled]="busy()" (click)="reopen.emit()">{{
            past() ? t().tmStartNew : t().tmReopen
          }}</bx-button>
        }
        @if (!running() && past(); as p) {
          <span class="which" data-testid="tm-which"
            >{{ p.again ? t().tmContinues : of(t().tmNoConversation, p.agent) }}
            {{ p.again === 'silent' ? of(t().tmContinuesSilent, p.agent) : '' }}</span
          >
        }
      </div>
    } @else if (past()?.gone) {
      <div class="bar" role="status" data-testid="tm-gone">
        <span>{{ of(t().tmGone, past()!.agent) }}</span>
        <bx-button size="sm" data-testid="tm-new" [disabled]="busy()" (click)="reopen.emit()">{{
          t().tmStartNew
        }}</bx-button>
      </div>
    } @else if (watching()) {
      <div class="bar" role="status">
        <span data-testid="tm-watch">{{ t().tmWatch }}</span>
        <bx-button size="sm" data-testid="tm-take" (click)="take()">{{ t().tmTake }}</bx-button>
      </div>
    }
    @if (!running() && hostKey(); as k) {
      <div class="key" role="status" data-testid="tm-key">
        @if (k.state === 'changed') {
          <p class="warn">{{ named(t().tmKeyChanged, k) }}</p>
          <p>{{ t().tmKeyChangedDo }}</p>
        } @else {
          <p>{{ named(t().tmKeyUnknown, k) }}</p>
          @if (k.fingerprint) {
            <p>
              {{ t().tmKeyShown }} <code>{{ k.type }} {{ k.fingerprint }}</code>
            </p>
          } @else {
            <p>{{ t().tmKeyUnread }}</p>
          }
          <p>
            {{ t().tmKeyTrust }} <code>ssh {{ k.alias }}</code>
          </p>
        }
      </div>
    }
    <p class="said" role="status" data-testid="tm-drop">{{ said() }}</p>
    <p class="said" role="status" data-testid="tm-input-lost">{{ inputLost() ? t().tmInputLost : '' }}</p>
    @if (choice(); as c) {
      <div class="bar" role="group" [attr.aria-label]="c.ask" data-testid="tm-drop-pick">
        <span>{{ c.ask }}</span>
        @for (f of c.found; track f.label) {
          <bx-button size="sm" (click)="c.pick(f.text)">{{ f.label }}</bx-button>
        }
        <bx-button size="sm" variant="ghost" data-testid="tm-drop-no" (click)="c.pick(undefined)">{{
          t().tmDropNo
        }}</bx-button>
      </div>
    }
    @for (n of rounds(); track n) {
      <nerv-terminal-screen
        [watching]="!!watching()"
        [whole]="whole()"
        [label]="label()"
        [remote]="remote()"
        (key)="press($event)"
        (pasted)="press(pasting.text($event), true)"
        (resized)="fit($event)"
      />
    }
    <ng-content select="[under]" />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 8px;
      font-size: 12px;
      color: var(--muted);
    }
    .bar span {
      overflow-wrap: anywhere;
    }
    .which {
      flex-basis: 100%;
    }
    .key {
      display: grid;
      gap: 8px;
      padding: 0 8px 8px;
      font-size: 12px;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .key p {
      margin: 0;
    }
    .warn {
      color: var(--danger);
    }
    .said {
      margin: 0;
      padding: 8px;
      font-size: 12px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .said:empty {
      display: none;
    }
    /* One window at a time under tabs: nothing around it gives it a height. */
    @container terminals (max-width: 719.98px) {
      :host {
        height: min(60dvh, 480px);
      }
    }
  `,
})
export class TerminalWindow {
  readonly terminal = input.required<string>();
  readonly label = input.required<string>();
  /** It is on another computer. */
  readonly remote = input(false);
  /** Whether the base still has this terminal open. */
  readonly running = input.required<boolean>();
  /** The ID of the terminal the owner opened just now, which takes the typing once; one that comes back does not. */
  readonly fresh = model('');
  /** Whether it took the focus as a new one. */
  private focused = false;
  /** What had the focus when this window was made, such as the box the terminal's folder was picked in. */
  private readonly from = document.activeElement;
  readonly busy = input(false);
  /** F-174-T25: this terminal ended because `ssh` refused the host's key. */
  readonly hostKey = input<HostKeyTrouble>();
  /** F-174-T73: a terminal without the guard; `key` is the owner's yes at the Mac, which only this page holds. */
  readonly unguarded = input(false);
  readonly key = input<string>();
  readonly confirmed = output<string>();
  /**
   * F-174-T51: the agent it was opened for, by name, and whether its conversation can be continued (`TerminalList`);
   * `gone` when the program did not find it. None for a plain shell.
   */
  readonly past = input<{ agent: string; again?: 'says' | 'silent'; gone?: true }>();
  /** F-174-T85: a file of the Files window to paste here once this terminal is connected, as `TREE_FILE` says it. */
  readonly file = input('');
  /** That one was taken, or refused. */
  readonly filed = output<void>();
  readonly size = output<TerminalSize>();
  readonly reopen = output<void>();
  /** F-174-T51: the owner's press on Continue. */
  readonly continues = output<void>();
  /** The connection ended, whatever the reason, or was made again, SSH connected, a conversation is gone or two agents were connected: the list may have changed. */
  readonly dropped = output<void>();
  /** F-174-T05: the agent's state or line changed. */
  readonly says = output<AgentSays>();
  /** The base does not type the agent's command: the owner typed first, or, with the command, the shell showed no prompt. */
  readonly notTyped = output<string | undefined>();

  protected readonly t = inject(Language).t;
  private readonly session = inject(Session);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly screen = viewChild(TerminalScreen);
  /**
   * The connection shown, none before the first: a new one gets a new emulator, since the base sends the kept output
   * again; the last one stays, so what a terminal that ended said can still be read.
   */
  protected readonly rounds = signal<number[]>([]);
  protected readonly lost = signal(false);
  /** F-174-T72: joining again: this page to the base (`base`), or the base to the terminals (`host`). */
  protected readonly joining = signal<'' | 'base' | 'host'>('');
  private tries = 0;
  private again: ReturnType<typeof setTimeout> | undefined;
  protected readonly ended = signal('');
  /** B-618: typed bytes were dropped while NERV joined the terminal host again. */
  protected readonly inputLost = signal(false);
  /** F-174-T04: what came of a drop, and the places the owner picks from. */
  protected readonly said = signal('');
  protected readonly choice = signal<
    { ask: string; found: DropAnswer['found']; pick: (text: string | undefined) => void } | undefined
  >(undefined);
  /** What the drop being looked for has to say at its end. */
  private dropping: Set<string> | undefined;
  protected pasting = new PasteMode();
  /** B-647-T05: the program draws the whole screen itself, as Claude Code after `/tui fullscreen`. */
  protected readonly whole = signal(false);
  private socket: WebSocket | undefined;
  /** The size this window has room for. */
  private cells: TerminalSize | undefined;
  /** F-174-T44: another view types; this one shows the terminal in that view's size. */
  protected readonly watching = signal<TerminalSize | undefined>(undefined);
  /** Kept output's size while it is replayed (`true` once queued), or `undefined` when live. */
  private drawn: TerminalSize | true | undefined;
  /** The emulator is being set to that size, which it reports as if the window had changed. */
  private following = false;
  /** Off while the last output is shown again: the emulator would answer the questions in it. */
  private readonly live = signal(false);
  private gone = false;
  /** Which press of Connect is the newest: only that one connects. */
  private turn = 0;
  private readonly tickets = new TicketWaiter();
  /** Without the guard, and the base wants the owner's yes first. */
  protected readonly locked = signal(false);

  constructor() {
    let first: ReturnType<typeof setTimeout> | undefined;
    // After Bricks has measured the area: it may put the windows under tabs, which makes this one anew.
    afterNextRender(() => (first = setTimeout(() => this.running() && this.connect())));
    // A base that has just started may hear of this terminal only after the page did.
    let ran = true;
    effect(() => {
      const running = this.running();
      if (running && !ran) untracked(() => void this.connect());
      ran = running;
    });
    effect(() => {
      const file = this.file();
      if (!file || !(this.live() || this.lost() || this.ended())) return;
      untracked(() => {
        this.filed.emit();
        this.dropFile(file);
      });
    });
    // The key may come after the window: the list can name the terminal before the answer to its opening is here.
    effect(() => {
      if (this.key()) untracked(() => this.locked() && void this.connect());
    });
    // Before the emulator, which would send it to the program.
    this.host.addEventListener('keydown', (e) => this.leave(e), { capture: true });
    inject(DestroyRef).onDestroy(() => {
      this.gone = true;
      this.choice()?.pick(undefined);
      clearTimeout(first);
      this.disconnect();
    });
  }

  protected named(text: string, { label }: HostKeyTrouble): string {
    return text.replace('{host}', () => label);
  }

  private disconnect(): void {
    this.tickets.cancel();
    const socket = this.socket;
    this.socket = undefined;
    this.drawn = undefined;
    this.live.set(false);
    this.pasting = new PasteMode();
    this.whole.set(false);
    clearTimeout(this.again);
    socket?.close();
  }

  private joinAgain(): void {
    this.joining.set('base');
    const pause = JOIN_AFTER_MS[Math.min(this.tries++, JOIN_AFTER_MS.length - 1)];
    clearTimeout(this.again);
    this.again = setTimeout(() => this.running() && void this.connect(), pause);
  }

  protected async connect(): Promise<void> {
    const key = this.key();
    this.disconnect();
    // A dialog comes only when the owner asks for it, never by itself with a page that comes back.
    this.locked.set(this.unguarded() && !key);
    if (this.locked()) return;
    this.lost.set(false);
    this.inputLost.set(false);
    this.watching.set(undefined);
    const turn = ++this.turn;
    const asked = await this.tickets.ticket(this.session, this.terminal(), this.unguarded() ? key : undefined);
    if (this.gone || turn !== this.turn || asked.kind === 'cancelled') return;
    if (asked.kind === 'timeout') {
      this.joining.set('');
      this.lost.set(true);
      this.dropped.emit();
      return;
    }
    if (asked.kind === 'error') {
      const status = asked.error instanceof RequestError ? asked.error.status : 0;
      if (status === 0 || status >= 500) {
        this.joinAgain();
        return;
      }
      this.joining.set('');
      if (status === 401) this.session.end();
      // NERV started again meanwhile: the yes of before is over.
      else if (this.unguarded() && status === 409) this.locked.set(true);
      else if (status !== 404) this.lost.set(true);
      this.dropped.emit();
      return;
    }
    const { ticket } = asked;
    this.rounds.update(([n = 0]) => [n + 1]);
    const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/terminal?ticket=${ticket}`);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    // Output waits for what came before it: written in one go with it, the emulator would answer before `live`.
    let before = Promise.resolve();
    const write = (output: string | Uint8Array) => (before = before.then(() => this.screen()?.write(output)));
    socket.onopen = () => {
      if (this.socket !== socket) return;
      if (this.joining()) this.dropped.emit();
      this.joining.set('');
      this.tries = 0;
      if (this.cells) this.fit(this.cells);
    };
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') {
        const output = new Uint8Array(data as ArrayBuffer);
        if (this.socket === socket) {
          this.pasting.see(output);
          this.whole.set(this.pasting.wholeScreen);
        }
        void write(output);
        return;
      }
      const said = JSON.parse(data) as TerminalSocketMessage;
      if ('says' in said) return this.says.emit(said.says);
      if ('connected' in said || 'gone' in said || 'talk' in said) {
        this.dropped.emit();
        return;
      }
      if ('rejoining' in said) {
        if (this.socket !== socket) return;
        this.joining.set(said.rejoining ? 'host' : '');
        this.dropped.emit();
        return;
      }
      if ('drawn' in said) {
        if (this.socket !== socket) return;
        if (said.drawn) this.drawn ??= true;
        before = before.then(() => (this.socket === socket ? this.drawSize(said.drawn) : undefined));
        return;
      }
      if ('watch' in said) {
        if (this.socket !== socket) return;
        this.watching.set(said.watch);
        // In its turn: the kept output that follows is drawn in this size.
        before = before.then(() => this.follow());
        return;
      }
      if ('typing' in said) {
        if (this.socket !== socket) return;
        this.watching.set(undefined);
        before = before.then(() => this.ownSize(true));
        return;
      }
      if ('inputLost' in said) {
        if (this.socket !== socket) return;
        this.inputLost.set(true);
        return;
      }
      if ('typed' in said) {
        this.notTyped.emit(said.line);
        return;
      }
      if ('live' in said) {
        // The emulator loads on its own: focus works once it is there.
        void write('').then(() => {
          if (this.socket !== socket) return;
          this.live.set(true);
          // A new one takes the focus once: drawn anew, for a wider page say, it would take it from where the owner is
          // by then. Connected again it gets it back. Never from a field the owner has gone to meanwhile (B-669): what
          // is typed there, and its Enter, would reach the shell.
          const fresh = this.fresh() === this.terminal();
          const free = !typingElsewhere() || (fresh && document.activeElement === this.from);
          if ((fresh || this.focused) && free) this.screen()?.focus();
          if (!fresh) return;
          this.focused = true;
          this.fresh.set('');
        });
        return;
      }
      this.ended.set(said.exit === null ? this.t().tmEnded : `${this.t().tmExit} ${said.exit}`);
    };
    socket.onclose = ({ code }) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.drawn = undefined;
      this.live.set(false);
      this.joining.set('');
      if (!this.ended()) {
        if (REFUSED.includes(code)) this.lost.set(true);
        else this.joinAgain();
      }
      this.dropped.emit();
    };
  }

  protected of(text: string, agent: string): string {
    return text.replaceAll('{agent}', agent);
  }

  /** What the owner types or pastes. */
  protected press(text: string, pasted = false): void {
    if (!this.live() || this.watching()) return;
    this.screen()?.sent(text, pasted);
    if (!this.joining() && isOwnerTyping(text)) this.inputLost.set(false);
    const bytes = new TextEncoder().encode(text);
    // A frame over the service's limit ends the connection, so a long paste goes in parts.
    for (let i = 0; i < bytes.length; i += FRAME)
      if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(bytes.subarray(i, i + FRAME));
  }
  protected over(event: DragEvent): void {
    // Also for a link or a text: without this the browser would leave the page and open what is dropped.
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }
  protected drop(event: DragEvent): void {
    event.preventDefault();
    const file = event.dataTransfer?.getData(TREE_FILE);
    if (file) {
      this.dropFile(file);
      return;
    }
    const all = [...(event.dataTransfer?.items ?? [])].filter((i) => i.kind === 'file');
    if (!this.takes(all.length)) return;
    const { asks, said } = droppedItems(all, this.t());
    void this.paste(asks, said);
  }
  /** F-174-T85: a file of the Files window; the base looks again whether that may show it. */
  private dropFile(ask: string): void {
    if (this.takes(1)) void this.paste(Promise.resolve([{ name: '', ask }]), new Set());
  }
  /** Whether `count` files and folders can be taken now; if not, it is said why. */
  private takes(count: number): boolean {
    const t = this.t();
    if (this.dropping) this.dropping.add(t.tmDropBusy);
    const why = this.dropping
      ? t.tmDropBusy
      : !this.live()
        ? t.tmDropClosed
        : !count
          ? t.tmDropFiles
          : this.watching()
            ? t.tmDropWatch
            : '';
    if (why) this.said.set(why);
    return !why;
  }
  /** Asks the base where the files and folders lie, and pastes their paths together, never with an Enter. */
  private async paste(items: Promise<DropAsk[]>, said: Set<string>): Promise<void> {
    this.dropping = said;
    this.said.set('');
    try {
      let line = '';
      if (!this.pasting.asked) said.add(this.t().tmDropNoPaste);
      else for (const file of await items) line += (await this.find(file, said)) ?? '';
      if (this.gone) return;
      const text = line && this.pasting.path(line);
      if (text && this.watching()) said.add(this.t().tmDropWatch);
      else if (text) {
        this.press(text, true);
        this.screen()?.focus();
      } else if (line) said.add(this.t().tmDropNoPaste);
    } catch (e) {
      said.add(e instanceof RequestError ? e.message : this.t().tmOffline);
    } finally {
      this.dropping = undefined;
      this.said.set([...said].join(' '));
    }
  }
  private async find(file: DropAsk, said: Set<string>): Promise<string | undefined> {
    const { found, partial, unread, silent, asks, unsafe, unsure } = (await this.session.request(
      `terminals/${this.terminal()}/drop`,
      {
        method: 'POST',
        body: file.ask,
      },
    )) as DropAnswer;
    if (this.gone) return undefined;
    if (unsafe) said.add(this.t().tmDropUnsafe);
    if (silent.length) said.add(this.t().tmDropSilent.replace('{folders}', () => silent.join(', ')));
    if (asks) said.add(this.t().tmDropAsks);
    if (unread.length) said.add(this.t().tmDropUnread.replace('{folders}', () => unread.join(', ')));
    if (!found.length) {
      if (!unsafe) said.add(this.t()[partial ? 'tmDropPartial' : 'tmDropNone'].replace('{name}', () => file.name));
      return undefined;
    }
    if (found.length === 1 && !partial && !unsafe && !unsure) return found[0]!.text;
    const asked = partial ? 'tmDropPickPartial' : unsure ? 'tmDropPickFolder' : 'tmDropPick';
    const ask = this.t()[asked].replace('{name}', () => file.name);
    const text = await new Promise<string | undefined>((pick) => this.choice.set({ ask, found, pick }));
    this.choice.set(undefined);
    return text;
  }
  protected take(): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ take: true }));
  }
  private drawSize(size: TerminalSize | null): Promise<void> {
    this.drawn = size ?? undefined;
    return size || this.watching() ? this.follow() : this.ownSize();
  }
  private async follow(size = typeof this.drawn === 'object' ? this.drawn : this.watching()): Promise<void> {
    if (!size) return;
    this.following = true;
    await this.screen()?.resize(size.cols, size.rows);
    this.following = false;
  }
  /** This view types again: in the size it has room for, which the base has not heard yet. */
  private async ownSize(focus = false): Promise<void> {
    if (this.cells) {
      await this.follow(this.cells);
      this.fit(this.cells);
    }
    if (focus) this.screen()?.focus();
  }
  protected fit(size: TerminalSize): void {
    const shown = typeof this.drawn === 'object' ? this.drawn : this.watching();
    const target = shown ?? (this.following ? this.cells : undefined);
    if (target && this.following && size.cols === target.cols && size.rows === target.rows) {
      this.cells ??= typeof this.drawn === 'object' ? { cols: 80, rows: 24 } : size;
      return;
    }
    this.cells = size;
    this.size.emit(size);
    if (shown) return void this.follow(shown);
    if (!this.drawn && this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify({ cols: size.cols, rows: size.rows }));
  }
  private leave(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !event.shiftKey) return;
    const frame =
      this.host.closest<HTMLElement>('section') ??
      this.host.closest('bx-window-layout')?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    event.preventDefault();
    event.stopPropagation();
    frame?.focus();
  }
}
