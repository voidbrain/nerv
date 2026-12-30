import { inject, Injectable } from '@angular/core';
import type { FileLinked, LinkTarget } from '../../src/files-view.ts';
import { filesProblem, type FileAt } from './files-window.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';

/** B-647-T06: opens an address of a terminal or of a page: a web one in a new tab, a file or folder in its window. */
@Injectable({ providedIn: 'root' })
export class LinkFollow {
  private readonly session = inject(Session);
  private readonly t = inject(Language).t;
  private readonly opener = inject(TerminalOpener);

  /** Only http and https, whatever the caller took it for: another kind could run something. */
  web(address: string): string {
    if (!/^https?:\/\//i.test(address)) return this.t().tmLinkKind.replace('{name}', () => address);
    window.open(address, '_blank', 'noopener,noreferrer');
    return '';
  }

  /** Where the first of `targets` is: the base decides. Else why it does not open, in words. */
  async find(targets: readonly LinkTarget[], name: string, from?: FileAt): Promise<FileLinked | string> {
    try {
      const body = JSON.stringify({ targets, ...(from && { from }) });
      return (await this.session.request('files/find', { method: 'POST', body })) as FileLinked;
    } catch (e) {
      const t = this.t();
      const code = e instanceof RequestError ? e.code : '';
      const why = code === 'not-shown' ? t.tmLinkClosed : code === 'gone' ? t.tmLinkGone : '';
      return why ? why.replace('{name}', () => name) : filesProblem(e, t, name);
    }
  }

  /** Shows what was found in the window for it. */
  show(at: FileLinked): void {
    const { place, path } = at;
    this.opener.file.set(
      at.kind === 'folder' ? { place, path, line: null, folder: true } : { place, path, line: at.line ?? null },
    );
  }
}
