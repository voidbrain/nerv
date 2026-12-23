import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { BxTerminal, type TerminalSize } from '@voidbrain/bricks/terminal';
import { PasteMode } from '../../src/terminal-paste.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

const FRAME = 32 * 1024;

/**
 * F-174-T03: one terminal in its window: the emulator, its socket and what it says when the connection broke or the
 * terminal ended. A terminal goes on without it; shown again it brings back its last output. Each connection takes a
 * new one-time ticket. Nothing typed or shown is kept here. Escape belongs to the program in the terminal, so
 * Shift+Escape leaves it for the window's frame.
 */
@Component({
  selector: 'nerv-terminal-window',
  imports: [BxButton, BxTerminal],
  template: `
    @if (!running() || lost()) {
      <div class="bar" role="status" data-testid="tm-state">
        <span>{{ running() ? t().tmLost : ended() || t().tmEnded }}</span>
        @if (running()) {
          <bx-button size="sm" data-testid="tm-again" (click)="connect()">{{ t().tmAgain }}</bx-button>
        } @else {
          <bx-button size="sm" data-testid="tm-reopen" [disabled]="busy()" (click)="reopen.emit()">{{
            t().tmReopen
          }}</bx-button>
        }
      </div>
    }
    @for (n of rounds(); track n) {
      <bx-terminal
        data-testid="tm-screen"
        [label]="label() + '. ' + t().tmLeave"
        (key)="type($event)"
        (pasted)="type(pasting.text($event))"
        (resized)="fit($event)"
      />
    }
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
    bx-terminal {
      display: block;
      flex: 1;
      min-height: 0;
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
  /** Whether the base still has this terminal open. */
  readonly running = input.required<boolean>();
  /** The terminal the owner opened just now takes the typing; one that comes back with the page does not. */
  readonly fresh = input(false);
  readonly busy = input(false);
  readonly size = output<TerminalSize>();
  readonly reopen = output<void>();
  /** The connection ended, whatever the reason: the list may have changed. */
  readonly dropped = output<void>();
  /** The base does not type the agent's command: the owner typed first, or, with the command, the shell showed no prompt. */
  readonly notTyped = output<string | undefined>();

  protected readonly t = inject(Language).t;
  private readonly session = inject(Session);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly screen = viewChild(BxTerminal);
  /**
   * The connection shown, none before the first: a new one gets a new emulator, since the base sends the kept output
   * again; the last one stays, so what a terminal that ended said can still be read.
   */
  protected readonly rounds = signal<number[]>([]);
  protected readonly lost = signal(false);
  protected readonly ended = signal('');
  protected pasting = new PasteMode();
  private socket: WebSocket | undefined;
  private cells: TerminalSize | undefined;
  /** Off while the last output is shown again: the emulator would answer the questions in it. */
  private live = false;
  private gone = false;

  constructor() {
    let first: ReturnType<typeof setTimeout> | undefined;
    // After Bricks has measured the area: it may put the windows under tabs, which makes this one anew.
    afterNextRender(() => (first = setTimeout(() => this.running() && this.connect())));
    // Before the emulator, which would send it to the program.
    this.host.addEventListener('keydown', (e) => this.leave(e), { capture: true });
    inject(DestroyRef).onDestroy(() => {
      this.gone = true;
      clearTimeout(first);
      this.drop();
    });
  }

  private drop(): void {
    const socket = this.socket;
    this.socket = undefined;
    this.live = false;
    this.pasting = new PasteMode();
    socket?.close();
  }

  protected async connect(): Promise<void> {
    this.drop();
    this.lost.set(false);
    let ticket: string;
    try {
      ({ ticket } = (await this.session.request(`terminals/${this.terminal()}/ticket`, { method: 'POST' })) as {
        ticket: string;
      });
    } catch (e) {
      if (this.gone) return;
      if (!(e instanceof RequestError && e.status === 404)) this.lost.set(true);
      this.dropped.emit();
      return;
    }
    if (this.gone) return;
    this.rounds.update(([n = 0]) => [n + 1]);
    const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/terminal?ticket=${ticket}`);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    // Output waits for what came before it: written in one go with it, the emulator would answer before `live`.
    let turn = Promise.resolve();
    const write = (output: string | Uint8Array) => (turn = turn.then(() => this.screen()?.write(output)));
    socket.onopen = () => {
      if (this.cells) this.fit(this.cells);
    };
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') {
        const output = new Uint8Array(data as ArrayBuffer);
        if (this.socket === socket) this.pasting.see(output);
        void write(output);
        return;
      }
      const said = JSON.parse(data) as { live: true } | { typed: false; line?: string } | { exit: number | null };
      if ('typed' in said) {
        this.notTyped.emit(said.line);
        return;
      }
      if ('live' in said) {
        // The emulator loads on its own: focus works once it is there.
        void write('').then(() => {
          if (this.socket !== socket) return;
          this.live = true;
          if (this.fresh()) this.screen()?.focus();
        });
        return;
      }
      this.ended.set(said.exit === null ? this.t().tmEnded : `${this.t().tmExit} ${said.exit}`);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.live = false;
      this.lost.set(!this.ended());
      this.dropped.emit();
    };
  }

  protected type(text: string): void {
    if (!this.live) return;
    const bytes = new TextEncoder().encode(text);
    // A frame over the service's limit ends the connection, so a long paste goes in parts.
    for (let i = 0; i < bytes.length; i += FRAME)
      if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(bytes.subarray(i, i + FRAME));
  }
  protected fit(size: TerminalSize): void {
    this.cells = size;
    this.size.emit(size);
    if (this.socket?.readyState === WebSocket.OPEN)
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
