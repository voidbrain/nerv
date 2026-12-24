import { Component, computed, inject, output, signal } from '@angular/core';
import { BxFileTree, type FileTreeEntry } from '@voidbrain/bricks/components';
import type { FileListing, FilePlace } from '../../src/files-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/** A file or folder as the base finds it: a place of the tree's top and the way from there. */
export interface FileAt {
  place: string;
  path: string;
}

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
        [(expanded)]="expanded"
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
      --bx-accent-soft: color-mix(in srgb, var(--accent) 18%, transparent);
    }
    .tree {
      flex: 1;
      min-height: 0;
      overflow: auto;
      padding: 8px;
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
  protected readonly expanded = signal<readonly string[]>([]);
  protected readonly picked = signal('');
  protected readonly note = signal('');
  private readonly places = signal<FilePlace[]>([]);
  /** What each opened folder holds, by its path in the tree. */
  private readonly listed = signal<Record<string, FileListing['entries']>>({});

  protected readonly tree = computed<FileTreeEntry[]>(() => {
    const top = (p: FilePlace, under = ''): FileTreeEntry => this.folder(under + p.label, p.label);
    const projects = this.places().filter((p) => p.group === 'projects');
    const heading = this.t().fwProjects;
    return [
      ...(projects.length
        ? [{ path: heading, name: heading, kind: 'folder' as const, children: projects.map((p) => top(p, `${heading}/`)) }]
        : []),
      ...this.places()
        .filter((p) => !p.group)
        .map((p) => top(p)),
    ];
  });

  constructor() {
    void this.start();
  }

  private async start(): Promise<void> {
    try {
      this.places.set(((await this.session.request('files')) as { places: FilePlace[] }).places);
      this.expanded.set([this.t().fwProjects]);
    } catch (e) {
      this.failed(e, '');
    }
  }

  private folder(path: string, name: string): FileTreeEntry {
    const children = this.listed()[path]?.map((e) =>
      e.kind === 'folder'
        ? this.folder(`${path}/${e.name}`, e.name)
        : { path: `${path}/${e.name}`, name: e.name, kind: 'file' as const },
    );
    return { path, name, kind: 'folder', children: children ?? [] };
  }

  /** Where a path of the tree is on the base. */
  private at(path: string): FileAt | undefined {
    const heading = `${this.t().fwProjects}/`;
    for (const p of this.places()) {
      const top = p.group ? heading + p.label : p.label;
      if (path === top) return { place: p.id, path: '' };
      if (path.startsWith(`${top}/`)) return { place: p.id, path: path.slice(top.length + 1) };
    }
    return undefined;
  }

  protected async read(path: string): Promise<void> {
    const at = this.at(path);
    if (!at) return;
    this.note.set('');
    try {
      const { entries, more } = (await this.session.request('files/list', {
        method: 'POST',
        body: JSON.stringify(at),
      })) as FileListing;
      this.listed.update((all) => ({ ...all, [path]: entries }));
      const name = path.split('/').at(-1)!;
      if (more) this.note.set(this.t().fwMore.replace('{n}', String(entries.length)).replace('{folder}', () => name));
      else if (!entries.length) this.note.set(this.t().fwEmpty.replace('{folder}', () => name));
    } catch (e) {
      this.failed(e, path);
      // Pressed again it is read again.
      this.expanded.update((all) => all.filter((x) => x !== path));
    }
  }

  protected pick(path: string): void {
    const at = this.at(path);
    if (!at || !at.path) return;
    this.picked.set(path);
    this.open.emit(at);
  }

  private failed(e: unknown, path: string): void {
    this.note.set(filesProblem(e, this.t(), path.split('/').at(-1)!));
  }
}

/** Why a folder or file is not shown, in the owner's words. */
export function filesProblem(e: unknown, t: ReturnType<Language['t']>, name: string): string {
  const status = e instanceof RequestError ? e.status : 0;
  const why = { 0: t.tmOffline, 403: t.fwNotShown, 404: t.fwGone, 503: t.fwUnread }[status] ?? (e as Error).message;
  return why.replace('{name}', () => name);
}
