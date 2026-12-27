import {
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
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
import type { AgentSays, HostKeyTrouble, SavedWindow, TerminalList } from '../../src/terminal-view.ts';
import { TREE_PLACE, besideTree, placeBesideTree, placed } from '../../src/terminal-windows.ts';
import { CompareButton } from './compare-button.ts';
import { CompareOpener } from './compare-opener.ts';
import { FileWindow } from './file-window.ts';
import { FilesWindow, type FileAt } from './files-window.ts';
import { HeldTerminals, held } from './held-terminals.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';
import { agentUse, spanText, type AgentUse } from './terminal-use.ts';
import { TerminalWindow } from './terminal-window.ts';
import { UsageReading } from './usage-reading.ts';
import {
  HIDE_WINDOWS_KEY,
  NARROW_WINDOWS_PX,
  hideWindowsLabel,
  isHideWindowsKey,
  isTypingTarget,
  readWindowsHidden,
  saveWindowsHidden,
} from './windows-hidden.ts';
import {
  FULL_BAND,
  freeCellInBand,
  inBand,
  placementBand,
  presetRows,
  type PlacementBand,
} from './windows-placement.ts';

/** What the base keeps for one device (src/terminal-layout.ts). */
const MAX_WINDOWS = 48;
const SAVE_AFTER_MS = 1000;
/** The two windows that are no terminals have fixed ids: there is one of each (more is F-174-T31). */
const FILES_ID = '00000000-0000-4000-8000-000000000001';
const FILE_ID = '00000000-0000-4000-8000-000000000002';
/** The places of the Files window that are folders of the home folder; their names are the Mac's own. */
const HOME_PLACES: Record<string, string> = { desktop: 'Desktop', downloads: 'Downloads', documents: 'Documents' };
const CLOCK_EVERY_MS = 10_000;
/** F-174-T72: how often the list is read while nothing opens because of the terminal host. */
const REJOINING_EVERY_MS = 2000;
const OLDER_EVERY_MS = 10_000;

/**
 * F-174-T02/T03: the terminals of this base (`/api/terminals`), each in a window of Bricks' `bx-window-layout`. Where
 * the windows stand is kept on the base for each device. A terminal goes on when the page closes; one that ended while
 * nobody looked keeps its window, closed, until the owner opens it again or closes it. The Compare button (F-174-T33)
 * stands at the end of the first row, also on a base without terminals.
 */
@Component({
  selector: 'nerv-terminals-panel',
  imports: [
    BxBadge,
    BxButton,
    BxIconButton,
    BxMeter,
    BxSelect,
    BxWindow,
    BxWindowLayout,
    CompareButton,
    FileWindow,
    FilesWindow,
    HeldTerminals,
    TerminalWindow,
  ],
  host: { '[attr.data-on]': 'on()', '(document:keydown)': 'onKey($event)' },
  template: `
    <section [attr.aria-labelledby]="list() || note() ? 'coding-terminals' : null">
      <div class="controls" #controls>
        @if (list() || note()) {
          <h2 id="coding-terminals" class="sr-only">{{ t().tmTitle }}</h2>
        }
        <div class="row">
          @if (on() !== null) {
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
                  [disabled]="shut() || !folder() || !!whyOff(a)"
                  (click)="launch(a.id)"
                  >{{ a.name }}</bx-button
                >
                @if (whyOff(a); as why) {
                  <span class="meta" [attr.data-why]="a.id">{{ why }}</span>
                }
              }
              <bx-button size="sm" data-testid="tm-open" [disabled]="shut() || !folder()" (click)="launch()">{{
                t().tmOne
              }}</bx-button>
              @for (h of list()?.hosts; track h) {
                <bx-button size="sm" data-testid="tm-host" [attr.data-host]="h" [disabled]="shut()" (click)="launchOn(h)"
                  >{{ t().tmOn }} {{ h }}</bx-button
                >
              }
              <bx-button size="sm" data-testid="tm-files" (click)="files()">{{ t().fwTitle }}</bx-button>
            </div>
          }
          <nerv-compare-button />
        </div>
        @if (list() || note()) {
          @if (list()?.off; as off) {
            <p class="meta" data-testid="tm-off">{{ off === 'no-guard' ? t().tmNoGuard : t().tmNoPackage }}</p>
          } @else if (list()) {
            <div class="row bar">
              <span class="meta count" data-testid="tm-count">{{ count() }}</span>
              @if (windows().length) {
                <div class="row presets" role="group" [attr.aria-label]="t().tmPresets">
                  @for (p of presets; track p) {
                    <bx-button size="sm" [attr.data-preset]="p" (click)="arrange(p)">{{ presetWord()[p] }}</bx-button>
                  }
                </div>
                <bx-button
                  class="hide-windows"
                  size="sm"
                  [variant]="windowsHidden() && waiting() ? 'primary' : 'secondary'"
                  data-testid="tm-hide"
                  controls="tm-windows"
                  [expanded]="!windowsHidden()"
                  [title]="hideKey"
                  (pointerdown)="rememberPointerFocus()"
                  (pressed)="toggleHidden(true)"
                  >{{ hideLabel() }}</bx-button
                >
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
            @if (waits(); as why) {
              <p class="meta" role="status" data-testid="tm-waits">{{ why }}</p>
            }
            <nerv-held-terminals [list]="list()!" (closed)="close($event)" />
            @if (list()?.mainMoved?.length) {
              <p class="meta moved" data-testid="tm-moved">{{ t().tmMoved }} {{ list()?.mainMoved?.join(', ') }}</p>
            }
          }
          <p class="meta note" role="status" data-testid="tm-note">{{ note() }}</p>
          @if (on() !== null && !windows().length && !list()?.terminals?.length) {
            <p class="meta" data-testid="tm-none">{{ t().tmNone }}</p>
          }
        }
      </div>
      @if ((list() || note()) && on() !== null && windows().length) {
        <div class="area-slot" [class.over]="!narrow()" [class.narrow]="narrow()" [class.hidden]="windowsHidden()">
          <div
            class="area"
            id="tm-windows"
            [style.--area-top.px]="narrow() ? null : areaTop()"
            [style.width.px]="windowsHidden() ? frozenWidth() : null"
            [attr.inert]="windowsHidden() ? '' : null"
          >
            <bx-window-layout
              [label]="t().tmTitle"
              [layout]="windows()"
              [overPage]="!narrow()"
              (layoutChange)="move($event)"
            >
              @for (w of windows(); track w.id) {
                <ng-template #state>
                  @if (told(w.id); as s) {
                    @if (s.state === 'quiet') {
                      <bx-badge appearance="outline" tone="neutral" data-testid="tm-badge">{{
                        quiet(s.since)
                      }}</bx-badge>
                    } @else {
                      <bx-badge [tone]="s.state === 'waiting' ? 'ok' : 'info'" data-testid="tm-badge">{{
                        s.state === 'waiting' ? t().tmStateWaiting : t().tmStateWorking
                      }}</bx-badge>
                    }
                  } @else if (!w.show) {
                    <bx-badge appearance="outline" tone="neutral" data-testid="tm-badge">{{
                      stateWord(w.id)
                    }}</bx-badge>
                  }
                  @if (w.host) {
                    <bx-badge appearance="outline" tone="neutral" data-testid="tm-ssh"
                      ><span aria-hidden="true">🔒 </span>{{ t().tmSsh }}</bx-badge
                    >
                  }
                  @if (!w.host) {
                    <bx-badge appearance="outline" tone="neutral" data-testid="tm-here">{{ t().tmHere }}</bx-badge>
                  }
                  @if (!w.show && readOnly(w.folder)) {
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
                  @if (w.show === 'files') {
                    <nerv-files-window
                      [shown]="shownFile()"
                      [shut]="shut()"
                      (open)="file($event)"
                      (terminal)="openAt($event)"
                    />
                  } @else if (w.show === 'file') {
                    <nerv-file-window [place]="w.folder" [path]="w.path ?? ''" />
                  } @else {
                    <nerv-terminal-window
                      [terminal]="w.id"
                      [label]="title(w)"
                      [running]="runs(w.id)"
                      [fresh]="fresh() === w.id"
                      [busy]="shut()"
                      [hostKey]="hostKey(w.id)"
                      (size)="size = $event"
                      (dropped)="refresh()"
                      (notTyped)="note.set($event ? t().tmNoPrompt + ' ' + $event : t().tmNotTyped)"
                      (reopen)="open(w.folder, w.agent, w, w.host, w.within)"
                      (says)="hear(w.id, $event)"
                    >
                      @if (told(w.id); as s) {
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
                                [valueText]="u.text"
                                [tone]="u.tone"
                              />
                              <!-- The meter says it to a screen reader. -->
                              <span class="use" [class.full]="u.used === 100" aria-hidden="true">{{ u.text }}</span>
                            }
                          </div>
                        }
                      }
                    </nerv-terminal-window>
                  }
                </ng-template>
              }
            </bx-window-layout>
          </div>
        </div>
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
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
      position: relative;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
    }
    .controls {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
      /* Kept off :host so container-type never becomes the containing block for .area's position: fixed. */
      container: terminals / inline-size;
    }
    .bar {
      min-block-size: var(--bx-control-height-sm, 28px);
    }
    .note {
      min-block-size: 1.25em;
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
    /* It opens no terminal, so it stands apart from the buttons that do. */
    .launch + nerv-compare-button {
      margin-inline-start: auto;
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
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      padding: 4px 8px;
      font-size: 12px;
      color: var(--muted);
      border-bottom: 1px solid var(--border);
    }
    .last {
      flex: 1 1 128px;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .use {
      white-space: nowrap;
    }
    .full {
      color: var(--danger);
    }
    .says bx-meter {
      flex: 0 1 96px;
    }
    .moved {
      color: var(--warn);
    }
    /* Above page content, below the header (10) and chat button (20). Empty space passes clicks through. */
    .area-slot.over {
      position: absolute;
      inset-inline: 0;
      top: 0;
      height: 0;
      pointer-events: none;
    }
    .area-slot.over .area {
      position: fixed;
      inset-inline: 0;
      top: var(--area-top, 0px);
      bottom: 0;
      z-index: 5;
      pointer-events: none;
    }
    .area-slot.over.hidden,
    .area-slot.over.hidden .area {
      visibility: hidden;
    }
    /* Below 720 px windows stay in flow under tabs; container lets nerv-terminal-window keep its narrow height. */
    .area-slot.narrow {
      container: terminals / inline-size;
    }
    .area-slot.narrow .area {
      height: auto;
      margin-bottom: 72px;
    }
    /* Bricks' narrowWidth: one window at a time under tabs, so there is nothing to arrange. */
    @container terminals (max-width: 719.98px) {
      .presets,
      .hide-windows,
      .launch:not([data-open]) {
        display: none;
      }
      .plus {
        display: block;
      }
      /* Beside the "+", whose buttons open in a row below both. */
      .launch + nerv-compare-button {
        margin-inline-start: 0;
      }
      .launch {
        order: 1;
      }
    }
  `,
})
export class TerminalsPanel {
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly lang = this.language.lang;
  private readonly session = inject(Session);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly hideKey = HIDE_WINDOWS_KEY;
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
  /** F-174-T05: what each agent's terminal says, and its provider's use as the header read it. */
  protected readonly says = signal<Record<string, AgentSays>>({});
  private readonly reading = inject(UsageReading).view;
  /** For "quiet for 2 min"; moves while an agent's window is here. */
  private readonly now = signal(Date.now());
  protected readonly picked = signal('');
  /** The terminal opened just now, whose window takes the typing. */
  protected readonly fresh = signal('');
  protected readonly more = signal(false);
  /** On a phone the launch buttons stand behind a "+". */
  protected readonly plus = signal(false);
  private readonly hidden = signal(readWindowsHidden());
  /** The compare window is open: it stands in the page, where the windows would cover it. Not kept. */
  private readonly aside = signal(false);
  protected readonly narrow = signal(false);
  protected readonly areaTop = signal(0);
  protected readonly frozenWidth = signal<number | null>(null);
  protected readonly windowsHidden = computed(
    () => (this.hidden() || this.aside()) && !this.narrow() && this.windows().length > 0,
  );
  protected readonly waiting = computed(
    () => this.windows().filter((w) => this.told(w.id)?.state === 'waiting').length,
  );
  protected readonly hideLabel = computed(() =>
    hideWindowsLabel(this.windowsHidden(), this.windows().length, this.waiting(), this.lang()),
  );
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
  /** F-174-T72: why nothing opens for now, where the terminals named below do not say it already. */
  protected readonly waits = computed(() => {
    const list = this.list();
    if (list?.rejoining) return this.t().tmRejoining;
    return list?.protocolMismatch && !list.terminals.some((x) => x.otherProtocol && !x.unknown)
      ? this.t().tmOldHost
      : '';
  });
  protected readonly shut = computed(
    () => this.busy() || this.full() || !!this.list()?.rejoining || !!this.list()?.protocolMismatch,
  );
  protected readonly count = computed(() =>
    this.t()
      .tmCount.replace('{n}', String(this.list()?.terminals.length ?? 0))
      .replace('{max}', String(this.list()?.max ?? 0)),
  );
  protected size: TerminalSize | undefined;
  private readonly layout = viewChild(BxWindowLayout);
  private readonly controls = viewChild<ElementRef<HTMLElement>>('controls');
  /** Closed by the owner and still ending on the base: no window comes back for them. */
  private readonly closing = new Set<string>();
  /** Whether the kept layout arrived: before, saving would replace it with less. */
  private known = false;
  private saving: ReturnType<typeof setTimeout> | undefined;
  /** The window that held focus before hiding, so showing again puts focus back there. */
  private returnFocus: { id: string; el: HTMLElement } | null = null;
  /** Focus inside the windows captured on pointerdown, before a click moves it to the hide button. */
  private pointerFocus: { id: string | null; el: HTMLElement } | null = null;

  constructor() {
    let observedHead: HTMLElement | null = null;
    const updateHeader = () => {
      const head = document.querySelector<HTMLElement>('header.dash-head');
      if (head && head !== observedHead) {
        if (observedHead) sized?.unobserve(observedHead);
        observedHead = head;
        sized?.observe(head);
      }
      this.areaTop.set(head ? Math.max(0, Math.ceil(head.getBoundingClientRect().bottom + window.scrollY)) : 0);
    };
    const updateWidth = () => {
      updateHeader();
      const width = this.host.clientWidth;
      if (width <= 0) return;
      const narrow = width < NARROW_WINDOWS_PX;
      if (narrow) this.frozenWidth.set(null);
      this.narrow.set(narrow);
    };
    afterNextRender(updateWidth);
    const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(updateWidth) : undefined;
    sized?.observe(this.host);
    const compare = inject(CompareOpener);
    effect(() => {
      const open = compare.open();
      untracked(() => {
        if (open && !this.windowsHidden() && !this.narrow()) this.freezeWidth();
        if (!open && !this.hidden()) this.frozenWidth.set(null);
        this.aside.set(open);
      });
    });
    const opener = inject(TerminalOpener);
    effect(() => {
      opener.jobs();
      if (this.session.token()) untracked(() => void this.load());
    });
    effect(() => {
      const off = this.on() === null || this.shut();
      opener.folders.set(new Set(off ? [] : this.list()?.folders.map((f) => f.id)));
    });
    effect(() => {
      const folder = opener.asked();
      if (!folder) return;
      opener.asked.set('');
      untracked(() => void this.open(folder));
    });
    const every = computed(() =>
      this.list()?.rejoining ? REJOINING_EVERY_MS : this.list()?.protocolMismatch ? OLDER_EVERY_MS : 0,
    );
    effect((clean) => {
      const ms = every();
      if (!ms) return;
      const timer = setInterval(() => void this.refresh(), ms);
      clean(() => clearInterval(timer));
    });
    const agents = computed(() => this.windows().some((w) => w.agent && this.runs(w.id)));
    effect((clean) => {
      if (!agents()) return;
      const clock = setInterval(() => this.now.set(Date.now()), CLOCK_EVERY_MS);
      clean(() => clearInterval(clock));
    });
    inject(DestroyRef).onDestroy(() => {
      sized?.disconnect();
      opener.folders.set(new Set());
      if (this.saving) void this.save();
    });
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.on() === null || !this.windows().length || this.narrow()) return;
    if (!isHideWindowsKey(event) || isTypingTarget(event.target)) return;
    event.preventDefault();
    this.toggleHidden(false);
  }

  protected rememberPointerFocus(): void {
    if (this.windowsHidden()) return;
    this.pointerFocus = this.findWindowFocus();
    const clear = () => setTimeout(() => (this.pointerFocus = null));
    window.addEventListener('pointerup', clear, { once: true });
    window.addEventListener('pointercancel', clear, { once: true });
  }

  private freezeWidth(): void {
    const width = this.host.querySelector<HTMLElement>('#tm-windows')?.offsetWidth ?? 0;
    if (width > 0) this.frozenWidth.set(width);
  }

  protected toggleHidden(fromClick: boolean): void {
    const fromPointer = fromClick ? this.pointerFocus : null;
    this.pointerFocus = null;
    if (!this.windows().length || this.narrow()) return;
    if (this.windowsHidden()) {
      this.showWindows(true);
      return;
    }
    this.freezeWidth();
    const wasIn = this.findWindowFocus() ?? fromPointer;
    this.returnFocus = wasIn?.id ? { id: wasIn.id, el: wasIn.el } : null;
    if (wasIn) {
      const button = this.host.querySelector<HTMLButtonElement>('[data-testid="tm-hide"] button');
      button?.focus({ preventScroll: true });
    }
    this.hidden.set(true);
    saveWindowsHidden(true);
  }

  /** Shows all windows; `restoreFocus` puts focus back in the window that had it before hiding. */
  private showWindows(restoreFocus: boolean): void {
    const back = restoreFocus ? this.returnFocus : null;
    this.returnFocus = null;
    this.frozenWidth.set(null);
    this.aside.set(false);
    if (this.hidden()) {
      this.hidden.set(false);
      saveWindowsHidden(false);
    }
    if (!back) return;
    afterNextRender(
      () => {
        if (this.windowsHidden() || !this.windows().some((w) => w.id === back.id)) return;
        const selector = `.bx-wl-window[data-window-id="${CSS.escape(back.id)}"]`;
        const frame = this.host.querySelector<HTMLElement>(selector);
        if (!frame) return;
        const target = back.el.isConnected && frame.contains(back.el) ? back.el : frame;
        target.focus({ preventScroll: true });
        if (document.activeElement !== target) frame.focus({ preventScroll: true });
      },
      { injector: this.injector },
    );
  }

  private findWindowFocus(): { id: string | null; el: HTMLElement } | null {
    const active = document.activeElement;
    const area = this.host.querySelector<HTMLElement>('#tm-windows');
    if (!(active instanceof HTMLElement) || !area?.contains(active)) return null;
    const id = active.closest<HTMLElement>('.bx-wl-window')?.getAttribute('data-window-id') ?? null;
    return { id, el: active };
  }

  protected name(folder: string): string {
    return folder === 'home' ? this.t().tmHome : (this.list()?.folders.find((f) => f.id === folder)?.label ?? folder);
  }
  /** The window's name; a second one of its kind in the same folder is "Terminal 2" or "Codex 2". */
  protected title(w: SavedWindow): string {
    if (w.show === 'files') return this.t().fwTitle;
    if (w.show === 'file') return `${w.path?.split('/').at(-1)} · ${this.place(w.folder)}`;
    const same = this.windows().filter(
      (x) => x.folder === w.folder && x.within === w.within && x.agent === w.agent && x.host === w.host,
    );
    const n = same.findIndex((x) => x.id === w.id) + 1;
    const agent = this.list()?.agents.find((a) => a.id === w.agent)?.name;
    return `${agent ?? this.t().tmOne}${n > 1 ? ` ${n}` : ''} · ${w.host ?? this.name(w.folder)}${w.within ? `/${w.within}` : ''}`;
  }
  /** A place of the Files window (src/files.ts): "project:relay" is the terminals' folder "relay". */
  private place(id: string): string {
    return HOME_PLACES[id] ?? this.name(id.replace(/^project:/, ''));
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

  protected stateWord(id: string): string {
    const terminal = this.list()?.terminals.find((x) => x.id === id);
    if (!terminal) return this.t().tmStateClosed;
    return terminal.connecting ? this.t().tmStateConnecting : this.t().tmStateOpen;
  }
  protected hostKey(id: string): HostKeyTrouble | undefined {
    return this.list()?.hostKeys?.find((k) => k.id === id);
  }

  /** What a running agent says; nothing once it has ended and the window is a plain terminal again. */
  protected told(id: string): AgentSays | undefined {
    const says = this.runs(id) ? this.says()[id] : undefined;
    return says?.state === 'ended' ? undefined : says;
  }
  protected hear(id: string, says: AgentSays): void {
    this.now.set(Date.now());
    this.says.update((all) => ({ ...all, [id]: says }));
  }
  /** "quiet" in its first minute, then with the time. */
  protected quiet(since = this.now()): string {
    const minutes = Math.floor((this.now() - since) / 60_000);
    if (minutes < 1) return this.t().tmStateQuiet;
    return this.t().tmStateQuietFor.replace('{time}', spanText(minutes));
  }
  protected usage(agent?: string): AgentUse | undefined {
    return agentUse(this.reading(), agent, this.now(), this.lang());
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
      // The base may not have heard from its terminals yet: what was here is not ended.
      if (list.rejoining)
        for (const x of this.list()?.terminals ?? [])
          if (!list.terminals.some((y) => y.id === x.id)) list.terminals.push(x);
      const open = new Set(list.terminals.map((x) => x.id));
      for (const id of this.closing) if (!open.has(id)) this.closing.delete(id);
      const terminals = list.terminals.filter((x) => !this.closing.has(x.id));
      this.list.set({ ...list, terminals });
      this.says.set(Object.fromEntries(terminals.flatMap((x) => (x.says ? [[x.id, x.says]] : []))));
      if (swap) this.change(this.windows().map((w) => (w.id === swap.from ? { ...w, id: swap.to } : w)));
      // One that cannot be shown has no window, also not the one it had before an update.
      const windowless = new Set(terminals.filter(held).map((x) => x.id));
      if (this.windows().some((w) => windowless.has(w.id)))
        this.change(this.windows().filter((w) => !windowless.has(w.id)));
      for (const x of terminals) if (!windowless.has(x.id) && !this.windows().some((w) => w.id === x.id)) this.add(x);
      if (this.note() === this.t().tmOffline) this.note.set('');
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
  /** F-174-T25: a new terminal on a saved computer, from the page's own buttons. */
  protected launchOn(host: string): Promise<void> {
    this.plus.set(false);
    return this.open('home', undefined, undefined, host);
  }
  /** F-174-T66: a new terminal in a folder of the Files window. */
  protected openAt({ place, path }: FileAt): Promise<void> {
    const folder = place.startsWith('project:') ? place.slice('project:'.length) : 'home';
    const within = [HOME_PLACES[place], path].filter(Boolean).join('/');
    return this.open(folder, undefined, undefined, undefined, within);
  }
  /**
   * Opens a terminal, for an agent if one is named; `instead` is the window of an ended one that it takes over, `within`
   * the way from `folder` to the one it opens in.
   */
  protected async open(
    folder: string,
    agent?: string,
    instead?: SavedWindow,
    host?: string,
    within?: string,
  ): Promise<void> {
    this.busy.set(true);
    this.note.set(this.t().tmOpening);
    try {
      const { id, waits } = (await this.session.request('terminals', {
        method: 'POST',
        // F-174-T25: a saved SSH host takes the place of the folder and the agent.
        body: JSON.stringify(
          host ? { host, ...this.size } : { folder, ...(agent && { agent }), ...(within && { within }), ...this.size },
        ),
      })) as { id: string; waits: boolean };
      this.note.set(waits ? this.t().tmPressEnter : '');
      this.fresh.set(id);
      this.showWindows(false);
      await this.refresh(instead && { from: instead.id, to: id });
      // One that ended before the list was read, an `ssh` that refused the host's key say, still shows why.
      if (!this.windows().some((w) => w.id === id) && !this.runs(id))
        this.put({ id, folder, ...(agent && { agent }), ...(host && { host }), ...(within && { within }) });
      this.layout()?.show(id);
    } catch (e) {
      this.failed(e);
    } finally {
      this.busy.set(false);
    }
  }

  /** Shows the Files window, a new one or the one that is there. */
  protected files(): void {
    this.plus.set(false);
    this.showWindows(false);
    if (!this.windows().some((w) => w.id === FILES_ID)) this.put({ id: FILES_ID, show: 'files', folder: 'files' });
    this.bring(FILES_ID);
  }
  protected readonly shownFile = computed<FileAt | null>(() => {
    const w = this.windows().find((x) => x.id === FILE_ID);
    return w?.path ? { place: w.folder, path: w.path } : null;
  });
  /** Shows a file of the tree in the one file window. */
  protected file({ place, path }: FileAt): void {
    this.showWindows(false);
    if (this.windows().some((w) => w.id === FILE_ID))
      this.change(this.windows().map((w) => (w.id === FILE_ID ? { ...w, folder: place, path } : w)));
    else this.put({ id: FILE_ID, show: 'file', folder: place, path });
    this.bring(FILE_ID);
  }
  /** A window that was only just added is drawn first. */
  private bring(id: string): void {
    afterNextRender(() => this.layout()?.show(id), { injector: this.injector });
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

  private band(rows: number): PlacementBand {
    if (this.narrow()) return FULL_BAND;
    const head = document.querySelector<HTMLElement>('header.dash-head');
    const top = head ? Math.max(0, Math.ceil(head.getBoundingClientRect().bottom + window.scrollY)) : this.areaTop();
    this.areaTop.set(top);
    // Up to the note: the line under it, that no terminal is open, goes when the first window comes.
    const last = this.controls()?.nativeElement.querySelector('.note');
    return placementBand(top, window.innerHeight - top, last ? last.getBoundingClientRect().bottom : null, rows);
  }

  private add({ id, folder, within, agent, host }: TerminalList['terminals'][number]): void {
    this.put({ id, folder, ...(within && { within }), ...(agent && { agent }), ...(host && { host }) });
  }
  private put(w: Pick<SavedWindow, 'id' | 'folder' | 'within' | 'agent' | 'host' | 'show' | 'path'>): void {
    let windows = this.windows();
    if (windows.length >= MAX_WINDOWS) {
      const closed = windows.find((x) => !x.show && !this.runs(x.id)) ?? windows.find((x) => x.show);
      windows = windows.filter((x) => x !== closed);
    }
    const band = this.band(1);
    if (w.show === 'files') {
      this.change([...besideTree(windows), { ...w, ...inBand(TREE_PLACE, band) }]);
      return;
    }
    const tree = windows.some((x) => x.id === FILES_ID);
    const cell = tree && windows.length === 1 ? undefined : freeCellInBand(windows, band);
    const beside = tree && !cell ? placeBesideTree(windows, FILES_ID) : undefined;
    const place = beside ? (windows.length === 1 ? inBand(beside.place, band) : beside.place) : cell;
    const kept = beside
      ? windows.length === 1 && beside.windows[0] !== windows[0]
        ? beside.windows.map((x) => inBand(x, band))
        : beside.windows
      : windows;
    const next = [...kept, { ...w, ...(place ?? { x: 0, y: 0, width: 1, height: 1 }) }];
    this.change(place ? next : tiled(next, 'grid', this.band(presetRows('grid', next.length))));
  }
  protected arrange(preset: WindowPreset): void {
    const windows = this.windows();
    this.change(tiled(windows, preset, this.band(presetRows(preset, windows.length))));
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

const tiled = (windows: SavedWindow[], preset: WindowPreset, band: PlacementBand = FULL_BAND): SavedWindow[] =>
  placed(
    windows,
    presetLayout(
      preset,
      windows.map((w) => w.id),
    ).map((place) => inBand(place, band)),
  );
