import { Component, inject, input, output } from '@angular/core';
import type { LiveIndexAreasView, NowNode } from '../../src/workshop-areas.ts';
import { Language } from './language.ts';

/**
 * F-164-T25: the Workshop's areas panel. The Now lane (pinned steps in order, each with its home area) above the
 * solution's areas in order with their progress and problems; a click or Enter on an area asks the card to pick it (F-164-T36: the
 * others dim or hide), again to clear it. Beside the graph on the Mac, a strip above it on the phone. Data only from the
 * live index (coordinator:F-035); the card owns the pick.
 */
@Component({
  selector: 'nerv-areas-panel',
  template: `
    <section class="areas" data-testid="wg-areas" [attr.aria-label]="t().wgAreas">
      <h3 class="head">{{ t().wgNow }}</h3>
      <ol class="now" data-testid="wg-now">
        @for (n of now(); track n.id) {
          <li>
            <span class="id">{{ n.id }}</span>
            <span class="home">{{ n.home }}</span>
          </li>
        } @empty {
          <li class="empty">{{ t().wgNowEmpty }}</li>
        }
      </ol>
      <h3 class="head">{{ t().wgAreas }}</h3>
      @switch (view()?.state) {
        @case (undefined) {
          <p class="meta">{{ t().wgLoading }}</p>
        }
        @case ('not-set-up') {
          <p class="meta">{{ t().liNotSetUp }}</p>
          <pre><code>{{ commands() }}</code></pre>
        }
        @case ('failed') {
          <p class="warn">{{ t().liFailed }} {{ reason() }}</p>
        }
      }
      @if (ready(); as r) {
        <ol class="list">
          @for (a of r.areas; track a.ref) {
            <li>
              <button
                type="button"
                class="area"
                [attr.data-area]="a.ref"
                [attr.aria-pressed]="a.ref === selected()"
                [class.unknown]="!a.known"
                (click)="pick.emit(a.ref)"
              >
                <span class="title">
                  @if (colours().get(a.id); as c) {
                    <span class="swatch" data-testid="wg-area-swatch" aria-hidden="true" [style.background]="'var(' + c + ')'"></span>
                  }
                  {{ a.title }}</span
                >
                <span class="repo">{{ a.repo }}</span>
                <span class="progress">
                  {{ t().wgAreaDone }} {{ a.done }} · {{ t().wgAreaOpen }} {{ a.open }} · {{ a.hoursLeft }} h
                </span>
              </button>
            </li>
          }
        </ol>
        @if (r.problems.length) {
          <ul class="problems">
            @for (p of r.problems; track p) {
              <li class="warn">{{ p }}</li>
            }
          </ul>
        }
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .areas {
      display: grid;
      gap: 6px;
      min-width: 0;
    }
    .head {
      margin: 0;
      font-size: 0.8rem;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    ol,
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .now li {
      display: flex;
      flex-wrap: wrap;
      gap: 2px 8px;
      padding: 4px 6px;
      border: 1px solid var(--accent);
      border-radius: 4px;
      background: var(--panel2);
    }
    .now .empty {
      border-style: dashed;
      border-color: var(--border);
      color: var(--muted);
    }
    .id {
      font-weight: 600;
    }
    .home,
    .repo,
    .progress,
    .meta {
      color: var(--muted);
      font-size: 0.85rem;
    }
    .area {
      display: grid;
      gap: 2px;
      inline-size: 100%;
      min-block-size: 44px;
      padding: 6px 8px;
      text-align: start;
      font: inherit;
      color: var(--text);
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 4px;
      cursor: pointer;
    }
    .area:hover,
    .area:focus-visible {
      border-color: var(--accent);
    }
    .area[aria-pressed='true'] {
      border-color: var(--accent);
      background: color-mix(in srgb, var(--accent) 14%, var(--panel2));
    }
    .area.unknown .title {
      font-style: italic;
    }
    .title {
      font-weight: 600;
    }
    .swatch {
      display: inline-block;
      inline-size: 10px;
      block-size: 10px;
      margin-inline-end: 6px;
      border-radius: 2px;
    }
    .warn {
      color: var(--warn);
      font-size: 0.85rem;
    }
    pre {
      margin: 0;
      white-space: pre-wrap;
    }
    /* The phone: one horizontal strip above the graph. */
    @media (max-width: 640px) {
      .list,
      .now {
        grid-auto-flow: column;
        grid-auto-columns: minmax(11rem, 70%);
        overflow-x: auto;
      }
    }
  `,
})
export class AreasPanel {
  readonly view = input<LiveIndexAreasView | null>(null);
  readonly now = input<readonly (NowNode & { home: string })[]>([]);
  /** The picked area ("repo:area"), or ''. */
  readonly selected = input('');
  readonly pick = output<string>();
  /** F-164-T40: each area's colour token (by area ID), the same the cards' leading edge uses: the cards' legend. */
  readonly colours = input<ReadonlyMap<string, string>>(new Map());

  protected readonly t = inject(Language).t;
  protected ready(): Extract<LiveIndexAreasView, { state: 'ready' }> | null {
    const v = this.view();
    return v?.state === 'ready' ? v : null;
  }
  protected commands(): string {
    const v = this.view();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  }
  protected reason(): string {
    const v = this.view();
    return v?.state === 'failed' ? v.reason : '';
  }
}
