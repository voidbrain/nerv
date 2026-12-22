import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { BxSpinner } from '@voidbrain/bricks/components';
import {
  APPS_CHANNEL,
  appsWords,
  fill,
  isOpeningMessage,
  type OpeningAnswer,
  type OpeningMessage,
} from '../../src/apps-view.ts';
import { Language } from './language.ts';
import { ThemeService } from './theme.ts';

const ASK_MS = 1_000;
/** No Apps page answered for this long: this tab was opened some other way, or that page is gone. */
const ALONE_MS = 5_000;

/**
 * F-265-T05: the tab that waits for an app (/apps/open?tap=ID). The Apps page that got the owner's tap starts the app and
 * tells this tab when it answers or why it will not; this tab asks for nothing else, holds no sign-in and starts nothing.
 */
@Component({
  selector: 'nerv-app-opening',
  imports: [BxSpinner],
  host: { '[style]': 'theme.tokens()', '[style.color-scheme]': 'theme.mode()' },
  template: `
    <main>
      @if (told(); as m) {
        <h1>{{ fill(w().waitTitle, { name: m.name }) }}</h1>
      } @else {
        <h1>{{ w().title }}</h1>
      }
      <p role="status" data-testid="opening">{{ text() }}</p>
      @if (waiting()) {
        <bx-spinner [label]="w().opening" />
      } @else {
        <p><a href="/apps">← {{ w().back }}</a></p>
      }
    </main>
  `,
  styles: `
    :host {
      display: block;
      min-block-size: 100vh;
      background: var(--bg);
      color: var(--text);
      font-family: system-ui, sans-serif;
    }
    main {
      display: grid;
      gap: var(--bx-space-3);
      justify-items: start;
      max-inline-size: 40rem;
      margin-inline: auto;
      padding: var(--bx-space-4);
      overflow-wrap: anywhere;
    }
    h1 {
      margin: 0;
      color: var(--text);
      letter-spacing: normal;
      font-size: 18px;
    }
    p {
      margin: 0;
      color: var(--text);
    }
    a {
      color: var(--accent);
    }
  `,
})
export class AppOpening {
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly language = inject(Language);
  protected readonly theme = inject(ThemeService);
  protected readonly fill = fill;
  protected readonly w = computed(() => appsWords(this.language.lang()));
  protected readonly told = signal<OpeningAnswer | null>(null);
  private readonly alone = signal(false);
  protected readonly waiting = computed(() => !this.alone() && this.told()?.state !== 'failed');
  protected readonly text = computed(() => {
    const m = this.told();
    if (m?.state === 'failed') return m.why;
    if (this.alone()) return this.w().alone;
    return m ? fill(this.w().waiting, { name: m.name }) : '';
  });

  constructor() {
    this.language.set(this.query.get('lang') ?? '');
    // The app gets no address of NERV's from this tab.
    const policy = document.createElement('meta');
    policy.name = 'referrer';
    policy.content = 'no-referrer';
    document.head.append(policy);

    const tap = this.query.get('tap') ?? '';
    const channel = new BroadcastChannel(APPS_CHANNEL);
    let heard = Date.now();
    const ask = setInterval(() => {
      if (Date.now() - heard > ALONE_MS) this.alone.set(true);
      channel.postMessage({ ask: tap } satisfies OpeningMessage);
    }, ASK_MS);
    const end = () => {
      clearInterval(ask);
      channel.close();
      policy.remove();
    };
    channel.onmessage = (e: MessageEvent<unknown>) => {
      if (!isOpeningMessage(e.data) || !('tap' in e.data) || e.data.tap !== tap) return;
      heard = Date.now();
      this.alone.set(false);
      this.told.set(e.data);
      if (e.data.state === 'waiting') return;
      clearInterval(ask);
      if (e.data.state === 'go') location.replace(e.data.address);
    };
    channel.postMessage({ ask: tap } satisfies OpeningMessage);
    inject(DestroyRef).onDestroy(end);
  }
}
