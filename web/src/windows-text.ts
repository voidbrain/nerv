import { signal } from '@angular/core';
import { windowHoldsText } from './own-window.ts';
import type { HoldsText } from './unsaved-text.ts';

/** The unsaved text in the windows of the Coding page: in its file windows, the Git and the Database window. */
export class WindowsText {
  private readonly editors: () => readonly (HoldsText & { window(): string })[];
  /** The query typed in the Database window, while the page is open. */
  readonly sql = signal('');
  /** The commit message typed in the Git window, while the page is open; it belongs to one project. */
  readonly commitMessage = signal('');

  constructor(editors: () => readonly (HoldsText & { window(): string })[]) {
    this.editors = editors;
  }

  /** F-174-T15: does `then` once no unsaved text would go with the file in this window. */
  leaves(id: string, then: () => void): void {
    const editor = this.editors().find((f) => f.window() === id);
    if (editor) editor.leave(then);
    else then();
  }
  holds(id: string): boolean {
    const fileUnsaved = this.editors().some((f) => f.window() === id && f.unsaved());
    return windowHoldsText(id, { fileUnsaved, commitMessage: this.commitMessage(), sql: this.sql() });
  }
}
