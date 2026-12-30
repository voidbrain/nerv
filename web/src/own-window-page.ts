import { Component, DestroyRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { BxBadge, BxButton, BxIconButton } from '@voidbrain/bricks/components';
import type { TerminalSize } from '@voidbrain/bricks/terminal';
import type { AgentSays, HostKeyTrouble, SavedWindow, TerminalList } from '../../src/terminal-view.ts';
import { NO_FOLDER } from '../../src/terminal-windows.ts';
import { AgentSaysLine, AgentState } from './agent-says.ts';
import { AgentsTalk } from './agents-talk.ts';
import { CompareView } from './compare-view.ts';
import { DatabaseWindow } from './database-window.ts';
import { FileWindow } from './file-window.ts';
import { FilesWindow, type FileAt } from './files-window.ts';
import { GitWindow } from './git-window.ts';
import { Language } from './language.ts';
import {
  AUTH_ASK_KIND,
  COMPARE_WINDOW_ID,
  acceptAuthToken,
  isSafeOrigin,
  parseOwnWindowId,
  windowHoldsText,
  type AuthAskMessage,
} from './own-window.ts';
import { LinkedFile } from './linked-file.ts';
import { OwnWindowHost } from './own-window-host.ts';
import { changeWindow, readLayout, withId } from './own-window-layout.ts';
import { RequestError, Session } from './session.ts';
import { SignIn } from './sign-in.ts';
import { agentUse, type AgentUse } from './terminal-use.ts';
import { TerminalWindow } from './terminal-window.ts';
import { UsageReading } from './usage-reading.ts';
import { isRemoteWindow, pastAgent, terminalStateWord, windowFolder, windowTitle } from './window-title.ts';

const CLOCK_EVERY_MS = 10_000;
/** Retry once if the opener's debounced layout save was still in flight when the window opened. */
const LAYOUT_RETRY_MS = 250;

/**
 * F-174-T45: one Coding page window drawn full size in its own browser window (/coding?window=<id>). Shares the same
 * live terminal session, stays alive if the Coding page closes, announces itself across reloads, and closes on Bring
 * back or sign-out.
 */
@Component({
  selector: 'nerv-own-window-page',
  imports: [
    AgentSaysLine,
    AgentState,
    AgentsTalk,
    BxBadge,
    BxButton,
    BxIconButton,
    CompareView,
    DatabaseWindow,
    FileWindow,
    FilesWindow,
    GitWindow,
    LinkedFile,
    RouterLink,
    SignIn,
    TerminalWindow,
  ],
  template: `
    @if (!session.token()) {
      <main class="empty">
        <h1 class="sr-only">{{ t().codingTitle }}</h1>
        <nerv-sign-in />
      </main>
    } @else if (isCompare) {
      <header class="head">
        <h1 class="title" data-testid="ow-title">{{ t().vcTitle }}</h1>
        <div class="actions">
          <bx-button size="sm" variant="secondary" data-testid="ow-back" (pressed)="bringBack()">{{
            t().owBack
          }}</bx-button>
          <bx-icon-button
            icon="close"
            size="sm"
            data-testid="tm-close"
            [label]="t().vcClose"
            (pressed)="bringBack()"
          />
        </div>
      </header>
      <main class="body scroll">
        @if (!leaving()) {
          <nerv-compare-view [ownWindow]="true" (closed)="bringBack()" />
        }
      </main>
    } @else if (window(); as w) {
      <header class="head">
        <h1 class="title" data-testid="ow-title">{{ title() }}</h1>
        <div class="state">
          @if (told(); as s) {
            <nerv-agent-state [says]="s" [now]="now()" />
          } @else if (!w.show) {
            <bx-badge appearance="outline" tone="neutral" data-testid="tm-badge">{{ stateWord() }}</bx-badge>
          }
          @if (isRemote(w)) {
            <bx-badge appearance="outline" tone="neutral" data-testid="tm-ssh"
              ><span aria-hidden="true">🔒 </span>{{ t().tmSsh }}</bx-badge
            >
          } @else {
            <bx-badge appearance="outline" tone="neutral" data-testid="tm-here">{{ t().tmHere }}</bx-badge>
          }
          @if (unguarded()) {
            <bx-badge appearance="outline" tone="warn" data-testid="tm-unguarded">{{ t().tmUnguarded }}</bx-badge>
          } @else if (!w.show && readOnly(w.folder)) {
            <bx-badge appearance="outline" tone="warn">{{ t().tmReadOnly }}</bx-badge>
          }
        </div>
        <div class="actions">
          <bx-button size="sm" variant="secondary" data-testid="ow-back" (pressed)="bringBack()">{{
            t().owBack
          }}</bx-button>
          <bx-icon-button
            icon="close"
            size="sm"
            data-testid="tm-close"
            [label]="t().tmClose + ' · ' + title()"
            (pressed)="closes()"
          />
        </div>
      </header>
      @if (note()) {
        <p class="note" role="status" data-testid="tm-note">{{ note() }}</p>
      }
      <main class="body">
        @if (!leaving()) {
          @if (w.show === 'files') {
            <nerv-files-window
              [folder]="folderOf(w)"
              (folderChange)="saveFolder(w.id, $event)"
              [shut]="true"
              [pastes]="false"
            />
          } @else if (w.show === 'file') {
            <nerv-file-window [place]="w.folder" [path]="w.path ?? ''" [window]="w.id" (open)="savePlace($event)" />
          } @else if (w.show === 'database') {
            <nerv-database-window [place]="w.folder" [path]="w.path ?? ''" [(sql)]="sql" (open)="savePlace($event)" />
          } @else if (w.show === 'git') {
            <nerv-git-window [place]="w.folder" [(message)]="commitMessage" (open)="saveGit($event)" (made)="refresh()" />
          } @else {
            <nerv-terminal-window
              [terminal]="w.id"
              [label]="title()" [remote]="isRemote(w)"
              [running]="runs()"
              [(fresh)]="fresh"
              [busy]="busy()"
              [hostKey]="hostKey()"
              (size)="size = $event"
              (dropped)="refresh()"
              (notTyped)="note.set($event ? t().tmNoPrompt + ' ' + $event : t().tmNotTyped)"
              [past]="past(w)"
              (reopen)="reopen(w)"
              (continues)="reopen(w, w.conversation)"
              (says)="hear($event)"
              [unguarded]="unguarded()"
              [key]="key()"
              (confirmed)="key.set($event)"
            >
              @if (told(); as s) {
                <nerv-agent-says [line]="s.line ?? ''" [use]="usage(w.agent)" />
              }
              <nerv-agents-talk [terminal]="w.id" [list]="list()" [windows]="windows()" (changed)="refresh()" />
            </nerv-terminal-window>
          }
        }
      </main>
      <nerv-linked-file />
    } @else {
      <main class="empty">
        <h1 class="title" data-testid="ow-title">{{ t().codingTitle }}</h1>
        <p class="meta" role="status" data-testid="ow-missing">{{ loading() ? t().owLoading : t().owMissing }}</p>
        @if (!loading()) {
          <a routerLink="/coding">{{ t().owToCoding }}</a>
        }
      </main>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100vh;
      height: 100dvh;
      min-width: 0;
      background: var(--bg);
      color: var(--text);
      font-family: system-ui, sans-serif;
    }
    .head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
    }
    .title {
      margin: 0;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: normal;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .state,
    .actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .actions {
      margin-inline-start: auto;
    }
    .note,
    .meta {
      margin: 0;
      font-size: 12px;
      color: var(--muted);
    }
    .note {
      padding: 4px 10px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
    }
    .body {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      padding: 0;
      max-width: none;
    }
    .body.scroll {
      overflow: auto;
      padding: 12px;
    }
    .body > * {
      flex: 1;
      min-height: 0;
    }
    .empty {
      display: grid;
      gap: 12px;
      justify-items: start;
      align-content: start;
      padding: 16px;
      max-width: none;
    }
    a {
      color: var(--accent);
    }
  `,
})
export class OwnWindowPage {
  private readonly route = inject(ActivatedRoute);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly session = inject(Session);
  private readonly own = inject(OwnWindowHost);
  private readonly reading = inject(UsageReading).view;
  private readonly fileEditor = viewChild(FileWindow);

  private readonly id = signal(parseOwnWindowId(this.route.snapshot.queryParamMap.get('window')) ?? '');
  protected readonly isCompare = this.id() === COMPARE_WINDOW_ID;
  protected readonly list = signal<TerminalList | null>(null);
  protected readonly windows = signal<SavedWindow[]>([]);
  protected readonly loading = signal(!this.isCompare);
  protected readonly leaving = signal(false);
  protected readonly busy = signal(false);
  protected readonly note = signal('');
  protected readonly fresh = signal('');
  protected readonly sql = signal('');
  protected readonly commitMessage = signal('');
  protected readonly key = signal<string | undefined>(undefined);
  protected readonly says = signal<AgentSays | undefined>(undefined);
  protected readonly now = signal(Date.now());
  protected size: TerminalSize | undefined;
  private announcedGone = false;

  protected readonly window = computed<SavedWindow | null>(() => {
    const id = this.id();
    if (!id || this.isCompare) return null;
    const saved = this.windows().find((w) => w.id === id);
    if (saved) return saved;
    const live = this.list()?.terminals.find((x) => x.id === id);
    if (!live) return null;
    return {
      id: live.id,
      folder: live.folder,
      ...(live.within && { within: live.within }),
      ...(live.agent && { agent: live.agent }),
      ...(live.conversation && { conversation: live.conversation }),
      ...(live.host && { host: live.host }),
      x: 0,
      y: 0,
      width: 1,
      height: 1,
    };
  });

  protected readonly title = computed(() => {
    const w = this.window();
    return w ? windowTitle(w, this.windows(), this.list(), this.t()) : this.t().codingTitle;
  });
  protected readonly isRemote = isRemoteWindow;
  protected readonly folderOf = windowFolder;
  protected readonly runs = computed(() => this.list()?.terminals.some((x) => x.id === this.id()) === true);
  protected readonly unguarded = computed(
    () => this.list()?.terminals.find((x) => x.id === this.id())?.unguarded === true,
  );
  protected readonly hostKey = computed<HostKeyTrouble | undefined>(() =>
    this.list()?.hostKeys?.find((k) => k.id === this.id()),
  );
  protected readonly told = computed(() => {
    const s = this.runs() ? this.says() : undefined;
    return s?.state === 'ended' ? undefined : s;
  });

  constructor() {
    const detach = this.own.attachOwnWindow({
      id: () => this.id(),
      isSignedIn: () => !!this.session.token(),
      onShow: () => window.focus(),
      onBringBack: () => this.bringBack(true),
    });
    const onPageHide = () => this.announceGone();
    window.addEventListener('pagehide', onPageHide);
    // Back from the browser's cache it shows again, and must be able to say gone once more.
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || this.leaving()) return;
      this.announcedGone = false;
      if (this.session.token() && this.id()) this.own.post({ kind: 'showing', id: this.id() });
    };
    window.addEventListener('pageshow', onPageShow);
    const onVisibility = () => {
      if (!document.hidden && this.session.token()) void this.syncDoctor();
    };
    document.addEventListener('visibilitychange', onVisibility);
    const stopHandshake = this.requestMemoryToken();

    effect(() => {
      const signedIn = !!this.session.token();
      const id = this.id();
      if (!signedIn || !id) return;
      untracked(() => {
        this.own.post({ kind: 'showing', id });
        void this.syncDoctor();
        if (!this.isCompare) void this.load(true);
      });
    });

    effect(() => {
      const name = this.isCompare ? this.t().vcTitle : this.title();
      if (name) document.title = `${name} · NERV`;
    });

    effect((clean) => {
      if (!(this.window()?.agent && this.runs())) return;
      const clock = setInterval(() => this.now.set(Date.now()), CLOCK_EVERY_MS);
      clean(() => clearInterval(clock));
    });

    inject(DestroyRef).onDestroy(() => {
      stopHandshake();
      this.announceGone('left');
      detach();
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  /** Asks window.opener once for an in-memory admin token when this window started unsigned. */
  private requestMemoryToken(): () => void {
    const id = this.id();
    const opener = window.opener as Window | null;
    if (this.session.token() || !id || !opener || opener === window || !isSafeOrigin(location.origin)) return () => {};
    let active = true;
    const stop = () => {
      if (!active) return;
      active = false;
      window.removeEventListener('message', onMessage);
    };
    const onMessage = (event: MessageEvent<unknown>) => {
      const token = acceptAuthToken(event, {
        ownOrigin: location.origin,
        opener,
        id,
        alreadySignedIn: !!this.session.token(),
      });
      if (!token) return;
      stop();
      this.session.adoptMemoryToken(token);
    };
    window.addEventListener('message', onMessage);
    try {
      opener.postMessage({ kind: AUTH_ASK_KIND, id } satisfies AuthAskMessage, location.origin);
    } catch {
      stop();
    }
    return stop;
  }

  private async syncDoctor(): Promise<void> {
    try {
      const doctor = (await this.session.request('doctor')) as { language?: unknown };
      if (typeof doctor?.language === 'string') this.language.set(doctor.language);
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) this.session.end();
    }
  }

  private async load(retryMissing: boolean): Promise<void> {
    this.loading.set(true);
    try {
      const [windows, list] = await Promise.all([
        readLayout(this.session, { window: this.id() }),
        this.session.request('terminals') as Promise<TerminalList>,
      ]);
      this.windows.set(windows);
      this.list.set(list);
      this.says.set(list.terminals.find((x) => x.id === this.id())?.says);
      if (retryMissing && !this.window()) {
        await new Promise((done) => setTimeout(done, LAYOUT_RETRY_MS));
        if (!this.leaving()) await this.load(false);
      }
    } catch (e) {
      this.failed(e);
    } finally {
      this.loading.set(false);
    }
  }

  protected async refresh(): Promise<void> {
    try {
      const list = (await this.session.request('terminals')) as TerminalList;
      this.list.set(list);
      this.says.set(list.terminals.find((x) => x.id === this.id())?.says);
    } catch (e) {
      this.failed(e);
    }
  }

  private failed(e: unknown): void {
    const status = e instanceof RequestError ? e.status : 0;
    if (status === 401) {
      this.session.end();
      return;
    }
    this.note.set(status === 0 ? this.t().tmOffline : status === 403 ? this.t().tmSignIn : (e as Error).message);
  }

  protected readOnly(folder: string): boolean {
    return this.list()?.folders.find((f) => f.id === folder)?.readOnly === true;
  }

  protected stateWord(): string {
    return terminalStateWord(this.id(), this.list(), this.t());
  }

  protected hear(says: AgentSays): void {
    this.now.set(Date.now());
    this.says.set(says);
  }

  protected usage(agent?: string): AgentUse | undefined {
    return agentUse(this.reading(), agent, this.now(), this.language.lang());
  }

  protected past(w: SavedWindow) {
    return pastAgent(w, this.list());
  }

  protected async reopen(w: SavedWindow, conversation?: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      if (this.runs()) await this.session.request(`terminals/${w.id}`, { method: 'DELETE' }).catch(() => {});
      const { id, waits, key } = (await this.session.request('terminals', {
        method: 'POST',
        body: JSON.stringify(
          w.host
            ? { host: w.host, ...this.size }
            : {
                folder: w.folder,
                ...(w.agent && { agent: w.agent }),
                ...(conversation && { conversation }),
                ...(w.within && { within: w.within }),
                ...this.size,
              },
        ),
      })) as { id: string; waits: boolean; key?: string };
      if (key) this.key.set(key);
      this.note.set(waits ? this.t().tmPressEnter : '');
      this.id.set(id);
      await this.saveWindow(w.id, (all) => withId(all, w.id, id, conversation), id);
      this.own.post({ kind: 'became', id: w.id, to: id });
      history.replaceState(null, '', `/coding?window=${id}`);
      this.fresh.set(id);
      await this.refresh();
      this.own.post({ kind: 'showing', id });
    } catch (e) {
      this.failed(e);
    } finally {
      this.busy.set(false);
    }
  }

  protected saveFolder(id: string, at: FileAt | null): void {
    void this.saveEntry(id, ({ path: _before, ...rest }) => ({
      ...rest,
      folder: at?.place ?? NO_FOLDER,
      ...(at?.path && { path: at.path }),
    }));
  }

  protected savePlace({ place, path }: FileAt): void {
    void this.saveEntry(this.id(), ({ path: _before, ...rest }) => ({ ...rest, folder: place, ...(path && { path }) }));
  }

  protected saveGit(folder: string): void {
    void this.saveEntry(this.id(), (w) => ({ ...w, folder }));
  }

  private async saveEntry(id: string, change: (w: SavedWindow) => SavedWindow): Promise<void> {
    if (await this.saveWindow(id, (all) => all.map((w) => (w.id === id ? change(w) : w))))
      this.own.post({ kind: 'changed', id });
  }
  /** Stores this one window, which may have become `to`; the others are Coding's. */
  private async saveWindow(id: string, change: (all: SavedWindow[]) => SavedWindow[], to = id): Promise<boolean> {
    this.windows.update(change);
    try {
      await changeWindow(this.session, id, this.windows().find((w) => w.id === to) ?? null);
      return true;
    } catch (e) {
      this.failed(e);
      return false;
    }
  }

  private holdsText(): boolean {
    return windowHoldsText(this.id(), {
      fileUnsaved: this.fileEditor()?.unsaved() === true,
      commitMessage: this.commitMessage(),
      sql: this.sql(),
    });
  }

  protected bringBack(remote = false): void {
    if (this.holdsText()) {
      this.note.set(this.t().owSaveFirst);
      if (remote && this.id()) this.own.post({ kind: 'stay', id: this.id() });
      return;
    }
    this.note.set('');
    this.leaveBack();
  }

  protected closes(): void {
    const editor = this.fileEditor();
    if (editor) editor.leave(() => void this.closeWindow());
    else void this.closeWindow();
  }

  private async closeWindow(): Promise<void> {
    const id = this.id();
    if (this.runs()) {
      try {
        await this.session.request(`terminals/${id}`, { method: 'DELETE' });
      } catch (e) {
        if (!(e instanceof RequestError && e.status === 404)) {
          this.failed(e);
          return;
        }
      }
    }
    await this.saveWindow(id, (all) => all.filter((w) => w.id !== id));
    this.announcedGone = true;
    this.leaving.set(true);
    this.own.post({ kind: 'closed', id });
    window.close();
  }

  private leaveBack(): void {
    this.leaving.set(true);
    this.announceGone();
    window.close();
  }

  private announceGone(kind: 'gone' | 'left' = 'gone'): void {
    if (this.announcedGone) return;
    this.announcedGone = true;
    const id = this.id();
    if (id) this.own.post({ kind, id });
  }
}
