import { NgTemplateOutlet } from '@angular/common';
import { repoMark, type RepoName } from '../../src/workshop-cards.ts';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { BxDisclosure, BxStepCard, type StepCardItem } from '@voidbrain/bricks/components';
import type { WorkGraphNode } from '../../src/live-index.ts';
import { stepHours } from '../../src/work-hours.ts';
import {
  joinSameAreas,
  namedStep,
  splitFinishedAreas,
  type AreaCard,
  type LiveIndexAreasView,
  type WorkshopArea,
} from '../../src/workshop-areas.ts';
import { Language } from './language.ts';
import { formatDate, type FormattedDate } from '../../src/dates.ts';
import { sectionOpen, setSectionOpen, type SideSection } from './side-sections.ts';

/**
 * F-164-T25: the Workshop's areas panel. The Now lane (pinned steps in order, each a Bricks step card, B-650) above the
 * solution's areas in order with their progress and problems. F-164-T39: hovering or focusing an area asks the card to
 * dim the others' steps (F-164-T65: a Now item lights its card, a click or Enter opens it); a click or Enter picks it (the others hide), again clears it; Shift adds it to the pick. Beside the graph on the Mac, a strip above it on the phone. Data only from the
 * live index (coordinator:F-035); the card owns the pick.
 */
@Component({
  selector: 'nerv-areas-panel',
  imports: [BxDisclosure, BxStepCard, NgTemplateOutlet],
  template: `
    <section class="areas" data-testid="wg-areas" [attr.aria-label]="t().wgAreas">
      <div data-testid="wg-sec-now">
      <bx-disclosure [summary]="t().wgNow + ' (' + now().length + ')'" [open]="opened().now" (openChange)="setOpen('now', $event)">
      <p class="what">{{ t().wgNowWhat }}</p>
      <ol class="now" data-testid="wg-now">
        @for (n of pins(); track n.item.id) {
          <li><ng-container *ngTemplateOutlet="stepCard; context: { $implicit: n, testId: 'wg-now-item' }" /></li>
        } @empty {
          <li class="empty">{{ t().wgNowEmpty }}</li>
        }
      </ol>
      </bx-disclosure>
      </div>
      <div class="done" data-testid="wg-done">
        <bx-disclosure [summary]="t().wgDone + ' (' + done().length + ')'" [open]="opened().done" (openChange)="setOpen('done', $event)">
          <p class="what">{{ t().wgDoneWhat }}</p>
          <ol class="done-list" [attr.aria-label]="t().wgDone">
            @for (d of finished(); track d.item.id) {
              <li data-testid="wg-done-item"><ng-container *ngTemplateOutlet="stepCard; context: { $implicit: d, testId: null }" /></li>
            } @empty {
              <li class="empty">{{ t().wgDoneEmpty }}</li>
            }
          </ol>
        </bx-disclosure>
      </div>
      <div data-testid="wg-sec-areas">
      <bx-disclosure [summary]="t().wgAreas" [open]="opened().areas" (openChange)="setOpen('areas', $event)">
      <p class="what">{{ t().wgAreasWhat }}</p>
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
        @let split = splitAreas(r.areas);
        <ng-template #areaItem let-a>
          <li>
            <button
              type="button"
              class="area"
              [attr.data-area]="a.ref"
              [attr.aria-pressed]="isPicked(a)"
              [class.unknown]="!a.known"
              (click)="pick.emit({ refs: a.refs, add: $event.shiftKey })"
              (mouseenter)="hover.emit(a.refs)"
              (mouseleave)="hover.emit([])"
              (focus)="hover.emit(a.refs)"
              (blur)="hover.emit([])"
            >
              <span class="title">
                @if (colours().get(a.id); as c) {
                  <span class="swatch" data-testid="wg-area-swatch" aria-hidden="true" [style.background]="'var(' + c + ')'"></span>
                }
                {{ a.title }}</span
              >
              <span class="repo">{{ projectNames(a) }}</span>
              <span class="progress">
                {{ t().wgAreaDone }} {{ a.done }}@if (a.implemented) { · {{ t().wgCountVerify.replace('{n}', '' + a.implemented) }}} · {{ t().wgAreaOpen }} {{ a.open }}@if (here(); as h) { · {{ hereOf(a, h) }} {{ t().wgAreaHere }}} · {{ a.hoursLeft }} h
              </span>
            </button>
          </li>
        </ng-template>
        <ol class="list">
          @for (a of split.active; track a.ref) {
            <ng-container *ngTemplateOutlet="areaItem; context: { $implicit: a }" />
          }
        </ol>
        @if (split.finished.length) {
          <div class="finished" data-testid="wg-finished-areas">
            <bx-disclosure
              [summary]="t().wgFinishedAreas + ' (' + split.finished.length + ')'"
              [open]="opened().finishedAreas"
              (openChange)="setOpen('finishedAreas', $event)"
            >
              <ol class="list">
                @for (a of split.finished; track a.ref) {
                  <ng-container *ngTemplateOutlet="areaItem; context: { $implicit: a }" />
                }
              </ol>
            </bx-disclosure>
          </div>
        }
        @if (r.problems.length) {
          <ul class="problems">
            @for (p of r.problems; track p) {
              <li class="warn">{{ p }}</li>
            }
          </ul>
        }
      }
      </bx-disclosure>
      </div>
    </section>
    <!-- A step by its project (its icon in the area's colour), area and title; never its reference. -->
    <ng-template #stepCard let-s let-testId="testId">
      <bx-step-card
        fit
        [item]="s.item"
        [bodyTemplate]="stepBody"
        [bodyContext]="s"
        [buttonTestId]="testId"
        [highlight]="lit() === s.item.id ? 'lineage' : null"
        (open)="openStep.emit($event)"
        (mouseenter)="light(s.item.id)"
        (mouseleave)="light('')"
        (focusin)="light(s.item.id)"
        (focusout)="light('')"
      />
    </ng-template>
    <ng-template #stepBody let-s>
      <span class="where">{{ s.where }}</span>&ngsp;
      <span class="step-title">{{ s.title }}</span>&ngsp;
      <span class="facts">
        @if (s.hours !== null) {
          <span>{{ s.hours }} {{ t().wgHours }}</span>&ngsp;
        }
        @if (s.day; as d) {
          <time [attr.datetime]="d" [title]="day(d).full"><span class="bx-sr-only">{{ day(d).full }}</span><span aria-hidden="true">{{ day(d).short }}</span></time>&ngsp;
        }
        @if (s.verify) {
          <span class="verify">{{ t().wgVerify }}</span>
        }
        @if (running().get(s.item.id); as w) {
          <span class="now-run" [title]="w.full"
            ><span aria-hidden="true">▶ </span>{{ t().wgNowRunning }}: <span aria-hidden="true">{{ w.short }}</span
            ><span class="bx-sr-only">{{ w.full }}</span></span
          >
        }
      </span>
    </ng-template>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    /* One track no wider than the column, so the phone's Now strip scrolls inside it, never the page. */
    .areas {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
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
    .facts {
      display: flex;
      flex-wrap: wrap;
      gap: 2px 8px;
    }
    .step-title {
      font-size: 0.85rem;
      overflow-wrap: anywhere;
    }
    .now-run {
      color: var(--accent);
    }
    .now .empty {
      padding: 4px 6px;
      border: 1px dashed var(--border);
      border-radius: 4px;
      color: var(--muted);
    }
    .where,
    .facts,
    .repo,
    .progress,
    .meta {
      color: var(--muted);
      font-size: 0.85rem;
    }
    bx-disclosure {
      --bx-disclosure-indent: 0;
    }
    .what {
      margin: 0 0 4px;
      color: var(--muted);
      font-size: 0.85rem;
    }
    .done-list {
      margin-block-start: 4px;
    }
    .verify {
      color: var(--warn);
    }
    .done-list .empty {
      color: var(--muted);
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
    .finished {
      margin-block-start: 6px;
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
  /** F-168-T01: the projects' display names (the work graph's repos). */
  readonly repos = input<readonly RepoName[]>([]);
  protected projectName(id: string): string {
    return repoMark(this.repos(), id).name;
  }
  /** Per-area open step counts in the current view when subsetted (Your turn or active search); null otherwise. */
  readonly here = input<ReadonlyMap<string, number> | null>(null);
  readonly now = input<readonly WorkGraphNode[]>([]);
  /** B-650: every area of the solution, also one the panel does not list now: a step says its area by its title. */
  readonly areas = input<readonly WorkshopArea[]>([]);
  protected readonly pins = computed(() => this.now().map((n) => this.named(n, stepHours(n))));
  protected readonly finished = computed(() =>
    this.done().map((n) => ({ ...this.named(n, n.actualHours), day: n.day, verify: n.verify })),
  );
  private named(n: WorkGraphNode, hours: number | null) {
    const { icon, project, area, title } = namedStep(n, this.repos(), this.areas());
    const colorToken = this.colours().get(n.area) ?? '--border';
    const item: StepCardItem = {
      id: n.id,
      title: n.title,
      projectLabel: project,
      ...(icon ? { projectMark: icon } : {}),
      areaStyle: { area, colorSlot: 'series-blue', pattern: 'solid', colorToken },
    };
    return { where: `${project} · ${area}`, title, item, hours: hours === null ? null : Math.round(hours * 100) / 100 };
  }
  /** F-164-T65: the Now steps being worked on, the marker in short and in words (F-164-T05 evidence only). */
  readonly running = input<ReadonlyMap<string, { short: string; full: string }>>(new Map());
  /** The picked areas ("repo:area"). */
  readonly selected = input<readonly string[]>([]);
  readonly pick = output<{ refs: readonly string[]; add: boolean }>();
  /** F-164-T39: the area under the pointer or focus, none when empty: the card dims the others' steps. */
  readonly hover = output<readonly string[]>();
  /** F-164-T40: each area's colour token (by area ID), the same the cards' leading edge uses: the cards' legend. */
  readonly colours = input<ReadonlyMap<string, string>>(new Map());
  /** F-164-T66: the steps finished in the last 7 days, newest first. */
  readonly done = input<readonly (WorkGraphNode & { day: string; verify: boolean })[]>([]);
  readonly openStep = output<string>();
  readonly lightStep = output<string>();
  /** The step under the pointer or the focus: its card here and in the view are lit. */
  protected readonly lit = signal('');
  protected light(id: string): void {
    this.lit.set(id);
    this.lightStep.emit(id);
  }
  /** F-164-T69: Now, Done and Areas fold, each choice kept on this device (Done folded by default). */
  protected readonly opened = signal({
    now: sectionOpen('now'),
    done: sectionOpen('done'),
    areas: sectionOpen('areas'),
    finishedAreas: sectionOpen('finishedAreas'),
  });
  protected setOpen(section: Extract<SideSection, 'now' | 'done' | 'areas' | 'finishedAreas'>, open: boolean): void {
    this.opened.update((o) => ({ ...o, [section]: open }));
    setSectionOpen(section, open);
  }
  /** An area several projects share is one card, finished when all its parts are. */
  protected splitAreas(areas: readonly WorkshopArea[]): { active: AreaCard[]; finished: AreaCard[] } {
    return splitFinishedAreas(joinSameAreas(areas));
  }
  protected projectNames(a: AreaCard): string {
    return a.repos.map((id) => this.projectName(id)).join(' · ');
  }
  protected isPicked(a: AreaCard): boolean {
    return a.refs.every((ref) => this.selected().includes(ref));
  }
  protected hereOf(a: AreaCard, here: ReadonlyMap<string, number>): number {
    return a.refs.reduce((sum, ref) => sum + (here.get(ref) ?? 0), 0);
  }

  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  /** F-166-T15: a date as NERV writes it. */
  protected day(value: string): FormattedDate {
    return formatDate(value, this.language.lang());
  }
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
