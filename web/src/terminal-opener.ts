import { Injectable, signal } from '@angular/core';
import type { FolderUse } from '../../src/folder-order.ts';

/** F-174-T12: between the coding jobs and the terminals on the same page, which loads the terminals on its own. */
@Injectable({ providedIn: 'root' })
export class TerminalOpener {
  /** The folders in which one more terminal can open now. */
  readonly folders = signal<ReadonlySet<string>>(new Set());
  /** The jobs shown and their states: when they change, the folders are read again. */
  readonly jobs = signal('');
  /** F-174-T92: the folders of the jobs that run. */
  readonly working = signal<readonly string[]>([]);
  /** F-174-T92: for the order of every folder list on the page, and which folders are main checkouts. */
  readonly use = signal<FolderUse>({ open: [], working: [], recent: [], done: [] });
  readonly mains = signal<ReadonlySet<string>>(new Set());
  /** A folder asked for, until the terminals take it. */
  readonly asked = signal('');
  /** F-216-T15: whether the terminals panel is mounted on this page to host a read-only file window. */
  readonly mounted = signal(false);
  /** F-174-T39: the terminal that was pasted into, until its window is shown. */
  readonly show = signal('');
  /**
   * F-216-T15: a file asked to open in the file viewer (F-174-T13), until the terminals take it; B-647-T06: or a folder,
   * in a Files window.
   */
  readonly file = signal<{ place: string; path: string; line: number | null; folder?: true } | null>(null);
}
