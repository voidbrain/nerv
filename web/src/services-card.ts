import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { BxBadge } from '@voidbrain/bricks/components';
import { servicesView, servicesWords } from '../../src/services-view.ts';
import { sameValue } from '../../src/dashboard-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { Panel } from './ui.ts';

/** The service reads the status pages at most every 10 minutes; the card asks every 5. */
const POLL_MS = 5 * 60_000;

/**
 * F-165-T02: outside services on /full: each service NERV depends on (GET /api/services) with its state as a Bricks
 * badge in words, its status page's summary, the open incident's title and link, and its status page; the services
 * with no public status page are named. Rows and words in src/services-view.ts.
 */
@Component({
  selector: 'nerv-services-card',
  imports: [Panel, BxBadge],
  template: `
    <nerv-panel [heading]="w().title" headingId="dash-services" id="services">
      <span panel-meta class="meta" data-testid="sv-sub">{{ view().sub }}</span>
      @if (failure()) {
        <p class="meta" role="status" data-testid="sv-failed">{{ w().unavailable }} {{ failure() }}</p>
      }
      <ul class="list">
        @for (s of view().rows; track s.id) {
          <li class="service" [attr.data-service]="s.id">
            <p class="head">
              <strong>{{ s.name }}</strong>
              <bx-badge [tone]="s.tone">{{ s.state }}</bx-badge>
            </p>
            <p class="meta">{{ s.summary }}</p>
            @if (s.incident; as i) {
              <p class="meta">
                {{ w().incident }}: <a [href]="i.url" target="_blank" rel="noopener">{{ i.title }}</a>
              </p>
            }
            @if (s.page) {
              <p class="meta">
                <a [href]="s.page" target="_blank" rel="noopener">{{ w().page }}</a>
              </p>
            }
          </li>
        }
      </ul>
      @if (view().noPage) {
        <p class="meta" data-testid="sv-no-page">{{ view().noPage }}</p>
      }
    </nerv-panel>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr));
      gap: 8px;
      margin: 0 0 8px;
      padding: 0;
      list-style: none;
    }
    .service {
      padding: 8px;
      border: 1px solid var(--border);
      background: var(--panel2);
      overflow-wrap: anywhere;
    }
    .head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin: 0 0 4px;
    }
    .meta {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    a {
      color: var(--accent);
    }
  `,
})
export class ServicesCard {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly body = signal<unknown>(null, { equal: sameValue });
  protected readonly failure = signal('');
  protected readonly w = computed(() => servicesWords(this.language.lang()));
  protected readonly view = computed(() => servicesView(this.body(), this.language.lang()));

  constructor() {
    void this.load();
    const timer = setInterval(() => void this.load(), POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async load(): Promise<void> {
    try {
      this.body.set(await this.session.request('services'));
      this.failure.set('');
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
    }
  }
}
