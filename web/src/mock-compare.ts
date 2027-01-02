import { Component, computed, inject, input, signal } from '@angular/core';
import { BxMockCompare, type MockCompareMode, type MockPicture } from '@voidbrain/bricks/components';
import { formatDate, type FormattedDate } from '../../src/dates.ts';
import type { FeatureMockView } from '../../src/feature-mock.ts';
import { Language } from './language.ts';

type ReadyMock = Extract<FeatureMockView, { state: 'ready' }>;

/**
 * F-181-T34 (with 🦺 Harness:F-145), F-245-T16: in the task panel, the feature's approved mock beside the latest
 * side-by-side screenshot of the build, each dated, and in words whether they match: only the owner's acceptance step
 * says so. The pictures are 🧱 Bricks' `bx-mock-compare`; this part words them.
 */
@Component({
  selector: 'nerv-mock-compare',
  imports: [BxMockCompare],
  template: `
    <section class="mock" data-testid="wg-mock" [attr.aria-label]="t().wgMock">
      <h4>{{ t().wgMock }}</h4>
      <bx-mock-compare
        [pictures]="pictures()"
        [built]="built()"
        [matches]="mock().matches"
        [state]="stateWords()"
        [emptyLabel]="t().wgMockNoShot"
        [(mode)]="mode"
        [(chosen)]="chosen"
        [(fade)]="fade"
        [modesLabel]="t().wgMockModes"
        [besideLabel]="t().wgMockBeside"
        [overlayLabel]="t().wgMockOverlay"
        [chosenLabel]="t().wgMockChosen"
        [fadeLabel]="t().wgMockFade"
        [overLabel]="t().wgMockOver"
      />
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
  `,
})
export class MockCompare {
  readonly mock = input.required<ReadyMock>();
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly mode = signal<MockCompareMode>('beside');
  protected readonly chosen = signal(0);
  protected readonly fade = signal(50);

  protected readonly stateWords = computed(() => {
    const m = this.mock(),
      t = this.t();
    if (m.matches && m.accepted) return t.wgMockMatches.replace('{step}', m.accepted.step);
    return `${t.wgMockNotYet} ${m.shot ? t.wgMockWaitsOwner : t.wgMockNoShot}`;
  });

  protected readonly pictures = computed<MockPicture[]>(() => {
    const m = this.mock(),
      t = this.t();
    return m.pictures.map((p) => ({
      src: p.src,
      alt: t.wgMockAlt.replace('{file}', this.file(p.path)),
      caption: `${this.file(p.path)} · ${t.wgMockApproved} ${t.wgMockBy} ${m.by}`,
      date: this.day(m.approved).short,
      datetime: m.approved,
    }));
  });

  protected readonly built = computed<MockPicture | null>(() => {
    const s = this.mock().shot,
      t = this.t();
    if (!s) return null;
    return {
      src: s.src,
      alt: t.wgMockShotAlt.replace('{step}', s.step),
      caption: `${t.wgMockBuilt} · ${s.step}`,
      ...(s.day ? { date: this.day(s.day).short, datetime: s.day } : {}),
    };
  });

  private file(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
  }

  private day(value: string): FormattedDate {
    return formatDate(value, this.language.lang());
  }
}
