import { Component, computed, inject, input } from '@angular/core';
import { formatDate, type FormattedDate } from '../../src/dates.ts';
import type { FeatureMockView } from '../../src/feature-mock.ts';
import { Language } from './language.ts';

type ReadyMock = Extract<FeatureMockView, { state: 'ready' }>;

/**
 * F-181-T34 (with 🦺 Harness:F-145): in the task panel, the feature's approved mock beside the latest side-by-side
 * screenshot of the build, each dated, and in words whether they match: only the owner's acceptance step says so.
 * NERV-local until 🧱 Bricks has a mock-compare part (recorded in Bricks; the style guide, "Approved mock").
 */
@Component({
  selector: 'nerv-mock-compare',
  template: `
    @let m = mock();
    <section class="mock" data-testid="wg-mock" [attr.aria-label]="t().wgMock">
      <h4>{{ t().wgMock }}</h4>
      <p class="state" [class.on]="m.matches" data-testid="wg-mock-state">{{ stateWords() }}</p>
      <div class="pictures">
        @for (p of m.pictures; track p.path) {
          <figure>
            <img [src]="p.src" [alt]="t().wgMockAlt.replace('{file}', file(p.path))" />
            <figcaption data-testid="wg-mock-caption">
              {{ file(p.path) }} · {{ t().wgMockApproved }}
              <time [attr.datetime]="m.approved" [title]="day(m.approved).full"
                ><span class="bx-sr-only">{{ day(m.approved).full }}</span
                ><span aria-hidden="true">{{ day(m.approved).short }}</span></time
              >
              {{ t().wgMockBy }} {{ m.by }}
            </figcaption>
          </figure>
        }
        @if (m.shot; as s) {
          <figure>
            <img [src]="s.src" [alt]="t().wgMockShotAlt.replace('{step}', s.step)" />
            <figcaption data-testid="wg-mock-built">
              {{ t().wgMockBuilt }} · {{ s.step }}
              @if (s.day) {
                ·
                <time [attr.datetime]="s.day" [title]="day(s.day).full"
                  ><span class="bx-sr-only">{{ day(s.day).full }}</span
                  ><span aria-hidden="true">{{ day(s.day).short }}</span></time
                >
              }
            </figcaption>
          </figure>
        }
      </div>
    </section>
  `,
  styles: `
    :host {
      display: block;
    }
    .mock {
      margin: 10px 0;
    }
    h4 {
      margin: 0 0 4px;
      font-size: 12px;
      color: var(--muted);
    }
    .state {
      margin: 0 0 8px;
      color: var(--warn);
    }
    .state.on {
      color: var(--ok);
    }
    .pictures {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 140px), 1fr));
      gap: 8px;
    }
    figure {
      margin: 0;
      min-width: 0;
    }
    img {
      display: block;
      max-width: 100%;
      height: auto;
      /* a phone mock is tall: every picture fits in the panel, whole */
      max-height: 280px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--bg);
    }
    figcaption {
      margin-top: 4px;
      font-size: 12px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    time {
      white-space: nowrap;
    }
  `,
})
export class MockCompare {
  readonly mock = input.required<ReadyMock>();
  private readonly language = inject(Language);
  protected readonly t = this.language.t;

  protected readonly stateWords = computed(() => {
    const m = this.mock(),
      t = this.t();
    if (m.matches && m.accepted) return t.wgMockMatches.replace('{step}', m.accepted.step);
    return `${t.wgMockNotYet} ${m.shot ? t.wgMockWaitsOwner : t.wgMockNoShot}`;
  });

  protected file(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
  }

  protected day(value: string): FormattedDate {
    return formatDate(value, this.language.lang());
  }
}
