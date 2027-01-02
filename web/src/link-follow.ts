import { inject, Injectable } from '@angular/core';
import { truncateMiddle } from '@voidbrain/bricks/components';
import { shownName, type FileLinked, type LinkTarget } from '../../src/files-view.ts';
import { filesProblem, type FileAt } from './files-window.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';

const MAX_NAME = 64;
const WEB = /^https?:\/\//i;

/** An address for a list: shortened in the middle, but where a web one leads always stands there in full. */
export function linkName(address: string): string {
  const url = WEB.test(address) ? URL.parse(address) : null;
  if (!url) return truncateMiddle(shownName(address), MAX_NAME);
  const { origin, href, host } = url;
  const rest = url.username || url.password ? url.pathname : href.slice(href.indexOf(host) + host.length);
  return origin + truncateMiddle(rest, Math.max(16, MAX_NAME - origin.length));
}

/** Why a path does not open; `finder` selects it in Finder on this Mac and answers what to say (B-655). */
export interface NotOpened {
  why: string;
  finder?: () => Promise<string>;
}

/** B-647-T06: opens an address of a terminal or of a page: a web one in a new tab, a file or folder in its window. */
@Injectable({ providedIn: 'root' })
export class LinkFollow {
  private readonly session = inject(Session);
  private readonly t = inject(Language).t;
  private readonly opener = inject(TerminalOpener);

  /**
   * Only http and https, whatever the caller took it for: another kind could run something. Nor one with a name before
   * its host, which is there to pass for the host.
   */
  web(address: string): string {
    const url = WEB.test(address) ? URL.parse(address) : null;
    if (!url || url.username || url.password) return this.t().tmLinkKind.replace('{name}', () => linkName(address));
    window.open(url.href, '_blank', 'noopener,noreferrer');
    return '';
  }

  /** Where the first of `targets` is: the base decides. Else why it does not open. */
  async find(targets: readonly LinkTarget[], name: string, from?: FileAt): Promise<FileLinked | NotOpened> {
    const body = JSON.stringify({ targets, ...(from && { from }) });
    try {
      return (await this.session.request('files/find', { method: 'POST', body })) as FileLinked;
    } catch (e) {
      const t = this.t();
      const code = e instanceof RequestError ? e.code : '';
      const why = code === 'not-shown' ? t.tmLinkClosed : code === 'gone' ? t.tmLinkGone : '';
      const offered = e instanceof RequestError && e.inPlace.finder;
      return {
        why: why ? why.replace('{name}', () => shownName(name)) : filesProblem(e, t, name),
        ...(offered && { finder: () => this.select(body, name) }),
      };
    }
  }

  private async select(body: string, name: string): Promise<string> {
    try {
      await this.session.request('files/finder', { method: 'POST', body });
      return this.t().tmFinderAsked.replace('{name}', () => shownName(name));
    } catch (e) {
      const failed = e instanceof RequestError && e.code === 'finder';
      return failed ? this.t().tmFinderFailed : filesProblem(e, this.t(), name);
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
