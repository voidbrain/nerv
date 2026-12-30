import { Component, computed, inject, input, signal } from '@angular/core';
import { BxButton, BxMenu } from '@voidbrain/bricks/components';
import type { TerminalLink } from '@voidbrain/bricks/terminal';
import { shownName } from '../../src/files-view.ts';
import { Language } from './language.ts';
import { LinkFollow, linkName } from './link-follow.ts';

/**
 * B-647-T06: opens the paths and web addresses of a terminal: the one pressed on the screen (`follow`), or one picked
 * from this list of those on the screen, for the keyboard and for a phone, which has no Cmd key.
 */
@Component({
  selector: 'nerv-terminal-links',
  imports: [BxButton, BxMenu],
  template: `
    <span role="status" data-testid="tm-link">{{ said() }}</span>
    <div #at><bx-button size="sm" variant="ghost" data-testid="tm-links" (click)="list()">{{ t().tmLinks }}</bx-button></div>
    <bx-menu
      data-testid="tm-links-menu"
      [label]="t().tmLinksShown"
      [items]="items()"
      [anchor]="at"
      [(open)]="open"
      (chosen)="follow(links()[+$event]!)"
    />
  `,
  styles: `
    :host {
      display: flex;
      flex: 1;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    span {
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
    }
  `,
})
export class TerminalLinks {
  /** The terminal is on another computer: its paths are not this Mac's. */
  readonly remote = input(false);
  /** Those on the screen now. */
  readonly shown = input.required<() => readonly TerminalLink[]>();
  protected readonly t = inject(Language).t;
  private readonly to = inject(LinkFollow);
  protected readonly open = signal(false);
  protected readonly links = signal<readonly TerminalLink[]>([]);
  protected readonly items = computed(() =>
    this.links().map(({ text }, i) => ({ value: String(i), label: linkName(text) })),
  );
  /** Why the last one did not open. */
  protected readonly said = signal('');

  protected list(): void {
    this.links.set(this.shown()());
    this.open.set(this.links().length > 0);
    this.said.set(this.open() ? '' : this.t().tmLinksNone);
  }

  async follow({ kind, text, targets }: TerminalLink): Promise<void> {
    this.said.set('');
    if (kind !== 'file') return this.said.set(this.to.web(targets[0]!.target));
    if (this.remote()) return this.said.set(this.t().tmLinkThere.replace('{name}', () => shownName(text)));
    const found = await this.to.find(targets, text);
    if (typeof found === 'string') this.said.set(found);
    else this.to.show(found);
  }
}
