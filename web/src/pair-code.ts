import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { Language } from './language.ts';
import { pairHandOver, pairLeft } from './pair-fragment.ts';

/** F-130-T45: what a scanned pairing QR opens: the code, how long it is valid, how to install the app. It never pairs. */
@Component({
  selector: 'nerv-pair-code',
  host: { '(window:hashchange)': 'scanned()' },
  template: `
    @if (pair; as p) {
      <section aria-labelledby="pair-title">
        <h2 id="pair-title">{{ t().pcTitle }}</h2>
        @if (minutes() > 0) {
          <p class="label">{{ t().pcCode }}</p>
          <p class="code" translate="no">{{ p.code }}</p>
          <p>{{ t().pcLeft }} {{ minutes() }} {{ t().pcMinutes }}</p>
          <p class="muted">{{ t().pcOnce }}</p>
          <h3>{{ t().pcSteps }}</h3>
          <ol>
            <li>{{ t().pcStep1 }}</li>
            <li>{{ t().pcStep2 }}</li>
            <li>{{ t().pcStep3 }}</li>
          </ol>
        } @else {
          <p role="alert">{{ t().pcExpired }}</p>
        }
      </section>
    }
  `,
  styles: `
    section {
      padding: 16px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--panel);
    }
    h2,
    h3 {
      margin: 0 0 8px;
      font-size: 16px;
    }
    h3 {
      margin-top: 12px;
      font-size: 14px;
    }
    p {
      margin: 0 0 6px;
    }
    .muted,
    .label {
      color: var(--muted);
      font-size: 13px;
    }
    .code {
      font-family: ui-monospace, monospace;
      font-size: 28px;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: var(--title);
    }
    ol {
      margin: 0;
      padding-inline-start: 22px;
    }
  `,
})
export class PairCode {
  protected readonly t = inject(Language).t;
  /** Read once at start: the address no longer holds it. */
  protected readonly pair = pairHandOver.value;
  private readonly now = signal(Date.now());
  protected readonly minutes = computed(() => (this.pair ? pairLeft(this.pair.until, this.now()) : 0));

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /** A scan while the page is open in that tab only changes the fragment: load the page again to read it. */
  protected scanned(): void {
    if (location.hash.startsWith('#pair=')) location.reload();
  }
}
