import { Injectable, signal } from '@angular/core';

/** F-174-T12: between the coding jobs and the terminals on the same page, which loads the terminals on its own. */
@Injectable({ providedIn: 'root' })
export class TerminalOpener {
  /** The folders in which one more terminal can open now. */
  readonly folders = signal<ReadonlySet<string>>(new Set());
  /** The jobs shown and their states: when they change, the folders are read again. */
  readonly jobs = signal('');
  /** A folder asked for, until the terminals take it. */
  readonly asked = signal('');
  /** F-216-T15: whether the terminals panel is mounted on this page to host a read-only file window. */
  readonly mounted = signal(false);
  /** F-216-T15: a file asked to open in the read-only viewer (F-174-T13), until the terminals take it. */
  readonly file = signal<{ place: string; path: string } | null>(null);
}
