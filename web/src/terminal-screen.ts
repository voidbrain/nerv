import {
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { BxIconButton, BxToolbar, BxToolbarGroup } from '@voidbrain/bricks/components';
import { BxTerminal, type TerminalSize } from '@voidbrain/bricks/terminal';
import { QuestionPlace } from '../../src/terminal-question.ts';
import { Language } from './language.ts';
import { TerminalLinks } from './terminal-links.ts';

/**
 * B-647-T05: the emulator of one connection, with the arrows that go from one line the owner sent to the next. The marks
 * are in the emulator only and hold no words, so a page has those from when it joined. The emulator's scroll bar is the
 * only one: a size of another view that has no room here is drawn smaller, since a box that scrolls around it would
 * move the box and not the conversation. B-647-T06: a path or a web address in it opens (terminal-links.ts).
 */
@Component({
  selector: 'nerv-terminal-screen',
  imports: [BxIconButton, BxTerminal, BxToolbar, BxToolbarGroup, TerminalLinks],
  template: `
    <!-- A press with the mouse leaves the typing where it is. -->
    <div class="asked" (mousedown)="$event.preventDefault()">
      <nerv-terminal-links #opens [remote]="remote()" [shown]="linksShown" />
      <span role="status" data-testid="tm-asked">{{ nowhere() }}</span>
      <bx-toolbar [label]="t().tmAsked">
        <bx-toolbar-group>
          <bx-icon-button
            icon="chevron-up"
            size="sm"
            data-testid="tm-previous"
            [disabled]="whole()"
            [label]="whole() ? t().tmAskedOff : t().tmAskedPrevious"
            (pressed)="go(-1)"
          />
          <bx-icon-button
            icon="chevron-down"
            size="sm"
            data-testid="tm-next"
            [disabled]="whole()"
            [label]="whole() ? t().tmAskedOff : t().tmAskedNext"
            (pressed)="go(1)"
          />
        </bx-toolbar-group>
      </bx-toolbar>
    </div>
    <div class="room" #room>
      <bx-terminal
        data-testid="tm-screen"
        [style.inline-size.px]="smaller()?.width"
        [style.block-size.px]="smaller()?.height"
        [style.scale]="smaller()?.scale"
        [label]="label() + '. ' + t().tmLeave"
        links
        [linkHint]="hint()"
        (linkOpened)="opens.follow($event)"
        (key)="key.emit($event)"
        (pasted)="pasted.emit($event)"
        (resized)="fits($event)"
      />
    </div>
  `,
  styles: `
    :host {
      display: grid;
      flex: 1;
      grid-template-rows: auto minmax(0, 1fr);
      grid-template-columns: minmax(0, 1fr);
      min-height: 0;
    }
    .asked {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      padding: 2px 8px;
      font-size: 12px;
      color: var(--muted);
    }
    .asked span {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .room {
      overflow: hidden;
    }
    bx-terminal {
      display: block;
      height: 100%;
      transform-origin: 0 0;
    }
  `,
})
export class TerminalScreen {
  readonly label = input.required<string>();
  /** Another view types: the emulator has that view's size. */
  readonly watching = input(false);
  /** The program draws the whole screen and keeps its history itself: nothing here can be gone to. */
  readonly whole = input(false);
  /** The terminal is on another computer. */
  readonly remote = input(false);
  readonly key = output<string>();
  readonly pasted = output<string>();
  /** The size in cells this place has room for, or that was set. */
  readonly resized = output<TerminalSize>();

  protected readonly t = inject(Language).t;
  private readonly terminal = viewChild.required(BxTerminal);
  private readonly room = viewChild.required<ElementRef<HTMLElement>>('room');
  protected readonly linksShown = () => this.terminal().linksShown();
  protected readonly hint = computed(() =>
    this.t().tmLinkHint.replace('{key}', /^(?:Mac|iP)/.test(navigator.platform) ? 'Cmd' : 'Ctrl'),
  );
  private readonly question = new QuestionPlace();
  private marked = false;
  /** Why the last press on an arrow went nowhere. */
  protected readonly nowhere = signal('');
  private set: TerminalSize | undefined;
  private readonly full = signal<{ width: number; height: number; scale: number } | undefined>(undefined);
  /** The emulator in its full size and how much smaller it is drawn, when it has no room here. */
  protected readonly smaller = computed(() => (this.watching() ? this.full() : undefined));

  constructor() {
    effect((ended) => {
      if (!this.watching()) return;
      const sized = new ResizeObserver(() => this.measure());
      sized.observe(this.room().nativeElement);
      ended(() => sized.disconnect());
    });
    // Before the emulator, which would send it to the program.
    const host: HTMLElement = inject(ElementRef).nativeElement;
    host.addEventListener('keydown', (e) => this.arrow(e), { capture: true });
  }

  /** What the owner typed or pasted and the program gets. */
  sent(text: string, pasted: boolean): void {
    this.question.typed(text, pasted);
  }

  /** Writes output; the line the owner sent is marked where it stands. */
  async write(output: string | Uint8Array): Promise<void> {
    const at = typeof output === 'string' ? undefined : this.question.see(output);
    if (at === undefined) return this.terminal().write(output);
    await this.terminal().write(output.slice(0, at));
    if (this.terminal().mark()) this.marked = true;
    return this.terminal().write(output.slice(at));
  }

  async resize(cols: number, rows: number): Promise<void> {
    this.set = { cols, rows };
    await this.terminal().resize(cols, rows);
    if (this.watching()) this.measure();
  }

  focus(): void {
    this.terminal().focus();
  }

  protected fits(size: TerminalSize): void {
    if (!this.smaller()) return this.resized.emit(size);
    // Drawn smaller, it measures its own full size, which says nothing about the room here.
    const { set } = this;
    if (set && (set.cols !== size.cols || set.rows !== size.rows)) void this.terminal().resize(set.cols, set.rows);
  }

  private measure(): void {
    const room = this.room().nativeElement;
    const part = (selector: string) => room.querySelector<HTMLElement>(selector);
    const [box, inner, rows, bar] = ['bx-terminal', '.bx-terminal-screen', '.xterm-screen', '.scrollbar.vertical'].map(
      part,
    );
    if (!box || !inner || !rows || !bar) return;
    // One pixel more, so that a rounded cell never costs the emulator a column or a row.
    const width = rows.offsetWidth + bar.offsetWidth + box.offsetWidth - inner.offsetWidth + 1;
    const height = rows.offsetHeight + box.offsetHeight - inner.offsetHeight + 1;
    const scale = Math.min(room.clientWidth / width, room.clientHeight / height);
    untracked(() => this.full.set(scale > 0 && scale < 1 ? { width, height, scale } : undefined));
  }

  protected go(way: 1 | -1): void {
    const t = this.t();
    const there = way < 0 ? this.terminal().previousMark() : this.terminal().nextMark();
    this.nowhere.set(there ? '' : !this.marked ? t.tmAskedNone : way < 0 ? t.tmAskedFirst : t.tmAskedLast);
  }

  /** Alt+Shift with an arrow: neither Claude Code nor the browser has it. */
  private arrow(event: KeyboardEvent): void {
    const way = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    if (!way || !event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || this.whole()) return;
    event.preventDefault();
    event.stopPropagation();
    this.go(way);
  }
}
