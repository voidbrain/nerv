import { Component, computed, inject, input, output, signal } from '@angular/core';
import { BxFileTree, truncateMiddle, type FileTreeEntry } from '@voidbrain/bricks/components';
import type { FileListing, FilePlace } from '../../src/files-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/** A file or folder as the base finds it: a place of the tree's top and the way from there. */
export interface FileAt {
  place: string;
  path: string;
}

/** The headings over the repositories and the other computers; their names are in the page's language. */
const PROJECTS = 'projects';
const HOSTS = 'hosts';
const top = (p: FilePlace): string => (p.group ? `${p.group}/${p.label}` : p.label);

/** F-174-T26: the label of the saved SSH host a place is on; undefined on this Mac. */
export const hostOf = (place: string): string | undefined => (place.startsWith('ssh:') ? place.slice(4) : undefined);
/** What a dragged row of another computer carries: the file's whole path there. */
export const REMOTE_PATH = 'application/x-nerv-remote-path';
/** A name as the tree cuts it, with what stands after it. */
const MAX_NAME = 32;
const MAX_ROW = 72;

/**
 * F-174-T13: the tree of the Files window, read from the base folder by folder as the owner opens them. What may be shown
 * the base decides (src/files.ts); this only draws what it gets.
 */
@Component({
  selector: 'nerv-files-window',
  imports: [BxFileTree],
  template: `
    <div class="tree" (pointerdown)="grab($event)" (dragstart)="drag($event)">
      <bx-file-tree
        data-testid="fw-tree"
        [label]="t().fwTitle"
        [entries]="tree()"
        [maxName]="wide() ? maxRow : maxName"
        [expanded]="expanded()"
        (expandedChange)="expand($event)"
        [selected]="picked()"
        (selectedChange)="pick($event)"
        (opened)="read($event)"
      />
    </div>
    <p class="note" role="status" data-testid="fw-note">{{ note() }}</p>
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
    .note {
      margin: 0;
      padding: 4px 8px;
      font-size: 12px;
      color: var(--muted);
    }
    .note:empty {
      padding: 0;
    }
  `,
})
export class FilesWindow {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly maxName = MAX_NAME;
  protected readonly maxRow = MAX_ROW;
  /** A file the owner picked, to be shown. */
  readonly open = output<FileAt>();
  readonly shown = input<FileAt | null>(null);
  /** F-174-T31: the folder opened last in this window, open again when it comes back. */
  readonly folder = input<FileAt | null>(null);
  readonly folderChange = output<FileAt | null>();
  protected readonly expanded = signal<readonly string[]>([]);
  protected readonly note = signal('');
  private readonly places = signal<FilePlace[]>([]);
  /** What each opened folder holds, or the error that came instead, by its path in the tree. */
  private readonly listed = signal<Record<string, FileListing | { failed: unknown }>>({});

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

  constructor() {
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
    if (opened) this.folderChange.emit(this.at(opened) ?? null);
    else if (closed) {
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
    const date = new Intl.DateTimeFormat(this.language.lang(), { dateStyle: 'medium', timeZone: 'UTC' });
    return [short, bytes(size, this.language.lang()), date.format(new Date(day))].join(' · ');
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

  protected pick(path: string): void {
    const at = this.at(path);
    if (!at?.path || path.endsWith('/')) return;
    this.open.emit(at);
  }

  /** The file of another computer whose row an event is on, with its whole path there. */
  private there(event: Event): { row: HTMLElement; path: string } | undefined {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-path]') : null;
    const path = row?.dataset['path'] ?? '';
    const cut = path.lastIndexOf('/');
    const read = this.listed()[path.slice(0, cut)];
    const name = path.slice(cut + 1);
    if (!row || !read || 'failed' in read || !read.at) return undefined;
    if (!read.entries.some((e) => e.name === name && e.kind === 'file')) return undefined;
    return { row, path: `${read.at === '/' ? '' : read.at}/${name}` };
  }
  protected grab(event: Event): void {
    const at = this.there(event);
    if (at) at.row.draggable = true;
  }
  /** A terminal it is dropped on pastes its path. */
  protected drag(event: DragEvent): void {
    const at = this.there(event);
    if (!at || !event.dataTransfer) return;
    event.dataTransfer.setData(REMOTE_PATH, at.path);
    event.dataTransfer.effectAllowed = 'copy';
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
