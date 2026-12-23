import { Component, DestroyRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { BxButton, BxSelect } from '@voidbrain/bricks/components';
import { BxTerminal, type TerminalSize } from '@voidbrain/bricks/terminal';
import { PasteMode } from '../../src/terminal-paste.ts';
import type { TerminalList, TerminalView } from '../../src/terminal-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { Panel } from './ui.ts';

const FRAME = 32 * 1024;

/**
 * F-174-T02: the terminals of this base (`/api/terminals`), one shown at a time until the windows of F-174-T03. A
 * terminal goes on when the page closes; showing it again brings back its last output. Each connection takes a new
 * one-time ticket. Nothing typed or shown is kept here.
 */
@Component({
  selector: 'nerv-terminals-panel',
  imports: [BxButton, BxSelect, BxTerminal, Panel],
  template: `
    @if (list() || note()) {
      <nerv-panel [heading]="t().tmTitle" headingId="coding-terminals">
        @if (list(); as l) {
          @if (l.off) {
            <p class="meta" data-testid="tm-off">{{ l.off === 'no-guard' ? t().tmNoGuard : t().tmNoPackage }}</p>
          } @else {
            <div class="row">
              <bx-select
                data-testid="tm-folder"
                [ariaLabel]="t().tmFolder"
                [options]="folders()"
                [value]="folder()"
                (valueChange)="picked.set($event)"
              />
              <bx-button size="sm" data-testid="tm-open" [disabled]="busy() || full() || !folder()" (click)="open()">{{
                t().tmOpen
              }}</bx-button>
              <span class="meta">{{ t().tmCount }} {{ l.terminals.length }} / {{ l.max }}</span>
            </div>
            <p class="meta" data-testid="tm-guard">{{ t().tmGuard }}</p>
            @if (l.mainMoved.length) {
              <p class="meta moved" data-testid="tm-moved">{{ t().tmMoved }} {{ l.mainMoved.join(', ') }}</p>
            }
            @if (l.terminals.length) {
              <ul class="rows" data-testid="tm-list">
                @for (x of l.terminals; track x.id) {
                  <li class="row">
                    <span class="title">{{ x.label }}</span>
                    <bx-button size="sm" variant="secondary" [disabled]="shown() === x.id" (click)="show(x.id)"
                      >{{ t().tmShow }}<span class="sr-only"> · {{ x.label }}</span></bx-button
                    >
                    <bx-button size="sm" variant="secondary" data-testid="tm-close" (click)="close(x)"
                      >{{ t().tmClose }}<span class="sr-only"> · {{ x.label }}</span></bx-button
                    >
                  </li>
                }
              </ul>
            }
          }
        }
        <p class="meta" role="status" data-testid="tm-note">{{ note() }}</p>
        @if (lost()) {
          <bx-button size="sm" variant="secondary" data-testid="tm-again" (click)="show(lost())">{{ t().tmAgain }}</bx-button>
        }
        @if (shown(); as id) {
          @for (one of [id]; track one) {
            <bx-terminal
              data-testid="tm-screen"
              [label]="t().tmTitle + ' · ' + label()"
              (key)="type($event)"
              (pasted)="paste($event)"
              (resized)="fit($event)"
            />
          }
        }
      </nerv-panel>
    }
  `,
  styles: `
    nerv-panel {
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-control-bg: var(--panel2);
      --bx-control-fg: var(--text);
      --bx-control-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-terminal-bg: var(--bg);
      --bx-terminal-fg: var(--text);
      --bx-terminal-cursor: var(--accent);
      --bx-terminal-blue: var(--accent);
      --bx-terminal-cyan: var(--muted);
      --bx-terminal-red: var(--danger);
      --bx-terminal-green: var(--ok);
      --bx-terminal-yellow: var(--warn);
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .rows {
      list-style: none;
      margin: 12px 0 0;
      padding: 0;
      display: grid;
      gap: 8px;
    }
    .title {
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .meta {
      margin: 0;
      font-size: 12px;
      color: var(--muted);
    }
    .moved {
      color: var(--warn);
    }
    p.meta:not(:empty) {
      margin-top: 8px;
    }
    bx-terminal {
      display: block;
      height: 420px;
      margin-top: 12px;
    }
  `,
})
export class TerminalsPanel {
  protected readonly t = inject(Language).t;
  private readonly session = inject(Session);
  protected readonly list = signal<TerminalList | null>(null);
  protected readonly picked = signal('');
  protected readonly shown = signal('');
  /** The terminal whose connection broke while it still ran. */
  protected readonly lost = signal('');
  protected readonly busy = signal(false);
  protected readonly note = signal('');
  protected readonly folders = computed(() =>
    (this.list()?.folders ?? []).map((f) => ({
      value: f.id,
      label: (f.id === 'home' ? this.t().tmHome : f.label) + (f.readOnly ? ` · ${this.t().tmReadOnly}` : ''),
    })),
  );
  protected readonly folder = computed(
    () => this.picked() || (this.list()?.folders.find((f) => !f.readOnly)?.id ?? ''),
  );
  protected readonly full = computed(() => (this.list()?.terminals.length ?? 0) >= (this.list()?.max ?? 0));
  protected readonly label = computed(() => this.list()?.terminals.find((x) => x.id === this.shown())?.label ?? '');
  private readonly screen = viewChild(BxTerminal);
  private socket: WebSocket | undefined;
  private size: TerminalSize | undefined;
  /** Off while the last output is shown again: the emulator would answer the questions in it. */
  private live = false;
  private pasting = new PasteMode();

  constructor() {
    effect(() => {
      if (this.session.token()) void this.read();
    });
    effect(() => {
      const screen = this.screen();
      const id = this.shown();
      if (screen && id) void this.connect(id, screen);
    });
    inject(DestroyRef).onDestroy(() => this.drop());
  }

  private async read(): Promise<void> {
    try {
      this.list.set((await this.session.request('terminals')) as TerminalList);
    } catch (e) {
      this.list.set(null);
      // A base without terminals knows no such route: no panel.
      if (e instanceof RequestError && e.status === 404) this.note.set('');
      else this.failed(e);
    }
  }
  private failed(e: unknown): void {
    const status = e instanceof RequestError ? e.status : 0;
    // Only the admin token gets a 403 here; the refusal of an action carries the server's own words.
    this.note.set(status === 0 ? this.t().tmOffline : status === 403 ? this.t().tmSignIn : (e as Error).message);
  }

  protected async open(): Promise<void> {
    this.busy.set(true);
    this.note.set(this.t().tmOpening);
    try {
      const { id } = (await this.session.request('terminals', {
        method: 'POST',
        body: JSON.stringify({ folder: this.folder(), ...this.size }),
      })) as { id: string };
      this.note.set('');
      await this.read();
      this.show(id);
    } catch (e) {
      this.failed(e);
    } finally {
      this.busy.set(false);
    }
  }

  protected show(id: string): void {
    this.drop();
    this.lost.set('');
    this.note.set('');
    this.shown.set(id);
  }

  protected async close(x: TerminalView): Promise<void> {
    try {
      await this.session.request(`terminals/${x.id}`, { method: 'DELETE' });
      if (this.shown() !== x.id) setTimeout(() => void this.read(), 500);
    } catch (e) {
      this.failed(e);
      await this.read();
    }
  }

  private drop(): void {
    const socket = this.socket;
    this.socket = undefined;
    this.live = false;
    this.pasting = new PasteMode();
    socket?.close();
  }

  private async connect(id: string, screen: BxTerminal): Promise<void> {
    let ticket: string;
    try {
      ({ ticket } = (await this.session.request(`terminals/${id}/ticket`, { method: 'POST' })) as { ticket: string });
    } catch (e) {
      this.failed(e);
      this.shown.set('');
      await this.read();
      return;
    }
    if (this.shown() !== id) return;
    const socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/terminal?ticket=${ticket}`);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    let ended = false;
    // Output waits for what came before it: written in one go with it, the emulator would answer before `live`.
    let turn = Promise.resolve();
    socket.onopen = () => {
      if (this.size) this.fit(this.size);
    };
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') {
        const output = new Uint8Array(data as ArrayBuffer);
        if (this.socket === socket) this.pasting.see(output);
        turn = turn.then(() => void screen.write(output));
        return;
      }
      const said = JSON.parse(data) as { live: true } | { exit: number | null };
      if ('live' in said) {
        // The emulator loads on its own: focus works once it is there.
        turn = turn
          .then(() => screen.write(''))
          .then(() => {
            if (this.socket !== socket) return;
            this.live = true;
            screen.focus();
          });
        return;
      }
      ended = true;
      const { exit } = said;
      this.note.set(exit === null ? this.t().tmEnded : `${this.t().tmExit} ${exit}`);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.shown.set('');
      if (!ended) {
        this.note.set(this.t().tmLost);
        this.lost.set(id);
      }
      void this.read();
    };
  }

  protected paste(text: string): void {
    this.type(this.pasting.text(text));
  }
  protected type(text: string): void {
    if (!this.live) return;
    const bytes = new TextEncoder().encode(text);
    // A frame over the service's limit ends the connection, so a long paste goes in parts.
    for (let i = 0; i < bytes.length; i += FRAME)
      if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(bytes.subarray(i, i + FRAME));
  }
  protected fit(size: TerminalSize): void {
    this.size = size;
    if (this.socket?.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify({ cols: size.cols, rows: size.rows }));
  }
}
