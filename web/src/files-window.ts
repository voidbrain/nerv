import { Component, computed, inject, input, output, signal } from '@angular/core';
import { BxFileTree, type FileTreeEntry } from '@voidbrain/bricks/components';
import type { FileListing, FilePlace } from '../../src/files-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/** A file or folder as the base finds it: a place of the tree's top and the way from there. */
export interface FileAt {
  place: string;
  path: string;
}

/** The heading over the repositories; its name is in the page's language. */
const PROJECTS = 'projects';
const top = (p: FilePlace): string => (p.group ? `${PROJECTS}/${p.label}` : p.label);

/**
 * F-174-T13: the tree of the Files window, read from the base folder by folder as the owner opens them. What may be shown
 * the base decides (src/files.ts); this only draws what it gets.
 */
@Component({
  selector: 'nerv-files-window',
  imports: [BxFileTree],
  template: `
    <div class="tree">
      <bx-file-tree
        data-testid="fw-tree"
        [label]="t().fwTitle"
        [entries]="tree()"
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
  protected readonly t = inject(Language).t;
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
    const [projects, rest] = [true, false].map((grouped) =>
      this.places()
        .filter((p) => !!p.group === grouped)
        .map((p) => this.entry(top(p), p.id === 'home' ? this.t().tmHome : p.label)),
    ) as [FileTreeEntry[], FileTreeEntry[]];
    const heading = { path: PROJECTS, name: this.t().fwProjects, kind: 'folder' as const, children: projects };
    return [...(projects.length ? [heading] : []), ...rest];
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
    this.expanded.set([PROJECTS, ...way]);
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
            : { path: `${path}/${e.name}`, name: e.name, kind: 'file' as const },
        ),
        // No file has a path that ends so.
        ...(line ? [{ path: `${path}/`, name: line, kind: 'file' as const }] : []),
      ],
    };
  }
  /** One quiet line in the folder: it is empty, was cut, or why it could not be read. */
  private line(read: FileListing | { failed: unknown }, name: string): string {
    const t = this.t();
    if ('failed' in read) {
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
      if (statusOf(failed) === 503) this.note.set(filesProblem(failed, this.t(), path.split('/').at(-1)!));
    }
    this.listed.update((all) => ({ ...all, [path]: read }));
  }

  protected pick(path: string): void {
    const at = this.at(path);
    if (!at?.path || path.endsWith('/')) return;
    this.open.emit(at);
  }
}

/** 0 without an answer. A full queue says so in its own words, whatever its status. */
const statusOf = (e: unknown): number => (e instanceof RequestError ? (e.waits ? -1 : e.status) : 0);

/** Why a folder or file is not shown, in the owner's words. */
export function filesProblem(e: unknown, t: ReturnType<Language['t']>, name: string): string {
  const why =
    { 0: t.tmOffline, 403: t.fwNotShown, 404: t.fwGone, 503: t.fwUnread, 504: t.fwSilent }[statusOf(e)] ??
    (e as Error).message;
  return why.replace('{name}', () => name);
}
