import { Component, computed, inject, signal } from '@angular/core';
import { BxButton, BxListRow } from '@voidbrain/bricks/components';
import { deviceLine } from '../../src/settings-view.ts';
import { BROWSER_WORDS } from './browser-sign-in-words.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

interface SignedInBrowser {
  id: string;
  name: string;
  current: boolean;
  address?: string;
}

/** F-130-T59: the browsers that stay signed in: Sign out for this one, in all its tabs, and Revoke for the others. */
@Component({
  selector: 'nerv-browser-sign-ins',
  imports: [BxButton, BxListRow],
  template: `
    <section data-testid="sb-browsers" aria-labelledby="sb-title">
      <h3 id="sb-title">{{ w().title }}</h3>
      @for (b of browsers(); track b.id) {
        <bx-list-row [label]="b.current ? b.name + ' · ' + w().here : b.name" [detail]="line(b)">
          @if (!b.current) {
            <bx-button
              bx-list-row-trailing
              size="sm"
              variant="secondary"
              data-testid="sb-revoke"
              [ariaLabel]="w().revoke + ' ' + b.name"
              (pressed)="revoke(b)"
              >{{ w().revoke }}</bx-button
            >
          }
        </bx-list-row>
      } @empty {
        <p class="meta">{{ browsers() ? w().none : '' }}</p>
      }
      @if (!session.paired()) {
        <bx-button size="sm" variant="secondary" data-testid="sb-sign-out" (pressed)="session.signOut()">{{
          w().signOut
        }}</bx-button>
      }
      <p class="meta">{{ w().about }}</p>
      <p role="status" data-testid="sb-status">{{ said() }}</p>
    </section>
  `,
  styles: `
    h3 {
      margin: 12px 0 4px;
      font-size: 1em;
    }
    .meta {
      color: var(--muted);
      margin: 4px 0;
    }
  `,
})
export class BrowserSignIns {
  protected readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly w = computed(() => BROWSER_WORDS[this.language.lang()]);
  protected readonly browsers = signal<SignedInBrowser[] | null>(null);
  protected readonly said = signal('');

  constructor() {
    void this.load();
  }

  protected line(b: SignedInBrowser): string {
    const line = deviceLine(b, this.language.lang(), Date.now(), 'signedIn');
    return b.address ? `${b.address} · ${line}` : line;
  }

  private async load(): Promise<void> {
    try {
      this.browsers.set(((await this.session.request('devices')) as { browsers?: SignedInBrowser[] }).browsers ?? []);
    } catch (e) {
      if (!(e instanceof RequestError && e.status === 401)) this.said.set(this.w().failed);
    }
  }

  protected async revoke(b: SignedInBrowser): Promise<void> {
    this.said.set('');
    try {
      await this.session.request('devices/' + encodeURIComponent(b.id), { method: 'DELETE' });
      await this.load();
      this.said.set(this.w().revoked(b.name));
    } catch (e) {
      if (!(e instanceof RequestError && e.status === 401)) this.said.set(this.w().notRevoked);
    }
  }
}
