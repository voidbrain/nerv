import { Component, DestroyRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import {
  BxBadge,
  BxButton,
  BxIconButton,
  BxMeter,
  BxSelect,
  BxWindow,
  BxWindowLayout,
  WINDOW_PRESETS,
  presetLayout,
  type WindowPreset,
  type WindowRect,
} from '@voidbrain/bricks/components';
import type { TerminalSize } from '@voidbrain/bricks/terminal';
import { formatDate } from '../../src/dates.ts';
import type { AgentSays, SavedWindow, TerminalList } from '../../src/terminal-view.ts';
import type { UsageTone, UsageView } from '../../src/usage-allowance.ts';
import { freeCell, placed } from '../../src/terminal-windows.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';
import { TerminalWindow } from './terminal-window.ts';

/** What the base keeps for one device (src/terminal-layout.ts). */
const MAX_WINDOWS = 16;
const SAVE_AFTER_MS = 1000;
/** As the header's rings. */
const USAGE_EVERY_MS = 60_000;
/** An agent whose allowance has another name (src/usage-allowance.ts). */
const PROVIDER: Record<string, string> = { agy: 'antigravity' };

/**
 * F-174-T02/T03: the terminals of this base (`/api/terminals`), each in a window of Bricks' `bx-window-layout`. Where
 * the windows stand is kept on the base for each device. A terminal goes on when the page closes; one that ended while
 * nobody looked keeps its window, closed, until the owner opens it again or closes it.
 */
@Component({
  selector: 'nerv-terminals-panel',
  imports: [BxBadge, BxButton, BxIconButton, BxMeter, BxSelect, BxWindow, BxWindowLayout, TerminalWindow],
  host: { '[attr.data-on]': 'on()' },
  template: `
    @if (list() || note()) {
      <section aria-labelledby="coding-terminals">
        <h2 id="coding-terminals" class="sr-only">{{ t().tmTitle }}</h2>
        @if (list()?.off; as off) {
          <p class="meta" data-testid="tm-off">{{ off === 'no-guard' ? t().tmNoGuard : t().tmNoPackage }}</p>
        } @else if (list()) {
          <div class="row">
            <bx-select
              data-testid="tm-folder"
              [ariaLabel]="t().tmFolder"
              [options]="folders()"
              [value]="folder()"
              (valueChange)="picked.set($event)"
            />
            <bx-button
              class="plus"
              size="sm"
              data-testid="tm-plus"
              controls="tm-launch"
              [ariaLabel]="t().tmOpen"
              [expanded]="plus()"
              (click)="plus.set(!plus())"
              >+</bx-button
            >
            <div class="row launch" id="tm-launch" role="group" [attr.aria-label]="t().tmOpen" [attr.data-open]="plus() ? '' : null">
              @for (a of list()?.agents; track a.id) {
                <bx-button
                  size="sm"
                  [attr.data-agent]="a.id"
                  [disabled]="busy() || full() || !folder() || !!whyOff(a)"
                  (click)="launch(a.id)"
                  >{{ a.name }}</bx-button
                >
                @if (whyOff(a); as why) {
                  <span class="meta" [attr.data-why]="a.id">{{ why }}</span>
                }
              }
              <bx-button size="sm" data-testid="tm-open" [disabled]="busy() || full() || !folder()" (click)="launch()">{{
                t().tmOne
              }}</bx-button>
            </div>
          </div>
          <div class="row">
            <span class="meta count" data-testid="tm-count">{{ count() }}</span>
            @if (windows().length) {
              <div class="row presets" role="group" [attr.aria-label]="t().tmPresets">
                @for (p of presets; track p) {
                  <bx-button size="sm" [attr.data-preset]="p" (click)="arrange(p)">{{ presetWord()[p] }}</bx-button>
                }
              </div>
            }
          </div>
          <div class="row">
            <p class="meta" data-testid="tm-guard">{{ t().tmGuard }}</p>
            <bx-button
              size="sm"
              variant="ghost"
              data-testid="tm-more"
              controls="tm-guard-more"
              [expanded]="more()"
              (click)="more.set(!more())"
              >{{ t().tmMore }}</bx-button
            >
          </div>
          <p class="meta" id="tm-guard-more" [hidden]="!more()">{{ t().tmGuardMore }}</p>
          @if (list()?.mainMoved?.length) {
            <p class="meta moved" data-testid="tm-moved">{{ t().tmMoved }} {{ list()?.mainMoved?.join(', ') }}</p>
          }
        }
        <p class="meta" role="status" data-testid="tm-note">{{ note() }}</p>
        @if (on() !== null) {
          @if (windows().length) {
            <div class="area" [style.--rows]="rows()">
              <bx-window-layout [label]="t().tmTitle" [layout]="windows()" (layoutChange)="move($event)">
                @for (w of windows(); track w.id) {
                  <ng-template #state>
                    @if (runs(w.id) && says()[w.id]; as s) {
                      <bx-badge [tone]="s.state === 'waiting' ? 'ok' : 'info'" data-testid="tm-badge">{{
                        s.state === 'waiting' ? t().tmStateWaiting : t().tmStateWorking
                      }}</bx-badge>
                    } @else {
                      <bx-badge appearance="outline" tone="neutral" data-testid="tm-badge">{{
                        runs(w.id) ? t().tmStateOpen : t().tmStateClosed
                      }}</bx-badge>
                    }
                    @if (readOnly(w.folder)) {
                      <bx-badge appearance="outline" tone="warn">{{ t().tmReadOnly }}</bx-badge>
                    }
                  </ng-template>
                  <ng-template #actions>
                    <bx-icon-button
                      icon="close"
                      size="sm"
                      data-testid="tm-close"
                      [label]="t().tmClose + ' · ' + title(w)"
                      (pressed)="close(w.id)"
                    />
                  </ng-template>
                  <ng-template
                    [bxWindow]="w.id"
                    [bxWindowTitle]="title(w)"
                    [bxWindowState]="state"
                    [bxWindowActions]="actions"
                  >
                    <nerv-terminal-window
                      [terminal]="w.id"
                      [label]="title(w)"
                      [running]="runs(w.id)"
                      [fresh]="fresh() === w.id"
                      [busy]="busy() || full()"
                      (size)="size = $event"
                      (dropped)="refresh()"
                      (notTyped)="note.set($event ? t().tmNoPrompt + ' ' + $event : t().tmNotTyped)"
                      (reopen)="open(w.folder, w.agent, w)"
                      (says)="hear(w.id, $event)"
                    >
                      @if (runs(w.id) && says()[w.id]; as s) {
                        @let u = usage(w.agent);
                        @if (s.line || u) {
                          <div class="says">
                            <span class="last" data-testid="tm-line" [title]="s.line ?? ''">{{ s.line }}</span>
                            @if (u) {
                              <bx-meter
                                data-testid="tm-usage"
                                [title]="u.title"
                                [label]="u.label"
                                [value]="u.used"
                                [valueText]="u.used + '%'"
                                [tone]="u.tone"
                              />
                              <!-- The meter says it to a screen reader. -->
                              <span class="use" aria-hidden="true">{{ u.label }}: {{ u.used }}%</span>
                            }
                          </div>
                        }
                      }
                    </nerv-terminal-window>
                  </ng-template>
                }
              </bx-window-layout>
            </div>
          } @else {
            <p class="meta" data-testid="tm-none">{{ t().tmNone }}</p>
          }
        }
      </section>
    }
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
      container: terminals / inline-size;
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-surface-sunken: var(--panel);
      --bx-control-bg: var(--panel2);
      --bx-control-fg: var(--text);
      --bx-control-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-focus: var(--accent);
      --bx-warn: var(--warn);
      --bx-terminal-bg: var(--bg);
      --bx-terminal-fg: var(--text);
      --bx-terminal-cursor: var(--accent);
      --bx-terminal-blue: var(--accent);
      --bx-terminal-cyan: var(--muted);
      --bx-terminal-red: var(--danger);
      --bx-terminal-green: var(--ok);
      --bx-terminal-yellow: var(--warn);
    }
    section {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .plus {
      display: none;
    }
    .count {
      flex: 1;
    }
    .meta {
      margin: 0;
      font-size: 12px;
      color: var(--muted);
    }
    .says {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 4px 8px;
      font-size: 12px;
      color: var(--muted);
      border-bottom: 1px solid var(--border);
    }
    .last {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .use {
      white-space: nowrap;
    }
    .says bx-meter {
      flex: 0 1 180px;
    }
    .moved {
      color: var(--warn);
    }
    /* Its end stays clear of the chat button in the page's corner, where a terminal prints: above it where the page fits
       the screen, and with that room below where it scrolls. */
    .area {
      height: max(calc(100dvh - 332px), var(--rows) * 240px);
      margin-bottom: 72px;
    }
    /* Bricks' narrowWidth: one window at a time under tabs, so there is nothing to arrange. */
    @container terminals (max-width: 719.98px) {
      .presets,
      .launch:not([data-open]) {
        display: none;
      }
      .plus {
        display: block;
      }
      .area {
        height: auto;
      }
    }
  `,
})
export class TerminalsPanel {
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly lang = this.language.lang;
  private readonly session = inject(Session);
  protected readonly presets = WINDOW_PRESETS;
  protected readonly presetWord = computed<Record<WindowPreset, string>>(() => ({
    one: this.t().tmPresetOne,
    side: this.t().tmPresetSide,
    grid: this.t().tmPresetGrid,
  }));
  protected readonly list = signal<TerminalList | null>(null);
  /** Set while terminals can be opened here: the page then gives them the wide column. */
  protected readonly on = computed(() => (this.list()?.off === null ? '' : null));
  protected readonly windows = signal<SavedWindow[]>([]);
  /** F-174-T05: what each agent's terminal says, and the providers' use, read only while an agent's window is here. */
  protected readonly says = signal<Record<string, AgentSays>>({});
  private readonly allowances = signal<UsageView | null>(null);
  protected readonly picked = signal('');
  /** The terminal opened just now, whose window takes the typing. */
  protected readonly fresh = signal('');
  protected readonly more = signal(false);
  /** On a phone the launch buttons stand behind a "+". */
  protected readonly plus = signal(false);
  protected readonly busy = signal(false);
  protected readonly note = signal('');
  protected readonly folders = computed(() =>
    (this.list()?.folders ?? []).map((f) => ({
      value: f.id,
      label: this.name(f.id) + (f.readOnly ? ` · ${this.t().tmReadOnly}` : ''),
    })),
  );
  protected readonly folder = computed(
    () => this.picked() || (this.list()?.folders.find((f) => !f.readOnly)?.id ?? ''),
  );
  protected readonly full = computed(() => (this.list()?.terminals.length ?? 0) >= (this.list()?.max ?? 0));
  protected readonly count = computed(() =>
    this.t()
      .tmCount.replace('{n}', String(this.list()?.terminals.length ?? 0))
      .replace('{max}', String(this.list()?.max ?? 0)),
  );
  /** How many windows stand above each other at most, so each keeps a usable height. */
  protected readonly rows = computed(() =>
    Math.max(1, ...this.windows().map((w) => Math.round(1 / Math.max(w.height, 0.1)))),
  );
  protected size: TerminalSize | undefined;
  private readonly layout = viewChild(BxWindowLayout);
  /** Closed by the owner and still ending on the base: no window comes back for them. */
  private readonly closing = new Set<string>();
  /** Whether the kept layout arrived: before, saving would replace it with less. */
  private known = false;
  private saving: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    const opener = inject(TerminalOpener);
    effect(() => {
      opener.jobs();
      if (this.session.token()) untracked(() => void this.load());
    });
    effect(() => {
      const off = this.on() === null || this.busy() || this.full();
      opener.folders.set(new Set(off ? [] : this.list()?.folders.map((f) => f.id)));
    });
    effect(() => {
      const folder = opener.asked();
      if (!folder) return;
      opener.asked.set('');
      untracked(() => void this.open(folder));
    });
    const agents = computed(() => this.windows().some((w) => w.agent && this.runs(w.id)));
    effect((clean) => {
      if (!agents()) return;
      const read = () =>
        void this.session.request('usage').then(
          (v) => this.allowances.set(v as UsageView),
          () => this.allowances.set(null),
        );
      read();
      const timer = setInterval(read, USAGE_EVERY_MS);
      clean(() => clearInterval(timer));
    });
    inject(DestroyRef).onDestroy(() => {
      opener.folders.set(new Set());
      if (this.saving) void this.save();
    });
  }

  protected name(folder: string): string {
    return folder === 'home' ? this.t().tmHome : (this.list()?.folders.find((f) => f.id === folder)?.label ?? folder);
  }
  /** The window's name; a second one of its kind in the same folder is "Terminal 2" or "Codex 2". */
  protected title(w: SavedWindow): string {
    const agent = this.list()?.agents.find((a) => a.id === w.agent)?.name;
    const same = this.windows().filter((x) => x.folder === w.folder && x.agent === w.agent);
    const n = same.findIndex((x) => x.id === w.id) + 1;
    return `${agent ?? this.t().tmOne}${n > 1 ? ` ${n}` : ''} · ${this.name(w.folder)}`;
  }
  /** Why an agent does not open in the folder picked: missing, or Codex outside a worktree. */
  protected whyOff(agent: TerminalList['agents'][number]): string {
    if (agent.install) return this.t().tmMissing.replace('{command}', agent.install);
    const inWorktree = this.list()?.folders.find((f) => f.id === this.folder())?.worktree;
    return agent.worktreeOnly && !inWorktree ? this.t().tmWorktreeOnly : '';
  }
  protected readOnly(folder: string): boolean {
    return this.list()?.folders.find((f) => f.id === folder)?.readOnly === true;
  }
  protected runs(id: string): boolean {
    return this.list()?.terminals.some((x) => x.id === id) === true;
  }

  protected hear(id: string, says: AgentSays): void {
    this.says.update((all) => ({ ...all, [id]: says }));
  }
  /** The shortest window of the agent's provider that still holds, as in the header; none when nobody reports it. */
  protected usage(agent?: string): { label: string; used: number; tone: UsageTone; title: string } | undefined {
    const view = this.allowances();
    if (!agent || view?.state !== 'ready') return undefined;
    const [w] = (view.providers.find((p) => p.provider === (PROVIDER[agent] ?? agent))?.windows ?? [])
      .filter((x) => !x.stale)
      .sort((a, b) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity));
    if (!w) return undefined;
    const t = this.t();
    const label =
      w.windowMinutes !== null && w.windowMinutes < 1440
        ? `${Math.round(w.windowMinutes / 60)} h`
        : w.letter === 'W'
          ? t.usWeek
          : w.letter === 'M'
            ? t.usMonth
            : w.bucket;
    const title = w.resetsAt ? t.usResets.replace('{d}', formatDate(w.resetsAt, this.lang()).full) : '';
    return { label, used: Math.round(w.usedPercent), tone: w.tone, title };
  }

  private async load(): Promise<void> {
    if (!this.known) {
      try {
        const { windows } = (await this.session.request('terminals/layout')) as { windows: SavedWindow[] };
        if (!this.known) this.windows.set(windows);
        this.known = true;
      } catch (e) {
        // A base without terminals knows no such route: no panel.
        if (!(e instanceof RequestError && e.status === 404)) this.failed(e);
        return;
      }
    }
    await this.refresh();
  }

  /**
   * Reads what is open; a terminal without a window here, opened on another device say, gets one. `swap` puts a new
   * terminal in the window of one that ended.
   */
  protected async refresh(swap?: { from: string; to: string }): Promise<void> {
    try {
      const list = (await this.session.request('terminals')) as TerminalList;
      const open = new Set(list.terminals.map((x) => x.id));
      for (const id of this.closing) if (!open.has(id)) this.closing.delete(id);
      const terminals = list.terminals.filter((x) => !this.closing.has(x.id));
      this.list.set({ ...list, terminals });
      this.says.set(Object.fromEntries(terminals.flatMap((x) => (x.says ? [[x.id, x.says]] : []))));
      if (swap) this.change(this.windows().map((w) => (w.id === swap.from ? { ...w, id: swap.to } : w)));
      for (const x of terminals) if (!this.windows().some((w) => w.id === x.id)) this.add(x);
    } catch (e) {
      this.failed(e);
    }
  }
  private failed(e: unknown): void {
    const status = e instanceof RequestError ? e.status : 0;
    // Only the admin token gets a 403 here; the refusal of an action carries the server's own words.
    this.note.set(status === 0 ? this.t().tmOffline : status === 403 ? this.t().tmSignIn : (e as Error).message);
  }

  protected launch(agent?: string): Promise<void> {
    this.plus.set(false);
    return this.open(this.folder(), agent);
  }
  /** Opens a terminal, for an agent if one is named; `instead` is the window of an ended one that it takes over. */
  protected async open(folder: string, agent?: string, instead?: SavedWindow): Promise<void> {
    this.busy.set(true);
    this.note.set(this.t().tmOpening);
    try {
      const { id, waits } = (await this.session.request('terminals', {
        method: 'POST',
        body: JSON.stringify({ folder, ...(agent && { agent }), ...this.size }),
      })) as { id: string; waits: boolean };
      this.note.set(waits ? this.t().tmPressEnter : '');
      this.fresh.set(id);
      await this.refresh(instead && { from: instead.id, to: id });
      this.layout()?.show(id);
    } catch (e) {
      this.failed(e);
    } finally {
      this.busy.set(false);
    }
  }

  protected async close(id: string): Promise<void> {
    if (this.runs(id)) {
      this.closing.add(id);
      try {
        await this.session.request(`terminals/${id}`, { method: 'DELETE' });
      } catch (e) {
        // Gone already is what was asked; anything else leaves the window as it is.
        if (!(e instanceof RequestError && e.status === 404)) {
          this.closing.delete(id);
          this.failed(e);
          return;
        }
      }
    }
    this.note.set('');
    this.change(this.windows().filter((w) => w.id !== id));
    await this.refresh();
    // What a terminal moved is known once it has ended.
    if (this.closing.size) setTimeout(() => void this.refresh(), 500);
  }

  private add({ id, folder, agent }: TerminalList['terminals'][number]): void {
    let windows = this.windows();
    if (windows.length >= MAX_WINDOWS) {
      const closed = windows.find((w) => !this.runs(w.id));
      windows = windows.filter((w) => w !== closed);
    }
    const cell = freeCell(windows);
    const next = [
      ...windows,
      { id, folder, ...(agent && { agent }), ...(cell ?? { x: 0, y: 0, width: 1, height: 1 }) },
    ];
    this.change(cell ? next : tiled(next, 'grid'));
  }
  protected arrange(preset: WindowPreset): void {
    this.change(tiled(this.windows(), preset));
  }
  protected move(places: readonly WindowRect[]): void {
    this.change(placed(this.windows(), places));
  }

  private change(windows: SavedWindow[]): void {
    this.windows.set(windows);
    clearTimeout(this.saving);
    this.saving = setTimeout(() => void this.save(), SAVE_AFTER_MS);
  }
  private async save(): Promise<void> {
    clearTimeout(this.saving);
    this.saving = undefined;
    try {
      await this.session.request('terminals/layout', {
        method: 'PUT',
        // Each at its own place, trimmed: a layout kept from before F-174-T65 may end a hair outside the area.
        body: JSON.stringify({ windows: placed(this.windows(), this.windows()) }),
      });
    } catch (e) {
      this.failed(e);
    }
  }
}

const tiled = (windows: SavedWindow[], preset: WindowPreset): SavedWindow[] =>
  placed(
    windows,
    presetLayout(
      preset,
      windows.map((w) => w.id),
    ),
  );
