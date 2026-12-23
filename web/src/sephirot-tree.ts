import { afterNextRender, Component, DestroyRef, ElementRef, computed, inject, input, signal } from '@angular/core';
import { sameValue } from '../../src/dashboard-view.ts';
import { treeLines, type Box, type sephirotTree } from '../../src/sephirot.ts';
import type { FlowRoute, Stage } from '../../src/sortie-flow.ts';
import { PixelMark } from './pixel-mark.ts';

/**
 * F-130-T07: the sortie flow under Eva, drawn as on the old page: the tree of life, the MAGI at its heart, a portrait on
 * each stage and right-angled lines between them (owner, 2026-12-23: it must be the same as the old one). It is NERV's
 * own and not a Bricks part, since no other project has these shapes. The HTML grid places the boxes; the lines follow
 * where they stand. Words and lines in src/sephirot.ts.
 */
@Component({
  selector: 'nerv-sephirot-tree',
  imports: [PixelMark],
  template: `
    <svg class="lines" aria-hidden="true" data-testid="sephirot-lines">
      <defs>
        @for (tone of ['plain', 'ok', 'decision', 'faded']; track tone) {
          <marker
            [attr.id]="'sephirot-' + tone"
            [attr.data-tone]="tone"
            viewBox="0 0 6 6"
            refX="5"
            refY="3"
            markerWidth="8"
            markerHeight="8"
            markerUnits="userSpaceOnUse"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L6,3 L0,6 z" />
          </marker>
        }
      </defs>
      @for (l of lines(); track l.key) {
        <path
          class="line"
          [attr.d]="l.d"
          [attr.data-route]="l.key"
          [attr.data-tone]="l.tone"
          [class.dashed]="l.dashed"
          [attr.marker-end]="'url(#sephirot-' + (l.tone === 'dim' ? 'plain' : l.tone) + ')'"
        />
      }
    </svg>
    <div class="grid" role="list" [attr.aria-label]="label()">
      @for (s of tree().stages; track s.id) {
        <div
          role="listitem"
          class="stage"
          [class.system]="s.id === 'magi'"
          [class.round]="s.id === 'detect' || s.id === 'debrief'"
          [attr.data-stage]="s.id"
          [attr.data-state]="s.state"
          [attr.data-tone]="s.tone"
        >
          @if (s.id === 'magi') {
            <div class="title">
              <nerv-pixel-mark key="magi" />
              {{ s.n }} · <span lang="he" dir="rtl" aria-hidden="true">{{ s.hebrew }}</span> {{ s.sephirah }} ·
              <b>{{ tree().system }}</b> <span class="time">{{ s.time }}</span>
              &ngsp;<span lang="ja" aria-hidden="true">· 提訴</span> · <span class="tool">{{ s.note }}</span>
            </div>
            <div class="seats" role="list" [attr.aria-label]="votes()">
              @for (v of tree().seats; track v.seat) {
                <div role="listitem" class="mseat" [attr.data-seat]="v.seat" [attr.data-tone]="v.tone">
                  <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                    <polygon [attr.points]="v.shape" />
                  </svg>
                  <div class="seat-name">{{ v.name }} · {{ v.n }}</div>
                  <div class="seat-vote"><span lang="ja" aria-hidden="true">{{ v.voteKanji }}</span> {{ v.vote }}</div>
                  <div class="seat-role"><span class="kanji" lang="ja" aria-hidden="true">{{ v.kanji }}</span> {{ v.role }}</div>
                  <div class="seat-judges">{{ v.judges }}</div>
                </div>
              }
            </div>
            @if (tree().extras.length) {
              <div class="extras">
                @for (x of tree().extras; track x.seat) {
                  <span [attr.data-tone]="x.tone">+ {{ x.name }} · {{ x.vote }} · {{ x.note }}</span>
                }
              </div>
            }
            <div class="result" data-testid="fl-result">
              <span><span lang="ja" aria-hidden="true">決議 · </span><b [attr.data-tone]="tree().result?.tone">{{ tree().result?.outcome ?? '—' }}</b></span>
              @if (tree().result; as r) {
                <span class="pattern" [attr.data-pattern]="r.pattern">{{ tree().pattern }} {{ r.pattern }}</span>
                <span class="reason">{{ r.reason }}</span>
              }
            </div>
          } @else {
            @if (s.mark; as mark) {
              <nerv-pixel-mark [key]="mark" />
            }
            <div class="sephirah" [class.room]="s.mark">
              {{ s.n }} · <span class="kanji" lang="he" dir="rtl" aria-hidden="true">{{ s.hebrew }}</span> {{ s.sephirah }}
            </div>
            <div class="name">
              {{ s.name }} <span class="time">{{ s.time }}</span>
              @if (s.state === 'skip') {
                <span class="skipped" aria-hidden="true">· {{ s.stateText }}</span>
              }
            </div>
            <div class="about">{{ s.note }}</div>
          }
          <span class="sr-only">{{ s.stateText }}{{ s.then && ', ' + s.then }}</span>
        </div>
      }
    </div>
  `,
  styles: `
    /* The old page's sizes and font. The lanes of the lines are in the side margins: 28 px left, 44 px right. */
    :host {
      display: block;
      position: relative;
      margin: 0 -8px;
      padding: 10px 44px 12px 28px;
      font: 12px/1.4 'Share Tech Mono', ui-monospace, monospace;
      color: var(--text);
    }
    .lines {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .line {
      fill: none;
      stroke: color-mix(in srgb, var(--accent) 25%, transparent);
      stroke-width: 1.8;
      stroke-linejoin: round;
    }
    .line.dashed {
      stroke-dasharray: 3 4;
    }
    .line[data-tone='ok'] {
      stroke: var(--ok);
      opacity: 0.9;
    }
    .line[data-tone='decision'] {
      stroke: var(--warn);
      opacity: 0.9;
    }
    .line[data-tone='faded'] {
      opacity: 0.22;
    }
    .line[data-tone='dim'] {
      stroke-dasharray: 2 5;
      opacity: 0.45;
    }
    marker {
      fill: var(--accent);
      fill-opacity: 0.45;
    }
    marker[data-tone='ok'] {
      fill: var(--ok);
      fill-opacity: 1;
    }
    marker[data-tone='decision'] {
      fill: var(--warn);
      fill-opacity: 1;
    }
    marker[data-tone='faded'] {
      fill-opacity: 0.22;
    }
    .grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr) minmax(0, 1fr);
      gap: 10px 18px;
      align-items: center;
    }
    .stage {
      position: relative;
      min-width: 0;
      border: 1px solid var(--border);
      background: var(--panel2);
      padding: 3px 8px;
      text-align: center;
      overflow-wrap: anywhere;
      scroll-margin: 40px;
    }
    .round {
      border-radius: 999px;
      padding: 6px 10px;
    }
    [data-stage='detect'] {
      grid-area: 1 / 2;
    }
    [data-stage='intake'] {
      grid-area: 2 / 1;
    }
    [data-stage='route'] {
      grid-area: 2 / 3;
    }
    [data-stage='consult'] {
      grid-area: 3 / 1;
    }
    [data-stage='plan'] {
      grid-area: 3 / 3;
    }
    [data-stage='magi'] {
      grid-area: 4 / 1 / auto / -1;
    }
    [data-stage='sync'] {
      grid-area: 5 / 1;
    }
    [data-stage='apt'] {
      grid-area: 5 / 3;
    }
    [data-stage='plug'] {
      grid-area: 6 / 2;
    }
    [data-stage='eva'] {
      grid-area: 7 / 2;
    }
    [data-stage='debrief'] {
      grid-area: 7 / 1;
    }
    .stage > nerv-pixel-mark {
      position: absolute;
      top: 3px;
      right: 4px;
    }
    .sephirah {
      min-height: 12px;
      color: var(--muted);
      font-size: 8px;
      letter-spacing: 0.12em;
      text-align: left;
      text-transform: uppercase;
    }
    .sephirah.room {
      padding-right: 26px;
    }
    .round .sephirah {
      padding-left: 14px;
    }
    .kanji {
      color: var(--kanji);
    }
    .sephirah .kanji {
      font-size: 10px;
    }
    [lang='ja'] {
      white-space: nowrap;
    }
    [lang='he'] {
      letter-spacing: 0;
    }
    .name {
      font-size: 11px;
      font-weight: 900;
      letter-spacing: 0.1em;
      text-transform: uppercase;
    }
    .about {
      color: var(--muted);
      font-size: 9px;
    }
    .time {
      color: var(--accent);
      font-size: 9px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0;
      text-transform: none;
    }
    .skipped {
      color: var(--muted);
      font-size: 8px;
      font-weight: 400;
      letter-spacing: 0.04em;
      text-transform: none;
    }
    [data-state='done'] {
      border-color: var(--ok);
    }
    [data-state='done'] :is(.name, .time) {
      color: var(--ok);
    }
    [data-state='wait'],
    [data-state='done'][data-tone='warn'] {
      border-color: var(--warn);
    }
    [data-state='wait'] {
      box-shadow: 0 0 12px color-mix(in srgb, var(--warn) 30%, transparent);
    }
    [data-state='wait'] .name,
    [data-state='done'][data-tone='warn'] :is(.name, .time) {
      color: var(--warn);
    }
    [data-state='skip'] {
      border-style: dashed;
    }
    [data-state='on'] {
      border-color: var(--accent);
      background: color-mix(in srgb, var(--accent) 8%, var(--panel2));
      box-shadow: 0 0 14px var(--glow);
      outline: 1px solid var(--accent);
      outline-offset: 2px;
      animation: busy 3.2s ease-in-out infinite;
    }
    [data-state='on'] .name {
      color: var(--title);
    }
    @keyframes busy {
      50% {
        outline-color: transparent;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      [data-state='on'] {
        animation: none;
      }
    }

    /* The MAGI at the heart of the tree, in their own frame whatever their state: violet only in dark orange, as on the old
       page; in the other looks eva-dashboard.css gives it the accent. */
    .system {
      box-sizing: border-box;
      justify-self: center;
      width: 100%;
      max-width: 360px;
      padding: 8px 10px 6px;
      border-color: var(--eva01);
      background: color-mix(in srgb, var(--eva01) 5%, var(--panel));
      box-shadow: inset 0 0 16px color-mix(in srgb, var(--eva01) 12%, transparent);
    }
    .title {
      margin-bottom: 4px;
      color: var(--muted);
      font-size: 10px;
      letter-spacing: 0.3em;
      text-transform: uppercase;
    }
    .title nerv-pixel-mark {
      vertical-align: middle;
    }
    .title b {
      color: color-mix(in srgb, var(--eva01) 70%, var(--text));
    }
    .title .tool {
      text-transform: none;
    }
    .seats {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px 10px;
    }
    .mseat {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      box-sizing: border-box;
      min-width: 0;
      min-height: 86px;
      padding: 4px 14px;
    }
    .mseat[data-seat='balthasar'] {
      grid-column: 1 / -1;
      justify-self: center;
      width: 56%;
      min-height: 80px;
    }
    .mseat > div {
      position: relative;
      max-width: 100%;
    }
    .mseat svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
    }
    polygon {
      fill: var(--panel2);
      stroke: var(--border);
      stroke-width: 2;
      vector-effect: non-scaling-stroke;
    }
    .seat-name {
      font-size: 11px;
      font-weight: 900;
      letter-spacing: 0.14em;
    }
    .seat-vote {
      color: var(--muted);
      font-size: 14px;
      font-weight: 900;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .seat-role {
      color: var(--muted);
      font-size: 9px;
      letter-spacing: 0.06em;
    }
    .seat-role .kanji {
      font-size: 15px;
      letter-spacing: 0.1em;
      vertical-align: -2px;
    }
    .seat-judges {
      font-size: 9px;
    }
    .mseat[data-tone='ok'] {
      --vote: var(--ok);
    }
    .mseat[data-tone='danger'] {
      --vote: var(--danger);
    }
    .mseat:is([data-tone='warn'], [data-tone='info']) {
      --vote: var(--warn);
    }
    .mseat:not([data-tone='neutral']) polygon {
      stroke: var(--vote);
      fill: color-mix(in srgb, var(--vote) 6%, var(--panel2));
    }
    .mseat:not([data-tone='neutral']) :is(.seat-name, .seat-vote) {
      color: var(--vote);
    }
    .extras {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 4px;
      margin-top: 4px;
      font-size: 9px;
    }
    .extras span {
      border: 1px solid currentColor;
      padding: 1px 5px;
    }
    .result {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      margin-top: 6px;
      padding: 3px 8px;
      border: 1px solid var(--border);
      font-size: 10px;
      text-align: left;
    }
    .result > :not(.reason) {
      flex: none;
      white-space: nowrap;
    }
    .result b {
      text-transform: uppercase;
    }
    :is(.result b, .extras span)[data-tone='ok'] {
      color: var(--ok);
    }
    :is(.result b, .extras span)[data-tone='danger'] {
      color: var(--danger);
    }
    :is(.result b, .extras span)[data-tone='warn'] {
      color: var(--warn);
    }
    .extras span[data-tone='neutral'],
    .reason {
      color: var(--muted);
    }
    .pattern {
      align-self: start;
      flex: none;
      padding: 1px 6px;
      border-radius: 1px;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.05em;
      text-transform: uppercase;
    }
    .pattern[data-pattern='green'] {
      background: color-mix(in srgb, var(--green) 18%, transparent);
      color: var(--green);
    }
    .pattern[data-pattern='orange'] {
      background: color-mix(in srgb, var(--orange) 18%, transparent);
      color: var(--orange);
    }
    .pattern[data-pattern='blue'] {
      background: color-mix(in srgb, var(--blue) 22%, transparent);
      color: color-mix(in srgb, var(--blue) 55%, var(--text));
    }

    /* On a phone the tree takes the panel's whole width, so no word breaks. */
    @media (max-width: 500px) {
      :host {
        margin: 0 -16px;
      }
      .grid {
        column-gap: 10px;
      }
      .stage {
        padding: 3px 4px;
      }
      .round {
        padding: 14px 6px;
      }
      .name {
        letter-spacing: 0.04em;
      }
      .sephirah {
        letter-spacing: 0.04em;
      }
      .mseat {
        padding: 4px 6px;
      }
      .seat-name,
      .seat-vote {
        letter-spacing: 0.06em;
      }
      .result {
        flex-wrap: wrap;
      }
    }
  `,
})
export class SephirotTree {
  readonly tree = input.required<ReturnType<typeof sephirotTree>>();
  readonly routes = input.required<readonly FlowRoute[]>();
  readonly label = input.required<string>();
  readonly votes = input.required<string>();
  /** Where the boxes stand, measured: their heights follow the words in them. */
  private readonly placed = signal<{ width: number; boxes: Record<Stage, Box> } | null>(null, { equal: sameValue });
  protected readonly lines = computed(() => {
    const at = this.placed();
    return at ? treeLines(this.routes(), at.boxes, at.width) : [];
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const measured = new ResizeObserver(() => {
      const from = host.getBoundingClientRect();
      if (!from.width) return;
      const boxes = [...host.querySelectorAll<HTMLElement>('[data-stage]')].map((el) => {
        const b = el.getBoundingClientRect();
        return [
          el.dataset['stage'],
          { left: b.left - from.left, top: b.top - from.top, width: b.width, height: b.height },
        ];
      });
      this.placed.set({ width: from.width, boxes: Object.fromEntries(boxes) });
    });
    afterNextRender(() => {
      measured.observe(host);
      host.querySelectorAll('[data-stage]').forEach((el) => measured.observe(el));
    });
    inject(DestroyRef).onDestroy(() => measured.disconnect());
  }
}
