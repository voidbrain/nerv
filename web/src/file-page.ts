import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { DomSanitizer, type SafeResourceUrl } from '@angular/platform-browser';
import { BxButton, BxDocumentView } from '@voidbrain/bricks/components';
import { isHtml, isPicture, shownName, type FilePicture } from '../../src/files-view.ts';
import { renderMarkdown } from '../../src/markdown.ts';
import { hostOf } from '../../src/terminal-windows.ts';
import { filesProblem, type FileAt } from './files-window.ts';
import { Language } from './language.ts';
import { LinkFollow } from './link-follow.ts';
import { Session } from './session.ts';

/** The frame's one address is asked for again no more often than this. */
const AGAIN_MS = 2000;

/**
 * B-647-T06: a file shown as what it is: Markdown as a page (the renderer of the step panel), a picture, and an HTML file
 * in a frame of its own. That one may do nothing here: the frame runs no script and has no origin of NERV's, and the base
 * takes out what would reach the network and where its links lead (src/file-page.ts).
 */
@Component({
  selector: 'nerv-file-page',
  imports: [BxButton, BxDocumentView],
  template: `
    @if (said()) {
      <p role="status" data-testid="fv-note">{{ said() }}</p>
    }
    @if (finder(); as select) {
      <p><bx-button size="sm" data-testid="fv-finder" (click)="reveal(select)">{{ t().tmFinder }}</bx-button></p>
    }
    @if (kind() === 'html') {
      <p data-testid="fp-apart">{{ asText() ? t().fpAsText : t().fpApart }}</p>
    }
    @if (kind() === 'markdown' || frame() || picture()) {
      <bx-document-view
        data-testid="fp-page"
        [label]="path()"
        [html]="html()"
        [picture]="picture()"
        [page]="frame()"
        (linkPressed)="follow($event)"
        (pageLoaded)="loaded()"
      />
    }
  `,
  styles: `
    :host {
      flex: 1;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    p {
      margin: 4px 8px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    bx-document-view {
      flex: 1;
    }
    /* On a phone the window is as high as what is in it, and a frame has no height of its own. */
    @container terminals (max-width: 719.98px) {
      bx-document-view {
        flex: none;
        block-size: 60svh;
      }
    }
  `,
})
export class FilePage {
  readonly place = input.required<string>();
  readonly path = input.required<string>();
  readonly text = input('');
  /** A file that a link in this one leads to. */
  readonly open = output<FileAt & { line: number | null }>();

  protected readonly t = inject(Language).t;
  private readonly session = inject(Session);
  private readonly to = inject(LinkFollow);
  private readonly sanitizer = inject(DomSanitizer);
  protected readonly kind = computed(() =>
    isPicture(this.path()) ? 'picture' : isHtml(this.path()) ? 'html' : 'markdown',
  );
  protected readonly html = computed(() => (this.kind() === 'markdown' ? renderMarkdown(this.text()) : ''));
  protected readonly frame = signal<SafeResourceUrl | null>(null);
  /** The base could not let the page out as one. */
  protected readonly asText = signal(false);
  protected readonly picture = signal('');
  protected readonly said = signal('');
  /** B-655: selects a linked file in Finder, when NERV does not show it and this is the Mac it lies on. */
  protected readonly finder = signal<(() => Promise<string>) | undefined>(undefined);
  /** Goes up with each file, so that an answer about the one before is not taken for this one's. */
  private turn = 0;
  private asked = 0;
  private fresh = false;

  constructor() {
    effect((clean) => {
      const kind = this.kind();
      this.place();
      this.text();
      clean(() => this.turn++);
      untracked(() => {
        this.said.set('');
        this.finder.set(undefined);
        this.frame.set(null);
        this.asText.set(false);
        this.picture.set('');
        if (kind === 'html') void this.frames();
        if (kind === 'picture') void this.draws();
      });
    });
  }

  private async ask<T>(what: 'page' | 'picture', then: (answer: T) => void): Promise<void> {
    const { turn } = this;
    const at = { place: this.place(), path: this.path() };
    try {
      const answer = (await this.session.request(`files/${what}`, { method: 'POST', body: JSON.stringify(at) })) as T;
      if (turn === this.turn) then(answer);
    } catch (e) {
      if (turn === this.turn) this.said.set(filesProblem(e, this.t(), at));
    }
  }

  private frames(): Promise<void> {
    this.asked = Date.now();
    return this.ask<{ ticket: string; asText?: boolean }>('page', ({ ticket, asText }) => {
      this.fresh = true;
      this.asText.set(!!asText);
      // NERV's own address and nothing of the file in it.
      const url = `/api/files/page?ticket=${encodeURIComponent(ticket)}`;
      this.frame.set(this.sanitizer.bypassSecurityTrustResourceUrl(url));
    });
  }
  /** The browser loads a frame again when its window is moved in the page, and its address opens once. */
  protected loaded(): void {
    if (!this.fresh && Date.now() - this.asked > AGAIN_MS) void this.frames();
    this.fresh = false;
  }

  private draws(): Promise<void> {
    return this.ask<FilePicture>('picture', (p) => {
      if ('data' in p) this.picture.set(`data:${p.type};base64,${p.data}`);
      else this.said.set(p.missing === 'large' ? this.t().fpLargePicture : this.t().fpNoPicture);
    });
  }

  /** A link of the page: a web address, or a file beside this one. */
  protected async follow(href: string): Promise<void> {
    this.said.set('');
    this.finder.set(undefined);
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return this.said.set(this.to.web(href));
    const [path = '', part = ''] = href.split('#');
    if (hostOf(this.place())) return this.said.set(this.t().tmLinkThere.replace('{name}', () => shownName(path)));
    const line = /^L(\d+)/.exec(part)?.[1];
    const from = { place: this.place(), path: this.path() };
    const found = await this.to.find([{ target: decoded(path), ...(line && { line: Number(line) }) }], path, from);
    if ('why' in found) {
      this.said.set(found.why);
      this.finder.set(found.finder);
    } else if (found.kind === 'folder') this.to.show(found);
    else this.open.emit({ place: found.place, path: found.path, line: found.line ?? null });
  }

  /** The button stays, so the keyboard keeps its place; a path pressed meanwhile has the last word. */
  protected async reveal(select: () => Promise<string>): Promise<void> {
    const said = await select();
    if (this.finder() === select) this.said.set(said);
  }
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
