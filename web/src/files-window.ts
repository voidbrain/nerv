import { Component, computed, inject, input, output, signal } from '@angular/core';
import { BxButton, BxFileTree, BxMenu, type FileTreeEntry, type MenuPoint } from '@voidbrain/bricks/components';
import type { FileListing, FilePlace } from '../../src/files-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/** A file or folder as the base finds it: a place of the tree's top and the way from there. */
export interface FileAt {
  place: string;
  path: string;
}

/** F-174-T66: what a file dragged out of the tree carries: its `FileAt`, which the base checks again. */
export const TREE_FILE = 'application/x-nerv-file';

/** The heading over the repositories; its name is in the page's language. */
const PROJECTS = 'projects';
const top = (p: FilePlace): string => (p.group ? `${PROJECTS}/${p.label}` : p.label);

/**
 * F-174-T13: the tree of the Files window, read from the base folder by folder as the owner opens them. What may be shown
 * the base decides (src/files.ts); this only draws what it gets. F-174-T66: a terminal opens in a folder from the button
 * under the tree or from the folder's menu, and a file can be dragged onto a terminal. Bricks' rows say their path and
 * drag nothing, so the box around them is what is dragged, for the row the pointer took.
 */
@Component({
  selector: 'nerv-files-window',
  imports: [BxButton, BxFileTree, BxMenu],
  template: `
    <div
      class="tree"
      draggable="true"
      (pointerdown)="held = row($event)"
      (dragstart)="drag($event)"
      (focusin)="stand(row($event))"
      (contextmenu)="rightClick($event)"
      (keydown)="menuKey($event)"
    >
      <bx-file-tree
        data-testid="fw-tree"
        [label]="t().fwTitle"
        [entries]="tree()"
        [(expanded)]="expanded"
        [selected]="picked()"
        (selectedChange)="pick($event)"
        (opened)="read($event)"
      />
    </div>
    <p class="note" role="status" data-testid="fw-note">{{ note() }}</p>
    <div class="foot">
      <bx-button size="sm" data-testid="fw-here" [disabled]="shut() || !here()" (click)="openHere()"
        >{{ t().fwHere }}{{ here() ? ' · ' + here()!.name : '' }}</bx-button
      >
    </div>
    <bx-menu
      data-testid="fw-menu"
      [label]="here()?.name ?? ''"
      [items]="[{ value: 'terminal', label: t().fwHere, disabled: shut() }]"
      [point]="point()"
      [(open)]="menu"
      (chosen)="openHere()"
    />
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--panel);
      --bx-listbox-active: var(--accent);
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
    .foot {
      padding: 4px 8px 8px;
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
  /** A folder to open a terminal in. */
  readonly terminal = output<FileAt>();
  /** No terminal opens now. */
  readonly shut = input(false);
  readonly shown = input<FileAt | null>(null);
  /** The folder the owner was on last: the button and the menu are for it. */
  protected readonly here = signal<(FileAt & { name: string }) | null>(null);
  protected readonly menu = signal(false);
  protected readonly point = signal<MenuPoint | null>(null);
  protected held: HTMLElement | null = null;
  protected readonly expanded = signal<readonly string[]>([]);
  protected readonly note = signal('');
  private readonly places = signal<FilePlace[]>([]);
  /** What each opened folder holds, or the error that came instead, by its path in the tree. */
  private readonly listed = signal<Record<string, FileListing | { failed: unknown }>>({});

  protected readonly tree = computed<FileTreeEntry[]>(() => {
    const [projects, rest] = [true, false].map((grouped) =>
      this.places()
        .filter((p) => !!p.group === grouped)
        .map((p) => this.folder(top(p), p.id === 'home' ? this.t().tmHome : p.label)),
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
      this.expanded.set([PROJECTS]);
    } catch (e) {
      this.note.set(filesProblem(e, this.t(), this.t().fwTitle));
    }
  }

  private folder(path: string, name: string): FileTreeEntry {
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
            ? this.folder(`${path}/${e.name}`, e.name)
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

  protected row(event: Event): HTMLElement | null {
    return (event.target as Element).closest<HTMLElement>('[data-path]');
  }
  /** Only a folder says whether it is open; the heading over the repositories is no place. */
  protected stand(row: HTMLElement | null): boolean {
    const at = row?.hasAttribute('aria-expanded') && this.at(row.dataset.path!);
    if (at) this.here.set({ ...at, name: row!.querySelector('.bx-sr-only')?.textContent ?? '' });
    return !!at;
  }
  private showMenu(event: Event, point: MenuPoint): void {
    if (!this.stand(this.row(event))) return;
    event.preventDefault();
    this.point.set(point);
    this.menu.set(true);
  }
  protected rightClick(event: MouseEvent): void {
    this.showMenu(event, { x: event.clientX, y: event.clientY });
  }
  protected menuKey(event: KeyboardEvent): void {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
    const box = this.row(event)?.getBoundingClientRect();
    if (box) this.showMenu(event, { x: box.left + 24, y: box.bottom });
  }
  protected openHere(): void {
    const here = this.here();
    if (here) this.terminal.emit({ place: here.place, path: here.path });
  }
  protected drag(event: DragEvent): void {
    const path = this.held?.dataset.path ?? '';
    const at = this.held?.hasAttribute('aria-expanded') || path.endsWith('/') ? undefined : this.at(path);
    if (!at?.path || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.setData(TREE_FILE, JSON.stringify(at));
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setDragImage(this.held!, 0, 0);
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
