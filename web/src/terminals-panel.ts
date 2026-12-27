import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectorRef,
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
  viewChildren,
} from '@angular/core';
import {
  BxBadge,
  BxButton,
  BxIconButton,
  BxCombobox,
  BxWindow,
  BxWindowLayout,
  WINDOW_PRESETS,
  presetLayout,
  type WindowLayoutLabels,
  type WindowPreset,
  type WindowRect,
} from '@voidbrain/bricks/components';
import type { TerminalSize } from '@voidbrain/bricks/terminal';
import { placeOfWindow, projectOf, startPlace, used, type Place } from '../../src/folder-order.ts';
import type { AgentSays, HostKeyTrouble, SavedWindow, TerminalList } from '../../src/terminal-view.ts';
import {
  DATABASE_ID,
  GIT_ID,
  FILES_IDS,
  MAX_FILES,
  NO_FOLDER,
  TREE_PLACE,
  besideTree,
  fileWindowOf,
  onScreen,
  placeBesideTree,
  placed,
  withAway,
} from '../../src/terminal-windows.ts';
import { AgentSaysLine, AgentState } from './agent-says.ts';
import { CompareButton } from './compare-button.ts';
import { CompareOpener } from './compare-opener.ts';
import { DatabaseWindow, NO_PLACE } from './database-window.ts';
import { GitWindow, NO_PROJECT } from './git-window.ts';
import { FileWindow } from './file-window.ts';
import { FilesWindow, hostOf, type FileAt } from './files-window.ts';
import { HeldTerminals, held } from './held-terminals.ts';
import { folderOptions } from './folder-options.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';
import { agentUse, type AgentUse } from './terminal-use.ts';
import { macQuestion } from './terminal-ticket.ts';
import { TerminalUnguard } from './terminal-unguard.ts';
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
/** The places of the Files window that are folders of the home folder; their names are the Mac's own. */
const HOME_PLACES: Record<string, string> = { desktop: 'Desktop', downloads: 'Downloads', documents: 'Documents' };
const CLOCK_EVERY_MS = 10_000;
/** F-174-T72: how often the list is read while nothing opens because of the terminal host. */
const REJOINING_EVERY_MS = 2000;
const OLDER_EVERY_MS = 10_000;

/** What a new terminal opens: named, since a mixed-up folder, way or conversation would open the wrong one. */
interface Opens {
  folder: string;
  agent?: string | undefined;
  host?: string | undefined;
  within?: string | undefined;
  conversation?: string | undefined;
  /** F-174-T73: without the guard. */
  unguarded?: true;
}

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
    BxCombobox,
    AgentSaysLine,
    AgentState,
    TerminalUnguard,
    BxWindow,
    BxWindowLayout,
    CompareButton,
    DatabaseWindow,
    FileWindow,
    FilesWindow,
    GitWindow,
    HeldTerminals,
    NgTemplateOutlet,
    TerminalWindow,
  ],
  host: { '[attr.data-on]': 'on()', '(document:keydown)': 'onKey($event)' },
  template: `
    <section [attr.aria-labelledby]="list() || note() ? 'coding-terminals' : null">
      <div class="controls" #controls>
        @if (list() || note()) {
          <h2 id="coding-terminals" class="sr-only">{{ t().tmTitle }}</h2>
        }
        <div class="row opens">
          @if (on() !== null) {
            <bx-combobox
              class="folder"
              data-testid="tm-folder"
              [ariaLabel]="t().tmFolder"
              [listboxLabel]="t().tmFolder"
              [placeholder]="t().foFind"
              [emptyText]="t().foEmpty"
              [sortable]="false"
              [options]="folders()"
              [value]="folder()"
              (valueChange)="pickFolder($event)"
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
              <bx-button size="sm" data-testid="tm-database" (click)="database()">{{ t().dbTitle }}</bx-button>
              <bx-button size="sm" data-testid="tm-git" (click)="git()">{{ t().gitTitle }}</bx-button>
              @if (list()?.mayUnguard) {
                <bx-button
                  size="sm"
                  variant="ghost"
                  data-testid="tm-unguard"
                  controls="tm-unguard-ask"
                  [expanded]="unguarding()"
                  [disabled]="shut() || !folder()"
                  (click)="unguarding.set(!unguarding())"
                  >{{ t().tmUnguard }}</bx-button
                >
              }
            </div>
          }
          <nerv-compare-button />
        </div>
        <div id="tm-unguard-ask" role="group" [attr.aria-label]="t().tmUnguardOpen" [hidden]="!asksUnguard()">
          @if (asksUnguard()) {
            <nerv-terminal-unguard
              [folder]="name(folder())"
              [shut]="shut()"
              (opens)="launchUnguarded()"
              (cancels)="unguarding.set(false)"
            />
          }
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
            (focusin)="entered($event)"
            [style.--area-top.px]="narrow() ? null : areaTop()"
            [style.width.px]="windowsHidden() ? frozenWidth() : null"
            [attr.inert]="windowsHidden() ? '' : null"
            (focusin)="stands($event)"
          >
            <bx-window-layout
              [label]="t().tmTitle"
              [layout]="windows()"
              [overPage]="!narrow()"
              [windowButtons]="true"
              [labels]="buttonWords()"
              [maximized]="maximized()"
              [minimized]="minimized()"
              (layoutChange)="move($event)"
              (maximizedChange)="maximize($event)"
              (minimizedChange)="minimize($event)"
            >
              @for (w of windows(); track w.id) {
                <ng-template #badge>
                  @if (told(w.id); as s) {
                    <nerv-agent-state [says]="s" [now]="now()" />
                  } @else if (!w.show) {
                    <bx-badge appearance="outline" tone="neutral" data-testid="tm-badge">{{
                      stateWord(w.id)
                    }}</bx-badge>
                  }
                </ng-template>
                <ng-template #state>
                  <ng-container [ngTemplateOutlet]="badge" />
                  @if (isThere(w)) {
                    <bx-badge appearance="outline" tone="neutral" data-testid="tm-ssh"
                      ><span aria-hidden="true">🔒 </span>{{ t().tmSsh }}</bx-badge
                    >
                  }
                  @if (!isThere(w)) {
                    <bx-badge appearance="outline" tone="neutral" data-testid="tm-here">{{ t().tmHere }}</bx-badge>
                  }
                  @if (unguarded(w.id)) {
                    <bx-badge appearance="outline" tone="warn" data-testid="tm-unguarded">{{
                      t().tmUnguarded
                    }}</bx-badge>
                  } @else if (!w.show && readOnly(w.folder)) {
                    <bx-badge appearance="outline" tone="warn">{{ t().tmReadOnly }}</bx-badge>
                  }
                </ng-template>
                <ng-template #actions>
                  <bx-icon-button
                    icon="close"
                    size="sm"
                    data-testid="tm-close"
                    [label]="t().tmClose + ' · ' + title(w)"
                    (pressed)="closes(w.id)"
                  />
                </ng-template>
                <ng-template
                  [bxWindow]="w.id"
                  [bxWindowTitle]="title(w)"
                  [bxWindowState]="state"
                  [bxWindowBadge]="badge"
                  [bxWindowActions]="actions"
                >
                  @if (w.show === 'files') {
                    <nerv-files-window
                      [shown]="shownFile(w.id)"
                      [folder]="folderOf(w)"
                      (folderChange)="opensFolder(w.id, $event)"
                      [shut]="shut()"
                      (open)="file($event, w.id)"
                      (terminal)="openAt($event)"
                      [pastes]="!!pastesIn()"
                      (paste)="pasteFile($event)"
                      (database)="opensDatabase($event)"
                    />
                  } @else if (w.show === 'file') {
                    <nerv-file-window [place]="w.folder" [path]="w.path ?? ''" [window]="w.id" (database)="opensDatabase($event)" />
                  } @else if (w.show === 'database') {
                    <nerv-database-window [place]="w.folder" [path]="w.path ?? ''" [(sql)]="sql" (open)="picksDatabase($event)" />
                  } @else if (w.show === 'git') {
                    <nerv-git-window [place]="w.folder" [(message)]="commitMessage" (open)="picksProject($event)" (made)="refresh()" />
                  } @else {
                    <nerv-terminal-window
                      [terminal]="w.id"
                      [label]="title(w)"
                      [running]="runs(w.id)"
                      [fresh]="fresh() === w.id"
                      [busy]="shut()"
                      [hostKey]="hostKey(w.id)"
                      [file]="given()?.id === w.id ? given()!.file : ''"
                      (filed)="given.set(null)"
                      (size)="size = $event"
                      (dropped)="refresh()"
                      (notTyped)="note.set($event ? t().tmNoPrompt + ' ' + $event : t().tmNotTyped)"
                      [past]="past(w)"
                      (reopen)="reopen(w)"
                      (continues)="reopen(w, w.conversation)"
                      (says)="hear(w.id, $event)"
                      [unguarded]="unguarded(w.id)"
                      [key]="keys()[w.id]"
                      (confirmed)="keep(w.id, $event)"
                    >
                      @if (told(w.id); as s) {
                        <nerv-agent-says [line]="s.line ?? ''" [use]="usage(w.agent)" />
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
    .folder {
      flex: 0 1 240px;
      min-width: 0;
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
    /* The chat button stands over the end of the bar of minimized windows. */
    .area-slot.over ::ng-deep .bx-wl-bar {
      padding-inline-end: 80px;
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
    /* Room for an open folder list while the window has little else in it. */
    .area-slot.narrow :is(nerv-git-window, nerv-database-window) {
      min-block-size: 280px;
    }
    /* The launch buttons take a second line among themselves; the button to compare stays in the first. */
    @container terminals (min-width: 720px) {
      .opens {
        flex-wrap: nowrap;
        align-items: flex-start;
      }
      .opens > :not(.launch, .folder) {
        flex: none;
      }
      .opens > .folder {
        flex: 0 0 240px;
      }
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
  protected readonly buttonWords = computed<WindowLayoutLabels>(() => {
    const t = this.t();
    return {
      maximize: t.tmMaximize,
      minimize: t.tmMinimize,
      restore: t.tmRestore,
      minimizedWindows: t.tmMinimizedBar,
      minimized: t.tmMinimized,
      restored: t.tmRestored,
    };
  });
  protected readonly list = signal<TerminalList | null>(null);
  /** Set while terminals can be opened here: the page then gives them the wide column. */
  protected readonly on = computed(() => (this.list()?.off === null ? '' : null));
  protected readonly windows = signal<SavedWindow[]>([]);
  protected readonly maximized = computed(() => this.windows().find((w) => w.state === 'maximized')?.id ?? null);
  protected readonly minimized = computed(() =>
    this.windows()
      .filter((w) => w.state === 'minimized')
      .map((w) => w.id),
  );
  /** F-174-T05: what each agent's terminal says, and its provider's use as the header read it. */
  protected readonly says = signal<Record<string, AgentSays>>({});
  private readonly reading = inject(UsageReading).view;
  /** For "quiet for 2 min"; moves while an agent's window is here. */
  protected readonly now = signal(Date.now());
  protected readonly picked = signal('');
  /** The terminal opened just now, whose window takes the typing. */
  protected readonly fresh = signal('');
  protected readonly more = signal(false);
  /** On a phone the launch buttons stand behind a "+". */
  protected readonly plus = signal(false);
  /** F-174-T73: the owner is asked whether to open one without the guard. Never kept: each one is asked for anew. */
  protected readonly unguarding = signal(false);
  protected readonly asksUnguard = computed(() => this.unguarding() && this.list()?.mayUnguard === true);
  /** The owner's yes for each one without the guard, in this page alone: a reload asks again. */
  protected readonly keys = signal<Readonly<Record<string, string>>>({});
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
  private readonly opener = inject(TerminalOpener);
  protected readonly folders = computed(() =>
    folderOptions(
      (this.list()?.folders ?? []).map(({ id }) => ({ id, label: this.name(id) })),
      this.opener,
      this.t(),
      '',
      (id) => (this.readOnly(id) ? this.t().tmReadOnly : ''),
    ),
  );
  /** F-174-T92: the last places used on this device, for a page without windows. */
  private readonly recent = signal<readonly string[]>(readRecent());
  /** What the owner did last: picked a folder above, or worked in a window. */
  private last: 'folder' | 'window' | undefined;
  /** The window the owner worked in last; under the tabs of a narrow page it is the one shown. */
  private active = '';
  /** Used last when the page opened: what is used since does not move the picker above. */
  private readonly before = this.recent().map(projectOf);
  protected readonly folder = computed(() => {
    const free = (this.list()?.folders ?? []).filter((f) => !f.readOnly);
    const used = this.before.find((id) => free.some((f) => f.id === id));
    return this.picked() || (used ?? (free.find((f) => !f.done) ?? free[0])?.id ?? '');
  });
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
      const width = this.host.clientWidth;
      if (width <= 0) return;
      const narrow = width < NARROW_WINDOWS_PX;
      if (narrow) this.frozenWidth.set(null);
      this.narrow.set(narrow);
    };
    afterNextRender(() => {
      updateHeader();
      updateWidth();
    });
    const changes = inject(ChangeDetectorRef);
    const follow = () => {
      const top = this.areaTop();
      updateHeader();
      // B-626: in the same frame, or a header that grew is painted over the windows once.
      if (this.areaTop() !== top) changes.detectChanges();
      updateWidth();
    };
    const sized = typeof ResizeObserver === 'function' ? new ResizeObserver(follow) : undefined;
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
    const opener = this.opener;
    compare.start = () => projectOf(this.start(true)?.place ?? '');
    effect(() => {
      const folders = this.list()?.folders ?? [];
      const ids = (of: typeof folders) => of.map((f) => f.id);
      opener.mains.set(new Set(ids(folders.filter((f) => f.readOnly && !f.id.startsWith('install/')))));
      opener.use.set({
        open: this.windows().flatMap((w) => projectOf(placeOfWindow(w)?.place ?? '') || []),
        working: opener.working(),
        recent: this.recent().map((place) => projectOf(place) || place),
        done: ids(folders.filter((f) => f.done)),
      });
    });
    opener.mounted.set(true);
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
      untracked(() => void this.open({ folder }));
    });
    effect(() => {
      const ask = opener.file();
      if (!ask) return;
      opener.file.set(null);
      untracked(() => this.file(ask, FILES_IDS[0]!));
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
      opener.mounted.set(false);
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
  /** The window's name; a second one of its kind in the same folder is "Terminal 2" or "Codex 2". Files windows count on. */
  protected title(w: SavedWindow): string {
    if (w.show === 'files') {
      const n = FILES_IDS.indexOf(w.id) + 1;
      const folder = this.folderOf(w);
      const names = folder ? [folder.path.split('/').at(-1), hostOf(folder.place)].filter(Boolean) : [];
      if (folder && !names.length) names.push(this.place(folder.place));
      return [`${this.t().fwTitle}${n > 1 ? ` ${n}` : ''}`, ...names].join(' · ');
    }
    if (w.show === 'database') return [this.t().dbTitle, w.path?.split('/').at(-1)].filter(Boolean).join(' · ');
    if (w.show === 'git')
      return [this.t().gitTitle, w.folder !== NO_PROJECT && this.name(w.folder)].filter(Boolean).join(' · ');
    if (w.show === 'file') return `${w.path?.split('/').at(-1)} · ${this.place(w.folder)}`;
    const same = this.windows().filter(
      (x) => x.folder === w.folder && x.within === w.within && x.agent === w.agent && x.host === w.host,
    );
    const n = same.findIndex((x) => x.id === w.id) + 1;
    const agent = this.list()?.agents.find((a) => a.id === w.agent)?.name;
    return `${agent ?? this.t().tmOne}${n > 1 ? ` ${n}` : ''} · ${w.host ?? this.name(w.folder)}${w.within ? `/${w.within}` : ''}`;
  }
  /** Whether a window shows another computer: its terminal, its folder or its file. */
  protected isThere(w: SavedWindow): boolean {
    return !!w.host || (!!w.show && hostOf(w.folder) !== undefined);
  }
  /** A place of the Files window (src/files.ts): "project:relay" is the terminals' folder "relay". */
  private place(id: string): string {
    return HOME_PLACES[id] ?? hostOf(id) ?? this.name(id.replace(/^project:/, ''));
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
  protected unguarded(id: string): boolean {
    return this.list()?.terminals.find((x) => x.id === id)?.unguarded === true;
  }
  protected keep(id: string, key: string): void {
    this.keys.update((all) => ({ ...all, [id]: key }));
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
  protected async refresh(swap?: { from: string; to: string; conversation?: string }): Promise<void> {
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
      if (swap)
        this.change(
          this.windows().map((w) => {
            if (w.id !== swap.from) return w;
            const { conversation: _before, ...rest } = w;
            return { ...rest, id: swap.to, ...(swap.conversation && { conversation: swap.conversation }) };
          }),
        );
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
    this.unguarding.set(false);
    return this.open({ folder: this.folder(), agent });
  }
  protected launchUnguarded(): Promise<void> {
    this.plus.set(false);
    this.unguarding.set(false);
    return this.open({ folder: this.folder(), unguarded: true });
  }
  /** F-174-T25: a new terminal on a saved computer, from the page's own buttons. */
  protected launchOn(host: string): Promise<void> {
    this.plus.set(false);
    this.unguarding.set(false);
    return this.open({ folder: 'home', host });
  }
  /** F-174-T51: what the window of an agent offers once its terminal ended, or its conversation was not found. */
  protected past(w: SavedWindow): { agent: string; again?: 'says' | 'silent'; gone?: true } | undefined {
    const list = this.list();
    const agent = list?.agents.find((a) => a.id === w.agent);
    if (!list || !agent) return undefined;
    const gone = list.terminals.find((x) => x.id === w.id)?.gone;
    return {
      agent: agent.name,
      ...(w.conversation && agent.continues && { again: agent.continues }),
      ...(gone && { gone }),
    };
  }
  /**
   * Opens a terminal again in the window of an ended one; F-174-T51: with `conversation` its agent continues that one.
   * A terminal whose program did not find the conversation still runs, and ends first.
   */
  protected async reopen(w: SavedWindow, conversation?: string): Promise<void> {
    if (this.shut()) return;
    this.busy.set(true);
    if (this.runs(w.id) && !(await this.end(w.id))) {
      this.busy.set(false);
      return;
    }
    await this.refresh();
    if (!w.host && this.list() && !this.list()!.folders.some((f) => f.id === w.folder)) {
      this.note.set(this.t().tmFolderGone.replace('{folder}', w.folder));
      this.busy.set(false);
      return;
    }
    await this.open({ folder: w.folder, agent: w.agent, host: w.host, within: w.within, conversation }, w);
  }
  /** F-174-T66: a new terminal in a folder of the Files window. */
  protected openAt({ place, path }: FileAt): Promise<void> {
    const folder = place.startsWith('project:') ? place.slice('project:'.length) : 'home';
    const within = [HOME_PLACES[place], path].filter(Boolean).join('/');
    return this.open({ folder, within });
  }
  /** F-174-T85: the terminal the owner was in last, or the newest one: the menu of a file pastes there. */
  private readonly stood = signal('');
  protected readonly pastesIn = computed(() => {
    const open = this.windows().filter((w) => !w.show && this.runs(w.id));
    return (open.find((w) => w.id === this.stood()) ?? open.at(-1))?.id;
  });
  /** The file on its way to a terminal, which may have to connect first. */
  protected readonly given = signal<{ id: string; file: string } | null>(null);
  protected stands(event: Event): void {
    const frame = (event.target as Element).closest('nerv-terminal-window')?.closest('[data-window-id]');
    if (frame) this.stood.set(frame.getAttribute('data-window-id')!);
  }
  protected pasteFile(file: string): void {
    const id = this.pastesIn();
    if (!id) return;
    this.given.set({ id, file });
    this.bring(id);
  }
  /**
   * Opens a terminal, for an agent if one is named; `instead` is the window of an ended one that it takes over, `within`
   * the way from `folder` to the one it opens in; with `conversation` the agent continues that one.
   */
  protected async open(what: Opens, instead?: SavedWindow): Promise<void> {
    const { folder, agent, host, within } = what;
    this.busy.set(true);
    this.note.set(this.t().tmOpening);
    try {
      const asks = what.unguarded && (await macQuestion(this.session, { folder }));
      if (asks) this.note.set(this.t().tmConfirmNow.replace('{code}', asks.code));
      const { id, waits, conversation, key } = (await this.session.request('terminals', {
        method: 'POST',
        // F-174-T25: a saved SSH host takes the place of the folder and the agent.
        body: JSON.stringify(
          host
            ? { host, ...this.size }
            : {
                folder,
                ...(agent && { agent }),
                ...(what.conversation && { conversation: what.conversation }),
                ...(within && { within }),
                ...(asks && { unguarded: true, question: asks.question }),
                ...this.size,
              },
        ),
      })) as { id: string; waits: boolean; conversation?: string; key?: string };
      if (key) this.keep(id, key);
      this.note.set(waits ? this.t().tmPressEnter : '');
      this.fresh.set(id);
      this.showWindows(false);
      await this.refresh(instead && { from: instead.id, to: id, conversation });
      // One that ended before the list was read, an `ssh` that refused the host's key say, still shows why.
      if (!this.windows().some((w) => w.id === id) && !this.runs(id))
        this.put({
          id,
          folder,
          ...(agent && { agent }),
          ...(conversation && { conversation }),
          ...(host && { host }),
          ...(within && { within }),
        });
      this.layout()?.show(id);
    } catch (e) {
      this.failed(e);
    } finally {
      this.busy.set(false);
    }
  }

  protected pickFolder(folder: string): void {
    this.picked.set(folder);
    this.last = 'folder';
    this.uses(placeOfWindow({ folder } as SavedWindow));
  }
  /** Something in the windows took the focus. */
  protected entered(event: Event): void {
    this.last = 'window';
    const id = (event.target as Element).closest<HTMLElement>('.bx-wl-window')?.dataset.windowId;
    if (!id) return;
    this.active = id;
    this.uses(this.placeOf(id));
  }
  private placeOf(id: string | undefined): Place | null {
    const w = this.windows().find((x) => x.id === id);
    return w ? placeOfWindow(w) : null;
  }
  private uses(at: Place | null): void {
    if (!at || at.place === this.recent()[0]) return;
    this.recent.update((all) => used(all, at.place));
    saveRecent(this.recent());
  }
  /** F-174-T92: where a new window starts; the Git and the Database window and the comparison only know projects. */
  private start(projectsOnly = false): Place | null {
    const tabs = [...this.host.querySelectorAll('#tm-windows [role=tablist] > [role=tab]')];
    const tab = this.narrow() ? tabs.findIndex((x) => x.getAttribute('aria-selected') === 'true') : -1;
    const window = this.last === 'window' ? this.placeOf(tab < 0 ? this.active : this.windows()[tab]?.id) : null;
    const last = this.last === 'folder' ? placeOfWindow({ folder: this.picked() } as SavedWindow) : window;
    const there = (project: string) => this.list()?.folders.some((f) => f.id === project) === true;
    const at = startPlace(last, this.recent(), there, projectsOnly);
    this.uses(at);
    return at;
  }

  /** F-174-T31: opens one more Files window. */
  protected files(): void {
    this.plus.set(false);
    this.showWindows(false);
    const id = FILES_IDS.find((x) => !this.windows().some((w) => w.id === x));
    this.note.set(id ? '' : this.t().fwFull.replace('{n}', String(MAX_FILES)));
    if (!id) return;
    const at = this.start();
    this.put({ id, show: 'files', folder: at?.place ?? NO_FOLDER, ...(at?.path && { path: at.path }) });
    this.bring(id);
  }
  /** The folder opened last in a Files window. */
  protected folderOf(w: SavedWindow): FileAt | null {
    return w.folder === NO_FOLDER ? null : { place: w.folder, path: w.path ?? '' };
  }
  protected opensFolder(id: string, at: FileAt | null): void {
    this.change(
      this.windows().map((w) => {
        if (w.id !== id) return w;
        const { path: _before, ...rest } = w;
        return { ...rest, folder: at?.place ?? NO_FOLDER, ...(at?.path && { path: at.path }) };
      }),
    );
    this.uses(this.placeOf(id));
  }
  /** The file picked in the Files window `tree`, while its window is there. */
  protected shownFile(tree: string): FileAt | null {
    const w = this.windows().find((x) => x.id === fileWindowOf(tree));
    return w?.path ? { place: w.folder, path: w.path } : null;
  }
  /** Shows a file in the file window of the Files window it was picked in. */
  protected file({ place, path }: FileAt, tree: string): void {
    this.showWindows(false);
    const id = fileWindowOf(tree);
    const before = this.windows().find((w) => w.id === id);
    if (before) {
      const show = () => this.change(this.windows().map((w) => (w.id === id ? { ...w, folder: place, path } : w)));
      if (before.folder !== place || before.path !== path) this.leaves(id, show);
    } else this.put({ id, show: 'file', folder: place, path }, tree);
    this.bring(id);
  }
  /** F-174-T18: shows the Database window, a new one or the one that is there. */
  protected database(): void {
    this.plus.set(false);
    this.showWindows(false);
    if (!this.windows().some((w) => w.id === DATABASE_ID))
      this.put({ id: DATABASE_ID, show: 'database', folder: this.start(true)?.place ?? NO_PLACE });
    this.bring(DATABASE_ID);
  }
  /** F-174-T86: shows a file of the Files window there. */
  protected opensDatabase(at: FileAt): void {
    this.database();
    this.picksDatabase(at);
  }
  /** The query typed there, while the page is open. */
  protected readonly sql = signal('');
  /** Keeps what the owner picked in it, for the next visit. */
  protected picksDatabase({ place, path }: FileAt): void {
    this.change(
      this.windows().map((w) => {
        if (w.id !== DATABASE_ID) return w;
        const { path: _before, ...rest } = w;
        return { ...rest, folder: place, ...(path && { path }) };
      }),
    );
    this.uses(this.placeOf(DATABASE_ID));
  }
  /** F-174-T16: shows the Git window, a new one or the one that is there. */
  protected git(): void {
    this.plus.set(false);
    this.showWindows(false);
    if (!this.windows().some((w) => w.id === GIT_ID))
      this.put({ id: GIT_ID, show: 'git', folder: projectOf(this.start(true)?.place ?? '') || NO_PROJECT });
    this.bring(GIT_ID);
  }
  /** The commit message typed there, while the page is open; it belongs to one project. */
  protected readonly commitMessage = signal('');
  protected picksProject(folder: string): void {
    if (this.windows().some((w) => w.id === GIT_ID && w.folder === folder)) return;
    this.commitMessage.set('');
    this.change(this.windows().map((w) => (w.id === GIT_ID ? { ...w, folder } : w)));
    this.uses(this.placeOf(GIT_ID));
  }
  /** A window that was only just added is drawn first. */
  private bring(id: string): void {
    afterNextRender(() => this.layout()?.show(id), { injector: this.injector });
  }

  private readonly editors = viewChildren(FileWindow);
  /** F-174-T15: does `then` once no unsaved text would go with the file in this window. */
  private leaves(id: string, then: () => void): void {
    const editor = this.editors().find((f) => f.window() === id);
    if (editor) editor.leave(then);
    else then();
  }
  private holdsText(id: string): boolean {
    return this.editors().some((f) => f.window() === id && f.unsaved());
  }
  protected closes(id: string): void {
    this.leaves(id, () => void this.close(id));
  }

  /** Ends a terminal; false when the base did not. */
  private async end(id: string): Promise<boolean> {
    this.closing.add(id);
    try {
      await this.session.request(`terminals/${id}`, { method: 'DELETE' });
    } catch (e) {
      // Gone already is what was asked; anything else leaves the window as it is.
      if (!(e instanceof RequestError && e.status === 404)) {
        this.closing.delete(id);
        this.failed(e);
        return false;
      }
    }
    return true;
  }
  protected async close(id: string): Promise<void> {
    if (this.runs(id) && !(await this.end(id))) return;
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

  private add({ id, folder, within, agent, conversation, host }: TerminalList['terminals'][number]): void {
    this.put({
      id,
      folder,
      ...(within && { within }),
      ...(agent && { agent }),
      ...(conversation && { conversation }),
      ...(host && { host }),
    });
  }
  /** Gives a new window its place among those on screen; `from` is the Files window it was opened in. */
  private put(
    w: Pick<SavedWindow, 'id' | 'folder' | 'within' | 'agent' | 'conversation' | 'host' | 'show' | 'path'>,
    from?: string,
  ): void {
    let all = this.windows();
    if (all.length >= MAX_WINDOWS) {
      const closed = all.find((x) => !x.show && !this.runs(x.id)) ?? all.find((x) => x.show && !this.holdsText(x.id));
      all = all.filter((x) => x !== closed);
    }
    const windows = onScreen(all);
    const band = this.band(1);
    const trees = windows.filter((x) => x.show === 'files');
    if (w.show === 'files' && !trees.length) {
      this.change(withAway(all, [...besideTree(windows), { ...w, ...inBand(TREE_PLACE, band) }]));
      return;
    }
    const tree = (trees.find((x) => x.id === from) ?? trees[0])?.id;
    const cell = tree && windows.length === 1 ? undefined : freeCellInBand(windows, band);
    const beside = tree && !cell ? placeBesideTree(windows, tree) : undefined;
    const place = beside ? (windows.length === 1 ? inBand(beside.place, band) : beside.place) : cell;
    const kept = beside
      ? windows.length === 1 && beside.windows[0] !== windows[0]
        ? beside.windows.map((x) => inBand(x, band))
        : beside.windows
      : windows;
    const next = [...kept, { ...w, ...(place ?? { x: 0, y: 0, width: 1, height: 1 }) }];
    this.change(withAway(all, place ? next : tiled(next, 'grid', this.band(presetRows('grid', next.length)))));
  }
  protected arrange(preset: WindowPreset): void {
    this.maximize(null);
    const windows = onScreen(this.windows());
    this.change(withAway(this.windows(), tiled(windows, preset, this.band(presetRows(preset, windows.length)))));
  }
  protected maximize(id: string | null): void {
    this.restate((w) => (w.id === id ? 'maximized' : w.state === 'maximized' ? undefined : w.state));
  }
  protected minimize(ids: readonly string[]): void {
    this.restate((w) => (ids.includes(w.id) ? 'minimized' : w.state === 'minimized' ? undefined : w.state));
  }
  private restate(of: (w: SavedWindow) => SavedWindow['state']): void {
    this.change(
      this.windows().map((w) => {
        const { state: _before, ...rest } = w;
        const state = of(w);
        return state ? { ...rest, state } : rest;
      }),
    );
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

const RECENT_KEY = 'nerv.coding.folders';
function readRecent(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
function saveRecent(recent: readonly string[]): void {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
  } catch {
    // The browser keeps nothing: the page still knows while it is open.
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
