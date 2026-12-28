import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import {
  SELECTION_KB,
  SELECTION_LINES,
  type AgentSays,
  type SavedWindow,
  type SelectedCode,
  type TerminalList,
} from '../../src/terminal-view.ts';
import { AgentState } from './agent-says.ts';
import { Language } from './language.ts';
import { readLayout } from './own-window-layout.ts';
import { SELECTION_WORDS } from './selection-words.ts';
import { RequestError, Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';
import { windowTitle } from './window-title.ts';

/** Agents that only work with their maker's cloud; the others use the model the owner set in them. */
const CLOUD = new Set(['claude', 'codex', 'agy']);

interface Target {
  id: string;
  name: string;
  agent: string;
  says?: AgentSays;
  shut?: 'starting' | 'asks';
}

/**
 * F-174-T39 (pictures: coding-selection-1440.png, coding-selection-compare-1440.png): beside selected code, "Send to…"
 * with the open agent windows. Only the press on one sends, and it pastes there without Enter.
 */
@Component({
  selector: 'nerv-selection-send',
  imports: [AgentState, BxButton],
  host: { '(keydown.escape)': 'closes($event)' },
  template: `
    <bx-button
      size="sm"
      variant="primary"
      data-testid="se-open"
      controls="se-windows"
      [expanded]="open()"
      (pressed)="toggle()"
      >{{ w().send }}</bx-button
    >
    <div id="se-windows" [hidden]="!open()">
      @if (open()) {
        @if (targets().length) {
          <ul [attr.aria-label]="w().windows">
            @for (x of targets(); track x.id) {
              <li>
                <bx-button
                  size="sm"
                  variant="ghost"
                  data-testid="se-window"
                  [disabled]="!!x.shut"
                  (pressed)="send(x)"
                  >{{ x.name }}</bx-button
                >
                @if (x.shut; as why) {
                  <span class="meta" data-testid="se-shut">{{ w()[why] }}</span>
                } @else if (x.says) {
                  <nerv-agent-state [says]="x.says" [now]="now" />
                }
              </li>
            }
          </ul>
          <p class="meta" data-testid="se-where">{{ where() }}</p>
        } @else {
          <p class="meta" data-testid="se-none">{{ w().none }}</p>
        }
      }
    </div>
    <p role="status" data-testid="se-note">{{ note() }}</p>
  `,
  styles: `
    :host {
      display: block;
      max-inline-size: 360px;
      font-size: 12px;
      color: var(--text);
    }
    ul {
      list-style: none;
      margin: 8px 0 0;
      padding: 0;
    }
    li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 4px 12px;
      min-block-size: 32px;
    }
    bx-button {
      max-inline-size: 100%;
    }
    p {
      margin: 8px 0 0;
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    p:empty {
      display: none;
    }
    .meta {
      color: var(--muted);
    }
  `,
})
export class SelectionSend {
  private readonly language = inject(Language);
  private readonly session = inject(Session);
  private readonly opener = inject(TerminalOpener);
  private readonly host: HTMLElement = inject(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  readonly code = input.required<SelectedCode>();

  protected readonly w = computed(() => SELECTION_WORDS[this.language.lang()]);
  protected readonly open = signal(false);
  /** One call at a time; its button keeps the keyboard. */
  private busy = false;
  protected readonly targets = signal<readonly Target[]>([]);
  protected readonly note = signal('');
  protected now = Date.now();

  protected readonly where = computed(() => {
    const [w, { firstLine, lastLine, text }] = [this.w(), this.code()];
    const n = lastLine - firstLine + 1;
    const names = (cloud: boolean) => {
      const all = this.targets().filter((x) => CLOUD.has(x.agent) === cloud);
      return [...new Set(all.map((x) => x.name.split(' · ')[0]!.replace(/ \d+$/, '')))];
    };
    const say = (words: string, all: string[]) =>
      all.length && words.replace('{names}', () => new Intl.ListFormat(this.language.lang()).format(all));
    const cloud = names(true);
    return [
      n === 1 ? w.one : w.lines.replace('{n}', String(n)),
      text === undefined && w.long.replace('{lines}', String(SELECTION_LINES)).replace('{kb}', String(SELECTION_KB)),
      say(cloud.length === 1 ? w.cloudOne : w.cloud, cloud),
      say(w.own, names(false)),
      w.hides,
    ]
      .filter(Boolean)
      .join(' ');
  });

  protected closes(event: Event): void {
    if (!this.open()) return;
    // The next Escape goes back to the code.
    event.preventDefault();
    this.open.set(false);
    this.host.querySelector<HTMLElement>('[data-testid="se-open"] button')?.focus();
  }

  protected async toggle(): Promise<void> {
    this.note.set('');
    if (this.open()) return this.open.set(false);
    const read = await this.asks(async () => {
      const [list, windows] = await Promise.all([
        this.session.request('terminals') as Promise<TerminalList>,
        readLayout(this.session),
      ]);
      this.now = Date.now();
      this.targets.set(this.named(list, windows));
    });
    this.open.set(read);
    // In a small window it can open below the edge.
    afterNextRender(() => this.host.scrollIntoView({ block: 'nearest' }), { injector: this.injector });
  }

  /** The agents that run, each by the name its window has on the page. */
  private named(list: TerminalList, windows: readonly SavedWindow[]): Target[] {
    const shown = new Set(windows.map((w) => w.id));
    const all = [
      ...windows,
      ...list.terminals.filter((x) => !shown.has(x.id)).map((x) => ({ ...x, x: 0, y: 0, width: 1, height: 1 })),
    ];
    return list.terminals
      .filter((x) => x.agent && x.says && x.says.state !== 'ended' && !x.elsewhere && !x.otherProtocol)
      .map((x) => ({
        id: x.id,
        name: windowTitle(
          all.find((w) => w.id === x.id)!,
          all,
          list,
          this.language.t(),
        ),
        agent: x.agent!,
        ...(x.says && { says: x.says }),
        ...(x.shut && { shut: x.shut }),
      }));
  }

  protected async send(to: Target): Promise<void> {
    await this.asks(async () => {
      await this.session.request(`terminals/${to.id}/selection`, {
        method: 'POST',
        body: JSON.stringify(this.code()),
      });
      this.open.set(false);
      this.note.set(this.w().done.replace('{name}', () => to.name));
      this.opener.show.set(to.id);
    });
  }

  /** Whether NERV did it. */
  private async asks(work: () => Promise<void>): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    this.note.set('');
    try {
      await work();
      return true;
    } catch (e) {
      this.note.set(e instanceof RequestError && e.status ? e.message : this.w().offline);
      return false;
    } finally {
      this.busy = false;
    }
  }
}

/** F-174-T39: in an agent's window, until the owner presses Enter or deletes what was pasted. */
@Component({
  selector: 'nerv-selection-pasted',
  template: `<p role="status" data-testid="tm-pasted">{{ says()?.pasted ? w().pasted : '' }}</p>`,
  styles: `
    p {
      margin: 0;
      padding: 8px;
      font-size: 12px;
      color: var(--text);
      background: color-mix(in srgb, var(--accent) 12%, var(--panel));
      border-block: 1px solid var(--accent);
    }
    p:empty {
      display: none;
    }
  `,
})
export class SelectionPasted {
  private readonly language = inject(Language);
  readonly says = input<AgentSays>();
  protected readonly w = computed(() => SELECTION_WORDS[this.language.lang()]);
}

/** On the page with the windows: brings the one that was pasted into to the front, with the keyboard at its prompt. */
export function showPasted(page: HTMLElement, fresh: WritableSignal<string>, bring: (id: string) => void): void {
  const { show } = inject(TerminalOpener);
  const injector = inject(Injector);
  const focus = (id: string) => {
    const field = page.querySelector<HTMLElement>(`[data-terminal="${id}"] textarea`);
    if (field) field.focus();
    // It is drawn only now, and takes the keyboard once it is there.
    else fresh.set(id);
  };
  effect(() => {
    const id = show();
    if (!id) return;
    show.set('');
    untracked(() => bring(id));
    afterNextRender(() => focus(id), { injector });
  });
}
