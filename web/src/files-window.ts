import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import {
  BxButton,
  BxFileButton,
  BxFileTree,
  BxMenu,
  type FileTreeDrag,
  type FileTreeEntry,
  type FileTreeMenuRequest,
  truncateMiddle,
  type MenuPoint,
} from '@voidbrain/bricks/components';
import { formatDate } from '../../src/dates.ts';
import { DATABASE_NAME } from '../../src/database-view.ts';
import type { FileListing, FilePlace } from '../../src/files-view.ts';
import { droppedUploadFiles, isExternalFileDrag, runFileUploads, type UploadTarget } from './files-upload.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/** A file or folder as the base finds it: a place of the tree's top and the way from there. */
export interface FileAt {
  place: string;
  path: string;
}

/** F-174-T67: a folder row in the Files tree that can be targeted for upload or a terminal. */
type FolderTarget = UploadTarget & { readOnly: boolean };

/** The headings over the repositories and the other computers; their names are in the page's language. */
const PROJECTS = 'projects';
const HOSTS = 'hosts';
const top = (p: FilePlace): string => (p.group ? `${p.group}/${p.label}` : p.label);

/** F-174-T26: the label of the saved SSH host a place is on; undefined on this Mac. */
export const hostOf = (place: string): string | undefined => (place.startsWith('ssh:') ? place.slice(4) : undefined);
/** F-174-T85: the kind of data a dragged file carries: what the base is asked for its path (`Terminals.dropped`). */
export const TREE_FILE = 'application/x-nerv-file';
/** A name as the tree cuts it, with what stands after it. */
const MAX_NAME = 32;
const MAX_ROW = 72;

/**
 * F-174-T13: the tree of the Files window, read from the base folder by folder as the owner opens them. What may be shown
 * the base decides (src/files.ts); this only draws what it gets. F-174-T66: a terminal opens in a folder from the button
 * under the tree or from the folder's menu. F-174-T85: a file dragged onto a terminal pastes its path, as its menu does.
 * F-174-T86: the menu of a SQLite file opens it as a database too.
 */
@Component({
  selector: 'nerv-files-window',
  imports: [BxButton, BxFileButton, BxFileTree, BxMenu],
  template: `
    <div
      class="tree"
      (focusin)="stand($event)"
      (dragover)="dragOver($event)"
      (dragleave)="dragLeave($event)"
      (drop)="dropFiles($event)"
    >
      <bx-file-tree
        data-testid="fw-tree"
        [label]="t().fwTitle"
        [entries]="tree()"
        [maxName]="wide() ? maxRow : maxName"
        [expanded]="expanded()"
        (expandedChange)="expand($event)"
        [selected]="marked()"
        (selectedChange)="pick($event)"
        (opened)="read($event)"
        [dragData]="dragged"
        (menuRequest)="showMenu($event)"
      />
    </div>
    @if (dragHint(); as hint) {
      <p class="note drop-hint" [class.readonly]="dragTarget()?.readOnly" role="status" data-testid="fw-drop-hint">
        {{ hint }}
      </p>
    }
    @if (replace(); as ask) {
      <p class="note" role="alert" data-testid="fw-replace">{{ replaceAsk(ask.name) }}</p>
      <div class="bar">
        <bx-button size="sm" variant="primary" data-testid="fw-replace-yes" (pressed)="ask.decide(true)">{{ t().fuReplaceYes }}</bx-button>
        <bx-button size="sm" variant="secondary" data-testid="fw-replace-no" (pressed)="ask.decide(false)">{{ t().fuReplaceNo }}</bx-button>
      </div>
    }
    <p class="note" role="status" data-testid="fw-note">{{ note() }}</p>
    <div class="foot">
      <bx-button size="sm" data-testid="fw-here" [disabled]="shut() || !here()" (click)="openHere()"
        >{{ t().fwHere }}{{ here() ? ' · ' + here()!.name : '' }}</bx-button
      >
      <bx-file-button size="sm" data-testid="fw-upload" [multiple]="true" [disabled]="!canUploadHere()" (filesChosen)="chooseFiles($event)"
        >{{ t().fuUpload }}{{ canUploadHere() ? ' · ' + here()!.name : '' }}</bx-file-button
      >
    </div>
    <bx-menu
      data-testid="fw-menu"
      [label]="menuOf()"
      [items]="items()"
      [point]="point()"
      [open]="menu()"
      (openChange)="menuTurns($event)"
      (chosen)="choose($event)"
    />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--panel);
    }
    .tree {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: 8px;
    }
    .tree ::ng-deep [data-path$='/'] {
      color: var(--muted);
      background: none;
      cursor: default;
    }
    .tree ::ng-deep [data-path$='/'] bx-icon {
      visibility: hidden;
    }
    .tree ::ng-deep [data-drop-target='upload'] {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
      background: color-mix(in srgb, var(--accent) 14%, transparent);
    }
    .tree ::ng-deep [data-drop-target='readonly'] {
      outline: 2px dashed var(--warn);
      outline-offset: -2px;
    }
    .note {
      margin: 0;
      padding: 4px 8px;
      font-size: 12px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .drop-hint {
      border-inline-start: 3px solid var(--accent);
      color: var(--text);
    }
    .drop-hint.readonly {
      border-inline-start-color: var(--warn);
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 4px 8px;
    }
    .foot {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      padding: 4px 8px 8px;
    }
    .note:empty {
      padding: 0;
    }
  `,
})
export class FilesWindow {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly injector = inject(Injector);
  protected readonly t = this.language.t;
  protected readonly maxName = MAX_NAME;
  protected readonly maxRow = MAX_ROW;
  /** A file the owner picked, to be shown. */
  readonly open = output<FileAt>();
  /** A folder to open a terminal in. */
  readonly terminal = output<FileAt>();
  /** A SQLite file, to be opened in the Database window. */
  readonly database = output<FileAt>();
  /** No terminal opens now. */
  readonly shut = input(false);
  /** A file whose path goes into the terminal used last, as `TREE_FILE` says it. */
  readonly paste = output<string>();
  /** There is a terminal for it. */
  readonly pastes = input(false);
  readonly shown = input<FileAt | null>(null);
  /** F-174-T31: the folder opened last in this window, open again when it comes back. */
  readonly folder = input<FileAt | null>(null);
  readonly folderChange = output<FileAt | null>();
  /** The folder the owner was on last: the buttons and the menu are for it. */
  protected readonly here = signal<FolderTarget | null>(null);
  protected readonly uploading = signal(false);
  protected readonly canUploadHere = computed(() => !!this.here() && !this.here()!.readOnly && !this.uploading());
  protected readonly dragTarget = signal<FolderTarget | null>(null);
  protected readonly dragHint = computed(() => {
    const target = this.dragTarget();
    if (!target) return '';
    return (target.readOnly ? this.t().fuReadOnlyDrag : this.t().fuInto).replace('{name}', () => target.name);
  });
  protected readonly replace = signal<{ name: string; decide: (yes: boolean) => void } | null>(null);
  private markedRow: HTMLElement | null = null;
  private gone = false;
  protected readonly menu = signal(false);
  protected readonly menuOf = signal('');
  /** The file the menu is for, as `TREE_FILE` says it; none for a folder. */
  private readonly file = signal('');
  /** The same file when it can be opened as a database. */
  private readonly sqlite = signal<FileAt | null>(null);
  protected readonly items = computed(() => {
    const t = this.t();
    if (!this.file()) return [{ value: 'terminal', label: t.fwHere, disabled: this.shut() }];
    return [
      ...(this.sqlite() ? [{ value: 'database', label: t.fwOpenDatabase }] : []),
      { value: 'paste', label: t.fwPaste, disabled: !this.pastes() },
    ];
  });
  protected readonly point = signal<MenuPoint | null>(null);
  protected readonly expanded = signal<readonly string[]>([]);
  protected readonly note = signal('');
  private readonly places = signal<FilePlace[]>([]);
  /** What each opened folder holds, or the error that came instead, by its path in the tree. */
  private readonly listed = signal<Record<string, FileListing | { failed: unknown }>>({});

  /** Each file by its path in the tree: where it is on this Mac, or its whole path on another computer. */
  private readonly files = computed(
    () =>
      new Map(
        Object.entries(this.listed()).flatMap(([folder, read]) =>
          'failed' in read
            ? []
            : read.entries
                .filter((e) => e.kind === 'file')
                .map((e) => {
                  const path = `${folder}/${e.name}`;
                  const there = read.at && `${read.at === '/' ? '' : read.at}/${e.name}`;
                  return [path, JSON.stringify(there ? { path: there } : this.at(path))] as const;
                }),
        ),
      ),
  );
  protected readonly dragged = ({ path }: FileTreeEntry): FileTreeDrag | null => {
    const text = this.files().get(path);
    return text ? { type: TREE_FILE, text } : null;
  };

  protected readonly tree = computed<FileTreeEntry[]>(() => {
    const of = (group?: FilePlace['group']) =>
      this.places()
        .filter((p) => p.group === group)
        .map((p) => this.entry(top(p), p.id === 'home' ? this.t().tmHome : p.label));
    const under = (path: NonNullable<FilePlace['group']>, name: string): FileTreeEntry[] => {
      const children = of(path);
      return children.length ? [{ path, name, kind: 'folder', children }] : [];
    };
    return [...under(PROJECTS, this.t().fwProjects), ...of(), ...under(HOSTS, this.t().fwHosts)];
  });
  /** The file in the file window: with that closed, a press on the same file opens it again. */
  protected readonly picked = computed(() => {
    const file = this.shown();
    const place = this.places().find((p) => p.id === file?.place);
    return file && place ? `${top(place)}/${file.path}` : '';
  });
  /** The row the tree marks: the picked file's, or the one whose menu is open. */
  protected readonly marked = linkedSignal(() => this.picked());
  /** A file just marked, which opens unless it was for its menu. */
  private picking = '';

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.gone = true;
      this.replace()?.decide(false);
      this.clearDrag();
    });
    void this.start();
  }

  private async start(): Promise<void> {
    try {
      this.places.set(((await this.session.request('files')) as { places: FilePlace[] }).places);
      this.comeBack();
    } catch (e) {
      this.note.set(filesProblem(e, this.t(), this.t().fwTitle));
    }
  }

  /** Opens the way to the folder the window had; what is gone meanwhile says so in its line. */
  private comeBack(): void {
    const at = this.folder();
    const place = this.places().find((p) => p.id === at?.place);
    const way = place ? [top(place)] : [];
    for (const name of place && at?.path ? at.path.split('/') : []) way.push(`${way.at(-1)}/${name}`);
    this.expanded.set([PROJECTS, ...(place?.group === HOSTS ? [HOSTS] : []), ...way]);
    for (const path of way) void this.read(path);
  }

  /** The window's folder is the one opened last; closing it, or one around it, goes up to the folder it is in. */
  protected expand(next: readonly string[]): void {
    const before = this.expanded();
    this.expanded.set(next);
    const opened = next.find((p) => !before.includes(p));
    const closed = before.find((p) => !next.includes(p));
    if (opened) {
      const folder = this.folderAt(opened);
      if (folder) this.here.set(folder);
      this.folderChange.emit(this.at(opened) ?? null);
    } else if (closed) {
      const now = this.folder();
      const place = this.places().find((p) => p.id === now?.place);
      const path = place && now ? [top(place), now.path].filter(Boolean).join('/') : '';
      if (path === closed || path.startsWith(`${closed}/`))
        this.folderChange.emit(this.at(closed.slice(0, closed.lastIndexOf('/'))) ?? null);
    }
  }

  private entry(path: string, name: string): FileTreeEntry {
    const read = this.listed()[path];
    if (!read) return { path, name, kind: 'folder' };
    const entries = 'failed' in read ? [] : read.entries;
    const line = this.line(read, name);
    return {
      path,
      name,
      kind: 'folder',
      children: [
        ...entries.map((e) =>
          e.kind === 'folder'
            ? this.entry(`${path}/${e.name}`, e.name)
            : { path: `${path}/${e.name}`, name: this.row(e), kind: 'file' as const },
        ),
        // No file has a path that ends so.
        ...(line ? [{ path: `${path}/`, name: line, kind: 'file' as const }] : []),
      ],
    };
  }
  /** On another computer a file's size and day stand after its name, and a link says that it is one. */
  private row({ name, kind, size, day }: FileListing['entries'][number]): string {
    const short = truncateMiddle(name, MAX_NAME);
    if (kind === 'link') return `${short} · ${this.t().fwLinkRow}`;
    if (size === undefined || !day) return name;
    const lang = this.language.lang();
    return [short, bytes(size, lang), formatDate(day, lang).short].join(' · ');
  }
  protected readonly wide = computed(() => this.expanded().some((p) => p.startsWith(`${HOSTS}/`)));

  /** One quiet line in the folder: it is empty, was cut, or why it could not be read. */
  private line(read: FileListing | { failed: unknown }, name: string): string {
    const t = this.t();
    if ('failed' in read) {
      if (wordOf(read.failed, t)) return t.fwRowHost;
      return { 503: t.fwRowUnread, 504: t.fwRowSilent }[statusOf(read.failed)] ?? filesProblem(read.failed, t, name);
    }
    if (read.more) return t.fwMore.replace('{n}', String(read.entries.length));
    return read.entries.length ? '' : t.fwEmpty;
  }

  /** Where a path of the tree is on the base. */
  private at(path: string): FileAt | undefined {
    for (const p of this.places()) {
      if (path === top(p)) return { place: p.id, path: '' };
      if (path.startsWith(`${top(p)}/`)) return { place: p.id, path: path.slice(top(p).length + 1) };
    }
    return undefined;
  }

  protected async read(path: string): Promise<void> {
    const at = this.at(path);
    if (!at) return;
    this.note.set('');
    let read: FileListing | { failed: unknown };
    try {
      const body = JSON.stringify(at);
      read = (await this.session.request('files/list', { method: 'POST', body })) as FileListing;
    } catch (failed) {
      read = { failed };
      // How to allow it is too long for the line in the folder.
      if (statusOf(failed) === 503 || wordOf(failed, this.t()))
        this.note.set(filesProblem(failed, this.t(), hostOf(at.place) ? at : path.split('/').at(-1)!));
    }
    this.listed.update((all) => ({ ...all, [path]: read }));
  }

  /** Any folder row in the tree, with whether uploads into it are refused. */
  private dropFolderAt(path: string): FolderTarget | null {
    const at = this.at(path);
    const entry = this.entryAt(path);
    if (!at || entry?.kind !== 'folder') return null;
    const place = this.places().find((p) => p.id === at.place);
    return { ...at, pathInTree: path, name: entry.name, readOnly: !!hostOf(at.place) || !!place?.readOnly };
  }
  /** The folder at a path of the tree that a terminal can open in (not files, headings or SSH hosts). */
  private folderAt(path: string): FolderTarget | null {
    const folder = this.dropFolderAt(path);
    return folder && !hostOf(folder.place) ? folder : null;
  }
  /** The place of a file of the tree that is named as a SQLite file and is on this Mac. */
  private databaseAt(path: string): FileAt | null {
    const at = this.at(path);
    return at && !hostOf(at.place) && DATABASE_NAME.test(path) ? at : null;
  }
  private entryAt(path: string, entries: readonly FileTreeEntry[] = this.tree()): FileTreeEntry | undefined {
    const e = entries.find((x) => path === x.path || path.startsWith(`${x.path}/`));
    return e && e.path !== path ? this.entryAt(path, e.children ?? []) : e;
  }
  protected stand(event: Event): void {
    const path = (event.target as Element).closest<HTMLElement>('[data-path]')?.dataset.path;
    const folder = path === undefined ? null : this.folderAt(path);
    if (folder) this.here.set(folder);
  }
  protected showMenu({ path, point }: FileTreeMenuRequest): void {
    const folder = this.folderAt(path);
    const file = this.files().get(path);
    if (!folder && !file) return;
    if (folder) this.here.set(folder);
    this.picking = '';
    this.file.set(file ?? '');
    this.sqlite.set(file ? this.databaseAt(path) : null);
    this.menuOf.set(folder?.name ?? path.slice(path.lastIndexOf('/') + 1));
    this.point.set(point);
    this.menu.set(true);
  }
  protected choose(what: string): void {
    const sqlite = this.sqlite();
    if (what === 'paste') this.paste.emit(this.file());
    else if (what === 'database' && sqlite) this.database.emit(sqlite);
    else this.openHere();
  }
  protected openHere(): void {
    const here = this.here();
    if (here) this.terminal.emit({ place: here.place, path: here.path });
  }
  protected replaceAsk(name: string): string {
    return this.t().fuReplace.replace('{name}', () => name);
  }
  private markRow(row: HTMLElement | null, kind: 'upload' | 'readonly' | null): void {
    if (this.markedRow && this.markedRow !== row) this.markedRow.removeAttribute('data-drop-target');
    this.markedRow = kind ? row : null;
    if (row && kind) row.setAttribute('data-drop-target', kind);
    else row?.removeAttribute('data-drop-target');
  }
  private clearDrag(): void {
    this.dragTarget.set(null);
    this.markRow(null, null);
  }
  private rowFrom(event: DragEvent): { row: HTMLElement | null; target: FolderTarget | null } {
    const row = (event.target as Element | null)?.closest<HTMLElement>('[data-path]') ?? null;
    return { row, target: row?.dataset.path === undefined ? null : this.dropFolderAt(row.dataset.path) };
  }
  protected dragOver(event: DragEvent): void {
    if (!isExternalFileDrag(event.dataTransfer, TREE_FILE)) return;
    event.preventDefault();
    const { row, target } = this.rowFrom(event);
    if (!target) {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
      this.clearDrag();
      return;
    }
    if (event.dataTransfer) event.dataTransfer.dropEffect = target.readOnly ? 'none' : 'copy';
    this.dragTarget.set(target);
    this.markRow(row, target.readOnly ? 'readonly' : 'upload');
  }
  protected dragLeave(event: DragEvent): void {
    const to = event.relatedTarget as Node | null;
    if (!to || !(event.currentTarget as HTMLElement).contains(to)) this.clearDrag();
  }
  protected dropFiles(event: DragEvent): void {
    if (!isExternalFileDrag(event.dataTransfer, TREE_FILE)) return;
    event.preventDefault();
    const target = this.rowFrom(event).target ?? this.dragTarget();
    this.clearDrag();
    if (!target) return;
    if (target.readOnly) {
      this.note.set(this.t().fuReadOnlyDrag.replace('{name}', () => target.name));
      return;
    }
    const { files, folders } = droppedUploadFiles(event.dataTransfer);
    void this.uploadFiles(target, files, folders);
  }
  protected chooseFiles(files: File[]): void {
    const target = this.here();
    if (!target || target.readOnly || !files.length) return;
    void this.uploadFiles(target, files, false);
  }
  private async uploadFiles(target: UploadTarget, files: File[], hadFolders: boolean): Promise<void> {
    if (this.uploading()) {
      this.note.set(this.t().fuBusy);
      return;
    }
    if (!files.length) {
      if (hadFolders) this.note.set(this.t().fuFolderRefused);
      return;
    }
    this.uploading.set(true);
    try {
      await runFileUploads(this.session, target, files, hadFolders, {
        t: () => this.t(),
        gone: () => this.gone,
        note: (text) => this.note.set(text),
        askReplace: async (name) => {
          const yes = await new Promise<boolean>((decide) => this.replace.set({ name, decide }));
          this.replace.set(null);
          return yes;
        },
        refresh: async () => {
          if (!this.expanded().includes(target.pathInTree)) this.expanded.update((all) => [...all, target.pathInTree]);
          await this.read(target.pathInTree);
        },
      });
    } finally {
      this.uploading.set(false);
      this.replace.set(null);
    }
  }
  /** Once the menu is closed a press on the same row must count again. */
  protected menuTurns(open: boolean): void {
    this.menu.set(open);
    if (!open) this.marked.set(this.picked());
  }
  protected pick(path: string): void {
    this.marked.set(path);
    const at = this.at(path);
    // Asking for a row's menu selects it first, a folder's too.
    if (!at?.path || path.endsWith('/') || this.entryAt(path)?.kind === 'folder') return;
    if (path === this.picked()) return;
    this.picking = path;
    queueMicrotask(() => {
      if (this.picking !== path) return;
      this.open.emit(at);
      // F-174-T15: unsaved text can keep the file before it; the tree then marks that one, and this can be pressed again.
      afterNextRender(() => this.marked.set(this.picked()), { injector: this.injector });
    });
  }
}

const STEPS = [
  [1024 * 1024, 'megabyte'],
  [1024, 'kilobyte'],
  [1, 'byte'],
] as const;
function bytes(size: number, language: string): string {
  const [one, unit] = STEPS.find(([n]) => size >= n) ?? STEPS[2];
  const digits = { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 } as const;
  return new Intl.NumberFormat(language, digits).format(size / one);
}

/** 0 without an answer. A full queue says so in its own words, whatever its status. */
const statusOf = (e: unknown): number => (e instanceof RequestError ? (e.waits ? -1 : e.status) : 0);

/** Why another computer did not show it, by the base's own word for it. */
function wordOf(e: unknown, t: ReturnType<Language['t']>): string | undefined {
  const words: Record<string, string> = {
    'link': t.fwLink,
    'listing': t.fwListing,
    'host-key': t.fwHostKey,
    'host-sign-in': t.fwHostSignIn,
    'host-unread': t.fwHostUnread,
    'host-silent': t.fwHostSilent,
  };
  return e instanceof RequestError ? words[e.code ?? ''] : undefined;
}

/** Why a folder or file is not shown, in the owner's words; `at` is where it is, or what to call it. */
export function filesProblem(e: unknown, t: ReturnType<Language['t']>, at: FileAt | string): string {
  const host = typeof at === 'string' ? undefined : hostOf(at.place);
  const about = typeof at === 'string' ? at : at.path.split('/').at(-1) || host || at.place;
  const code = e instanceof RequestError ? e.code : undefined;
  const name = host && ['host-key', 'host-sign-in', 'host-silent'].includes(code ?? '') ? host : about;
  const why =
    wordOf(e, t) ??
    { 0: t.tmOffline, 403: t.fwNotShown, 404: t.fwGone, 503: t.fwUnread, 504: t.fwSilent }[statusOf(e)] ??
    (e as Error).message;
  return why.replace('{name}', () => name);
}
