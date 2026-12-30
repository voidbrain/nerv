import { queueName } from '../../src/queue-runs.ts';
import { TimelineView } from './timeline-view.ts';
import { RiverView } from './river-view.ts';
import { BacklogView } from './backlog-view.ts';
import { sectionOpen, setSectionOpen } from './side-sections.ts';
import {
  afterRenderEffect,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { stepStateWord, stepStateWords, toVerify } from '../../src/step-state.ts';
import { workingMarker, type WorkingMarker } from '../../src/working-marker.ts';
import { ownerFace } from '../../src/owner-kind.ts';
import { workingFull, workingShort } from './working-words.ts';
import type { CodingJobSummary } from '../../src/coding-job-output.ts';
import { ThemeService } from './theme.ts';
import { Router } from '@angular/router';
import { reorderOutcome } from '../../src/solution-order.ts';
import {
  suggestMenuItems,
  suggestStateOf,
  type SuggestAnswer,
  type SuggestState,
} from '../../src/runner-suggest-menu.ts';
import { Session } from './session.ts';
import {
  columnsFor,
  highlightRoles,
  lineage,
  lineRole,
  recordDocOf,
  proposalDocTarget,
  resolveDocLink,
  seenWindow,
  type HighlightMode,
  type Seen,
} from './work-graph-layout.ts';
import { treeRows, type TreeRow } from './work-graph-tree.ts';
import {
  isIdQuery,
  matchesFound,
  metPrerequisites,
  pullUrl,
  searchMarks,
  type WorkGraphData,
  type WorkGraphNode,
  type WorkGraphNodeState,
} from '../../src/live-index.ts';
import { Language } from './language.ts';
import {
  layoutList,
  layoutMatrix,
  layoutSituationTree,
  layoutTreemap,
  TITLE_CHAR_W,
  ROW_BAND_COARSE,
  ROW_BAND_NARROW,
  treemapColourKey,
  type TreemapColour,
  type TreemapSize,
  type LayoutHead,
  type LayoutRecap,
  type MatrixCols,
  type MatrixRows,
  type WorkGroup,
} from './work-graph-layout.ts';
import type { WorkshopViews } from '../../src/order-draft.ts';
import { WorkshopViewsStore } from './workshop-views.ts';
import { areaPositions, type WorkshopArea } from '../../src/workshop-areas.ts';
import { skippedTwice, turnLines, yourTurn, type SkippedTwiceEntry } from '../../src/workshop-turn.ts';
import {
  areaOrderAfterMove,
  orderAfterAreaOrder,
  orderAfterPositions,
  positionsAfterDrop,
  positionsAfterMove,
  positionsAfterRecordMove,
  type Positions,
  positionsAfterPark,
  positionsAfterPin,
  positionsAfterPrioritise,
  positionsAfterQueue,
} from '../../src/workshop-positions.ts';
import {
  openStepsOfAreas,
  positionsAfterBulk,
  selectionAfterPick,
  selectionTotals,
  type BulkAction,
} from '../../src/workshop-selection.ts';
import { PositionsDraft } from './positions-draft.ts';
import { hoverHold } from '../../src/hover-hold.ts';
import { WorkshopStatus } from './workshop-status.ts';
import { ForecastStore } from './forecast-store.ts';
import { QueueHealthReading } from './queue-health.ts';
import { QueueRows, queueActionLabel, type QueueButton } from './queue-rows.ts';
import { QueueStop } from './queue-stop.ts';
import {
  areaTokens,
  depDay,
  depStatus,
  projectTokens,
  type DepStatus,
  refLabel,
  repoMark,
  slackOf,
  startsAfter,
} from '../../src/workshop-cards.ts';
import { workshopCounts, type Count } from '../../src/workshop-counts.ts';
import {
  macroAreaWords,
  stepCategoryToken,
  stepCategoryWords,
  type MacroAreaKey,
} from '../../src/live-index-charts.ts';
import {
  OWNER_CATEGORIES,
  STEP_CATEGORIES,
  type LiveIndexProposalsView,
  type ProposalView,
  type StepCategory,
} from '../../src/live-index.ts';
import { bridgeHidden, readHiddenCategories } from '../../src/workshop-filters.ts';
import { StallAlerts } from './stall-alerts.ts';
import {
  BxCopyBlock,
  BxDialog,
  BxDraftBar,
  BxDisclosure,
  BxIcon,
  BxIconButton,
  BxMenu,
  BxStepCard,
  BxToolbar,
  BxToolbarGroup,
  BxWorkGraph,
  type MenuItem,
  type MenuPoint,
  type StepCardItem,
  type WorkGraphHighlight,
  type WorkGraphLabels,
  type WorkGraphNode as BxCard,
} from '@voidbrain/bricks/components';
import { NgTemplateOutlet } from '@angular/common';
import { StepNote } from './step-note.ts';
import { StepTierLine, tierLevel } from './step-tier-line.ts';
import { MisatoChat } from './misato-chat.ts';
import { MockCompare } from './mock-compare.ts';
import { PrButtons } from './pr-buttons.ts';
import type { FeatureMockView } from '../../src/feature-mock.ts';
import type { StepBlock } from '../../src/workshop-runway.ts';
import { MoreRows } from './more-rows.ts';
import { blockText } from './runway-panel.ts';
import { drawLines } from './work-graph-lines.ts';
import {
  areaRef,
  drawnCards,
  drawnSteps,
  foldAreas,
  forgetWindow,
  keepLocal,
  openTree,
  PAGE,
  stepsLeft,
  stepsLine,
  treeLine,
  treePath,
} from './work-graph-pages.ts';
import { GraphPicks, HoldsUpPanel, LateNotes } from './holds-up.ts';
import { WindowLine, focusDrawn, onScrollFrame, placeNow, putBack, sheetRoom, type Place } from './work-graph-place.ts';
import { recapLine, stepRecap, type RecapWords, type StepRecap } from '../../src/step-recap.ts';
import { formatDate, startWhen, type FormattedDate } from '../../src/dates.ts';
import { controlRows } from '../../src/queue-rows.ts';
import { RUNNERS } from '../../src/queue-runs.ts';
import { parkedPrerequisite } from '../../src/queues.ts';
import { back, EMPTY_HISTORY, forward, visit, type PanelHistory } from '../../src/panel-history.ts';
import { forecast, isoDay, ownerSessions, SESSION_HOUR, sureToStart } from '../../src/forecast.ts';

/** F-197-T02: a Tree row that groups steps: a project, an area or a record. */
type TreeGroupRow = Extract<TreeRow<WorkGraphNode>, { kind: 'group' }>;

/**
 * F-160-T02 & F-160-T04, F-164: plain SVG dependency graph laid out by queue order (SVG edges + native focusable HTML node
 * buttons positioned on the same layout grid so axe measures exact WCAG AA contrast on every node) with critical path,
 * slack, node detail panel, and optional Eva skill-tree skin. Mirrors bricks `bx-work-graph`
 * contract and uses CSS tokens only so it swaps into `@voidbrain/bricks` cleanly when F-130-T18 lands.
 */
/** F-170-T23: a card's forecast start: short on the card, full in the tooltip, and as an instant. */
interface StartWords {
  short: string;
  full: string;
  iso: string;
}
/** F-164-T29: the graph's layout, kept in this browser ('matrix' is the Kanban layout, F-164-T54). */
interface LayoutChoice {
  kind: 'tree' | 'matrix' | 'treemap' | 'list';
  rows: MatrixRows;
  cols: MatrixCols;
  /** F-164-T74: what the treemap's boxes are coloured by. */
  colour: TreemapColour;
  /** F-164-T84: what sizes the treemap's boxes: hours left (the default) or the number of steps. */
  size: TreemapSize;
  /** F-198-T03: what the Treemap and the Tree start from: projects (the default) or macro-areas. */
  group: WorkGroup;
}
export const LAYOUT_KEY = 'nerv.workshop.layout';
/** F-164-T99: how long a touch holds a card before its menu opens. */
const LONG_PRESS_MS = 500;
/** F-185-T28: where the coding pack is run (Docker runners, an owner-approved budget); the menu links it. */
const CODING_PACK_GUIDE =
  'https://github.com/voidbrain/nerv/blob/main/docs/evaluations/gauntlet.md#domain-packs-0100-and-0110-f-120-t03';

const HIGHLIGHT_KEY = 'nerv.workshop.highlight';

function readHighlight(): HighlightMode {
  try {
    const v = localStorage.getItem(HIGHLIGHT_KEY);
    return v === 'area' || v === 'record' ? v : 'chain';
  } catch {
    return 'chain';
  }
}

export function readLayoutChoice(): LayoutChoice {
  const fallback: LayoutChoice = {
    kind: 'tree',
    rows: 'area',
    cols: 'state',
    colour: 'area',
    size: 'hours',
    group: 'project',
  };
  try {
    const v = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? 'null') as Partial<LayoutChoice> | null;
    return {
      kind: v?.kind === 'matrix' || v?.kind === 'treemap' || v?.kind === 'list' ? v.kind : fallback.kind,
      rows:
        v?.rows === 'project' || v?.rows === 'queue' || v?.rows === 'lane' || v?.rows === 'macro'
          ? v.rows
          : fallback.rows,
      cols: v?.cols === 'kanban' ? 'kanban' : fallback.cols,
      colour: v?.colour === 'project' || v?.colour === 'category' ? v.colour : fallback.colour,
      size: v?.size === 'steps' ? 'steps' : fallback.size,
      group: v?.group === 'macro' ? 'macro' : fallback.group,
    };
  } catch {
    return fallback;
  }
}

const LINES_KEY = 'nerv.workshop.lines';
const RIVER_LINES_KEY = 'nerv.workshop.river-dependency-lines';
/** F-205-T03: the Graph's zoom range, and the step of a + or − key. */
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 2;
const ZOOM_STEP = 1.25;
export const VERIFY_KEY = 'nerv.workshop.hideVerify';
/** F-164-T60: the categories hidden from the graph, remembered on this device. */
const CATEGORIES_KEY = 'nerv.workshop.hideCategories';
function readCategories(): StepCategory[] {
  try {
    return readHiddenCategories(localStorage.getItem(CATEGORIES_KEY));
  } catch {
    return [];
  }
}
/** F-164-T60: Hide owner steps hides these (decisions and procedures, purchases, hardware). */
const OWNER_STEP_CATEGORIES = STEP_CATEGORIES.filter((c) => OWNER_CATEGORIES.has(c));
function readHideVerify(): boolean {
  try {
    return localStorage.getItem(VERIFY_KEY) === 'true';
  } catch {
    return false;
  }
}

/** F-164-T06: the matrix columns and lanes folded into recaps, remembered on this device. */
export const FOLD_KEY = 'nerv.workshop.folded';
export function readFolded(): { cols: string[]; rows: string[] } {
  try {
    const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? 'null') as { cols?: unknown; rows?: unknown } | null;
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((k): k is string => typeof k === 'string') : []);
    return { cols: list(v?.cols), rows: list(v?.rows) };
  } catch {
    return { cols: [], rows: [] };
  }
}

/** F-164-T18: which kinds of line are drawn, remembered on this device; both on by default. */
function readLines(): { dependency: boolean; flow: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(LINES_KEY) ?? 'null') as { dependency?: unknown; flow?: unknown } | null;
    return { dependency: v?.dependency !== false, flow: v?.flow !== false };
  } catch {
    return { dependency: true, flow: true };
  }
}

/**
 * F-181-T29: whether the River draws every line, remembered on this device; off by default since F-238-T08 (the approved
 * return-lines drawing has no grey lines: a card's own show when it is picked, focused or under the pointer). The Graph's
 * lines keep their own default.
 */
function readRiverLines(): boolean {
  try {
    return localStorage.getItem(RIVER_LINES_KEY) === 'true';
  } catch {
    return false;
  }
}

/** F-164-T28: area colours, theme tokens only (each set for every theme and mode). */

@Component({
  selector: 'nerv-work-graph',
  host: { '[class.fill]': 'fill()' },
  imports: [
    StepNote,
    StepTierLine,
    MockCompare,
    BxCopyBlock,
    BxDialog,
    PrButtons,
    BxDisclosure,
    BxIcon,
    BxIconButton,
    BxMenu,
    BxStepCard,
    BxToolbar,
    BxToolbarGroup,
    BxWorkGraph,
    NgTemplateOutlet,
    MoreRows,
    WindowLine,
    TimelineView,
    RiverView,
    BacklogView,
    BxDraftBar,
    StallAlerts,
    HoldsUpPanel,
    GraphPicks,
    QueueRows,
    QueueStop,
  ],
  template: `
    <div class="wg-root" [attr.data-skin]="skin()" [class.panel-open]="!!selectedNode()">
      @if (todo()) {
        <p class="wg-bar wg-todo-count" data-testid="wg-todo-count">{{ todoCount() }}</p>
      } @else {
      <!-- The owner (2026-12-14, over the mock): the River keeps the view picker; its other tools are in the panel
           head, so the Workshop's other groups are left out there. -->
      <bx-toolbar class="wg-bar" data-testid="wg-bar" [label]="t().wgToolbar">
        <bx-toolbar-group data-testid="wg-pages" [label]="t().wgLayout">
          @for (v of viewPicks; track v.id) {
            <bx-icon-button
              #pick
              kind="toggle"
              size="sm"
              [attr.data-testid]="v.testid"
              [icon]="v.icon"
              [label]="v.label()"
              [on]="viewOn(v.id)"
              (pressed)="pickView(v.id); pick.on.set(viewOn(v.id))"
            />
          }
        </bx-toolbar-group>
        @if (mode() !== 'river') {
        <bx-toolbar-group [label]="t().wgViews">
          <bx-icon-button size="sm" data-testid="wg-collapse-all" icon="collapse-all" [label]="foldWords(t().wgCollapseAll)" [disabled]="noGroups()" (pressed)="foldAll(true)" />
          <bx-icon-button size="sm" data-testid="wg-expand-all" icon="expand-all" [label]="foldWords(t().wgExpandAll)" [disabled]="noGroups()" (pressed)="foldAll(false)" />
          <bx-icon-button
            kind="switch"
            size="sm"
            data-testid="wg-show-done"
            icon="show-done"
            [label]="t().wgShowDone"
            [on]="views().showDone"
            (pressed)="setViews({ showDone: !views().showDone })"
          />
          <bx-icon-button
            kind="switch"
            size="sm"
            data-testid="wg-hide-verify"
            icon="hide-to-verify"
            [label]="t().wgHideVerify"
            [on]="hideVerify()"
            (pressed)="toggleHideVerify()"
          />
        </bx-toolbar-group>
        <bx-toolbar-group [label]="t().wgCategories">
          <bx-icon-button
            kind="switch"
            size="sm"
            data-testid="wg-hide-owner"
            icon="owner-check"
            [label]="t().wgHideOwner"
            [on]="ownerHidden()"
            (pressed)="toggleOwnerSteps()"
          />
          @for (c of catPresent(); track c) {
            <bx-icon-button
              kind="toggle"
              size="sm"
              [attr.data-testid]="'wg-cat-hide-' + c"
              [icon]="c"
              [label]="t().wgHideCategory + ': ' + catWords()[c]"
              [on]="hiddenCats().includes(c)"
              (pressed)="toggleCategory(c)"
            />
          }
        </bx-toolbar-group>
        <bx-toolbar-group [label]="t().wgHighlight">
          @for (k of highlightModes; track k) {
            <bx-icon-button
              #hl
              kind="toggle"
              size="sm"
              [attr.data-testid]="'wg-hl-' + k"
              [icon]="k"
              [label]="t().wgHighlight + ': ' + (k === 'area' ? t().wgHighlightArea : k === 'record' ? t().wgHighlightRecord : t().wgHighlightChain)"
              [on]="highlight() === k"
              (pressed)="setHighlight(k); hl.on.set(true)"
            />
          }
        </bx-toolbar-group>
        <bx-toolbar-group [label]="t().wgLines">
          <bx-icon-button
            kind="switch"
            size="sm"
            data-testid="wg-lines-deps"
            icon="dependency-lines"
            [label]="t().wgLines + ': ' + t().wgLinesDependency"
            [on]="lines().dependency"
            [disabled]="!linesUsed()"
            (pressed)="toggleLines('dependency')"
          />
          <bx-icon-button
            kind="switch"
            size="sm"
            data-testid="wg-lines-flow"
            icon="flow-lines"
            [label]="t().wgLines + ': ' + t().wgLinesFlow"
            [on]="lines().flow"
            [disabled]="!linesUsed() || layoutChoice().kind === 'list'"
            (pressed)="toggleLines('flow')"
          />
        </bx-toolbar-group>
        <bx-toolbar-group class="wg-tools" data-testid="wg-tools" [label]="t().wgToolbarState">
        @if (picking() || pickAdded().length) {
          <span class="wg-pos-bar" data-testid="wg-pick-bar">
            @if (picking()) {
              <span aria-live="polite" data-testid="wg-pick-totals">{{ pickTotalsText() }}</span>
              <button
                type="button"
                class="wg-btn"
                data-testid="wg-prioritise"
                [disabled]="!picked().length"
                (click)="prioritise()"
              >
                {{ t().wgPrioritise }}
              </button>
              <button
                #bulkButton
                type="button"
                class="wg-btn"
                data-testid="wg-bulk"
                [disabled]="!picked().length"
                (click)="bulkOpen.set(true)"
              >
                {{ t().wgBulk }}
              </button>
              <!-- Beside its button: a sibling of the card menu would add a row to the layout's grid. -->
              <bx-menu
                data-testid="wg-bulk-menu"
                [items]="bulkItems()"
                [(open)]="bulkOpen"
                [anchor]="bulkButton"
                [label]="t().wgBulk"
                (chosen)="onBulk($event)"
              />
              @if (areas().length) {
                <button type="button" class="wg-btn" data-testid="wg-pick-areas" (click)="pickAreas()">
                  {{ t().wgPickAreas }}
                </button>
              }
              <button type="button" class="wg-btn" data-testid="wg-pick-clear" [disabled]="!picked().length" (click)="picked.set([])">
                {{ t().wgPickClear }}
              </button>
            }
            @if (bulkRefused()) {
              <span data-testid="wg-bulk-refused" role="status">{{ bulkRefused() }}</span>
            }
            @if (pickAdded().length) {
              <span data-testid="wg-pick-added" role="status">{{
                t().wgPickAdded.replace('{ids}', pickAdded().map(stepIdOf).join(', '))
              }}</span>
            }
          </span>
        }
        @if (runnerState(); as rs) {
          <span class="wg-pos-bar" data-testid="wg-runner-state" role="status">{{ rs }}</span>
        }
        <bx-draft-bar
          [compact]="true"
          [hasDraft]="!!positionsDraft.draft()"
          [busy]="positionsDraft.busy()"
          [commitDisabled]="!!prWaits()"
          [state]="positionsDraft.state()"
          [draftText]="prWaits() || t().wgPosDraftShort"
          [commitLabel]="t().wgPosCommit"
          [dropLabel]="t().liOrderDrop"
          [savingText]="t().liOrderSaving"
          [waitingText]="t().liOrderWaiting"
          [prUrls]="positionsDraft.prUrls()"
          [prLabel]="t().wgPosPr"
          [errorText]="positionsDraft.message()"
          barTestId="wg-pos-bar"
          commitTestId="wg-pos-bar-commit"
          dropTestId="wg-pos-bar-drop"
          (commit)="positionsDraft.commit()"
          (dropDraft)="positionsDraft.drop()"
        />
        <p class="wg-counts" data-testid="wg-counts" aria-live="polite">
          @let c = counts();
          <span>{{ countText(t().wgCountAll, c.total) }}</span>
          @if (c.shown.steps !== c.total.steps || c.shown.hours !== c.total.hours || c.shown.verify !== c.total.verify) {
            <span>{{ countText(t().wgCountShown, c.shown) }}</span>
          }
          @if (c.selected; as sel) {
            <span>{{ countText(t().wgCountSelected, sel) }}</span>
          }
        </p>
        <nerv-graph-picks [areas]="areaPicks()" [chain]="chainOf()" (areaOff)="areaOff.emit($event)" (chainOff)="refocus(chainOf()); chainOf.set('')" />
        @if (moveUsed()) {
          <button
            type="button"
            class="wg-btn"
            data-testid="wg-pick-mode"
            [attr.aria-pressed]="picking()"
            (click)="togglePicking()"
          >
            {{ t().wgPickMode }}
          </button>
        }
        @if (zoomUsed()) {
          <button type="button" class="wg-btn wg-zoom-fit" data-testid="wg-zoom-fit" [title]="t().wgZoomFitHint" (click)="fitZoom()">
            {{ t().wgZoomFit }}
          </button>
        }
        </bx-toolbar-group>
        }
      </bx-toolbar>
      }

      <div
        #view
        class="wg-view"
        data-testid="wg-view"
        data-bx-host
        [class.fill]="fill()"
        [style.max-height.px]="fill() && narrow() ? viewMax() : null"
      >
      @if (!graph().nodes.length || pickedNone()) {
        <p class="wg-empty">
          {{ doneNotListed() ? t().wgDoneNotListed.replace('{n}', '' + doneNotListed()) : t().wgEmpty }}
        </p>
      } @else if (mode() === 'list') {
        <div class="wg-list-wrap" data-testid="wg-list">
          @if (todo()) {
            <nerv-stall-alerts />
          }
          <label class="wg-bar-label">
            {{ t().wgListKind }}
            <select class="wg-btn" data-testid="wg-list-kind" [value]="listKind()" (change)="onListKind($event)">
              <option value="">{{ t().wgListAllKinds }}</option>
              <option value="not-scheduled">{{ t().wgTurnUnscheduled }} · {{ unscheduledHours() }} {{ t().wgHours }}</option>
              @for (k of listKinds(); track k) {
                <option [value]="k">{{ kindWord(k) }}</option>
              }
            </select>
          </label>
          <ng-template #turnRow let-n let-why="why" let-agent="agent">
                <button
                  type="button"
                  class="wg-node wg-list-row"
                  data-testid="wg-list-row"
                  [class.selected]="selectedId() === n.id"
                  [style.--wg-area]="areaColour(n)"
                  [attr.data-node-id]="n.id"
                  [attr.aria-haspopup]="'dialog'"
                  (click)="openNode(n.id, $event)"
                >
                  @let r = repoMark(graph().repos, n.repo);
                  <span class="wg-list-icon" aria-hidden="true">{{ r && r.mark !== r.name ? r.mark : '' }}</span>
                  <span class="wg-list-project">{{ r?.name ?? n.repo }}</span>
                  <span class="wg-node-id">{{ n.stepId }}</span>
                  <!-- An agent step skipped twice has no owner kind to name. -->
                  <span class="wg-list-kind"
                    >@if (!agent) {<span data-testid="owner-face" aria-hidden="true">{{ ownerFace(n.ownerKind) }}</span>
                    {{ kindWord(n.ownerKind ?? '') }}}</span
                  >
                  <span class="wg-node-title" [title]="n.title">@for (part of titleParts(n.title); track $index) {@if (part.mark) {<mark>{{ part.text }}</mark>} @else {{{ part.text }}}}</span>
                  <span class="wg-list-area">{{ areaName(n) }}</span>
                  <span class="wg-node-meta">{{ n.ownerHours === null ? '' : n.ownerHours + ' ' + t().wgHours }}</span>
                  @if (why) {
                    <span class="wg-turn-why">{{ why }}</span>
                  }
                </button>
                @if (turnSessions().get(n.id); as s) {
                  <span class="wg-turn-sess bx-cluster bx-gap-2" data-testid="wg-turn-session">
                    @if (s.missed; as m) {
                      <span class="wg-turn-missed" data-testid="wg-turn-missed"
                        ><span aria-hidden="true">⚠</span> {{ t().wgTurnMissed }}
                        <time aria-hidden="true" [attr.datetime]="m" [title]="day(m).full">{{ day(m).short }}</time
                        ><span class="bx-sr-only">{{ day(m).full }}</span></span
                      >
                    }
                    <span>{{ s.kept ? t().wgTurnSession : t().wgTurnUnscheduled + ' · ' + t().wgTurnProposed }}</span>
                    <time
                      aria-hidden="true"
                      [attr.datetime]="s.day + 'T' + sessionTime"
                      [title]="day(s.day).full + ' ' + sessionTime"
                      >{{ day(s.day).short }} {{ sessionTime }}</time
                    ><span class="bx-sr-only">{{ day(s.day).full }} {{ sessionTime }}</span>
                    @if (!s.kept) {
                      <button type="button" class="wg-btn" data-testid="wg-turn-keep" (click)="keepSession(n.id, s.day)">
                        {{ t().tlKeep }}<span class="bx-sr-only"> {{ n.stepId }}</span>
                      </button>
                    }
                    <input
                      type="date"
                      class="wg-btn"
                      [value]="s.day"
                      [attr.aria-label]="t().wgTurnDayFor + ' ' + n.stepId"
                      (change)="pickSession(n.id, $event)"
                    />
                  </span>
                }
                @if (turnPaste().get(n.id); as paste) {
                  <!-- The step's text to paste stays on its row: one code block per text, with a copy button. -->
                  <bx-disclosure class="wg-turn-paste" data-testid="wg-turn-paste">
                    <span bx-disclosure-summary>{{ t().agPaste }}<span class="bx-sr-only"> {{ n.stepId }}</span></span>
                    @for (c of paste; track c) {
                      <bx-copy-block [text]="c" [copyLabel]="t().pasteCopy" [copiedLabel]="t().pasteCopied" />
                    }
                  </bx-disclosure>
                }
          </ng-template>
          <!-- A step its queue skipped twice in a row waits on the owner, with the latest skip's reason. -->
          @if (turnSkipped().length) {
            <bx-disclosure data-testid="wg-turn-skipped" [summary]="t().wgTurnSkipped + ' (' + turnSkipped().length + ')'" [open]="true">
              <ul class="wg-list wg-turn-cards" [attr.aria-label]="t().wgTurnSkipped">
                @for (s of turnSkipped(); track s.node.id) {
                  <li><ng-container *ngTemplateOutlet="turnRow; context: { $implicit: s.node, agent: true, why: t().wgTurnSkippedWhy.replace('{reason}', s.reason ?? t().wgTurnSkippedNoReason) }" /></li>
                }
              </ul>
            </bx-disclosure>
          }
          <bx-disclosure
            data-testid="wg-turn-now"
            [summary]="t().wgTurnNow + ' (' + turn().now.length + ')'"
            [open]="turnNowOpen()"
            (openChange)="setTurnNowOpen($event)"
          >
            <ul class="wg-list wg-turn-cards" data-testid="wg-turn-now-list" [attr.aria-label]="t().wgTurnNow">
              @for (n of turn().now; track n.id) {
                <li><ng-container *ngTemplateOutlet="turnRow; context: { $implicit: n, why: slackShort(n) }" /></li>
              } @empty {
                <li class="wg-empty">{{ t().liNothing }}</li>
              }
            </ul>
          </bx-disclosure>
          <ng-template #turnCard let-c>
            @let n = turnCards().get(c.id)!;
            @let r = repoMark(graph().repos, n.repo);
            <span class="wg-tc" [style.--wg-area]="areaColour(n)"
              ><span class="wg-tc-line"
                ><span aria-hidden="true">{{ r && r.mark !== r.name ? r.mark : '' }}</span
                ><span class="wg-list-project">{{ r?.name ?? n.repo }}</span>&ngsp;<span class="wg-node-id">{{ n.stepId }}</span></span
              >&ngsp;<span class="wg-tc-title">{{ n.title }}</span>&ngsp;<span class="wg-tc-line wg-tc-muted"
                >@if (n.ownerKind) {<span data-testid="owner-face" aria-hidden="true">{{ ownerFace(n.ownerKind) }} </span>}{{ turnWhy(n) }}</span
              ></span
            >
          </ng-template>
          @if (turn().waiting.length) {
            <bx-disclosure data-testid="wg-turn-waiting" [summary]="t().wgTurnWaiting + ' (' + turn().waiting.length + ')'">
              @let wl = turnGraphs().waiting;
              @if (wl.edges.length) {
                <bx-work-graph
                  class="wg-turn-graph"
                  [label]="t().wgTurnWaiting"
                  [nodes]="wl.nodes"
                  [edges]="wl.edges"
                  [highlight]="wl.dim"
                  [labels]="bxLabels()"
                  [nodeTemplate]="turnCard"
                  [selectable]="false"
                  [menu]="false"
                  (nodeOpen)="openKeepingFocus($event)"
                />
              } @else {
                <ul class="wg-list wg-turn-cards" [attr.aria-label]="t().wgTurnWaiting">
                  @for (w of turn().waiting; track w.node.id) {
                    <li><ng-container *ngTemplateOutlet="turnRow; context: { $implicit: w.node, why: waitWhy(w.node, w.waitsOn) }" /></li>
                  }
                </ul>
              }
            </bx-disclosure>
          }
          @if (turn().blocked.length) {
            <bx-disclosure data-testid="wg-turn-blocked" [summary]="t().wgTurnBlocked + ' (' + turn().blocked.length + ')'">
              @let bl = turnGraphs().blocked;
              @if (bl.edges.length) {
                <bx-work-graph
                  class="wg-turn-graph"
                  [label]="t().wgTurnBlocked"
                  [nodes]="bl.nodes"
                  [edges]="bl.edges"
                  [highlight]="bl.dim"
                  [labels]="bxLabels()"
                  [nodeTemplate]="turnCard"
                  [selectable]="false"
                  [menu]="false"
                  (nodeOpen)="openKeepingFocus($event)"
                />
              } @else {
                <ul class="wg-list wg-turn-cards" [attr.aria-label]="t().wgTurnBlocked">
                  @for (n of turn().blocked; track n.id) {
                    <li><ng-container *ngTemplateOutlet="turnRow; context: { $implicit: n, why: n.block ? blockWords(n.block) : '' }" /></li>
                  }
                </ul>
              }
            </bx-disclosure>
          }
        </div>
      } @else if (mode() === 'timeline') {
        <!-- every step the filters leave -->
        <nerv-timeline
          [nodes]="filtered()"
          [allNodes]="graph().nodes"
          [goal]="graph().goal"
          [repos]="graph().repos"
          [areas]="areaList()"
          [expanded]="views().expanded"
          [jobs]="jobs()"
          (stepOpen)="openKeepingFocus($event)"
        />
      } @else if (mode() === 'river') {
        <nerv-river
          [dependencyLines]="riverLines()"
          (dependencyLinesChange)="keepRiverLines($event)"
          [nodes]="graph().nodes"
          [metDone]="metDone()"
          [repos]="graph().repos"
          [jobs]="jobs()"
          [atLanding]="riverAtLanding()"
          [step]="riverStep() ? { name: refLabel(selectedId()), body: stepBody } : null"
          (stepClose)="closePanel()"
          (stepOpen)="openKeepingFocus($event)"
        />
      } @else if (mode() === 'backlog') {
        <nerv-backlog [graph]="graph()" (stepOpen)="openKeepingFocus($event)" />
      } @else if (mode() === 'tree') {
        <div class="wg-tree-wrap" data-testid="wg-tree">
          <div class="wg-legend"><ng-container *ngTemplateOutlet="groupByTpl" /></div>
          <nerv-window-line [line]="windowText()" [missing]="notShown()" />
          <ng-container *ngTemplateOutlet="catLegendTpl" />
          <ul class="wg-tree" [attr.aria-label]="t().wgViewTree">
            @for (r of treeDrawn(); track r.key) {
              <li
                class="wg-tree-row"
                [style.padding-inline-start.px]="r.depth * 18"
                [class.wg-drop]="dropOn() === r.key"
                [attr.draggable]="treeDraggable(r) ? 'true' : null"
                (dragstart)="treeDragStart($event, r)"
                (dragover)="treeDragOver($event, r)"
                (dragleave)="dropOn.set('')"
                (drop)="treeDrop($event, r)"
                (dragend)="treeDragEnd()"
              >
                @if (r.kind === 'node') {
                  <span class="wg-tree-gap" aria-hidden="true"></span>
                  <button
                    type="button"
                    class="wg-node wg-tree-card"
                    [class.critical]="r.critical"
                    [class.selected]="selectedId() === r.node.id"
                    [attr.data-node-id]="r.node.id"
                    [attr.data-state]="r.node.state"
                    [class.lineage]="inLineage(r.node.id) === true"
                    [class.dim]="inLineage(r.node.id) === false"
                    [class.needs]="roleOf(r.node.id) === 'needs'"
                    [class.waits]="roleOf(r.node.id) === 'waits'"
                    [class.outside]="outside(r.node)"
                    [attr.aria-haspopup]="'dialog'"
                    (click)="openNode(r.node.id, $event)"
                    (contextmenu)="menuAt($event, r.node)"
                    (keydown)="menuKey($event, r.node)"
                    (pointerdown)="pressStart($event, r.node)"
                    (pointerup)="pressEnd()"
                    (pointercancel)="pressEnd()"
                    (pointerleave)="pressEnd()"
                    (focus)="hover.show(r.node.id)"
                    (blur)="hover.clear()"
                    (mouseenter)="hover.show(r.node.id)"
                    (mouseleave)="hover.leave()"
                  >
                    <span class="wg-tree-dot" aria-hidden="true"></span>
                    @if (r.critical) {
                      <span class="wg-tree-star" aria-hidden="true" [attr.title]="t().wgCritical"></span>
                      <span class="wg-sr">{{ t().wgCritical }}</span>
                    }
                    @if (r.node.category; as c) {
                      <bx-icon class="wg-cat" data-testid="wg-cat" [name]="c" [label]="catWords()[c]" [attr.title]="catWords()[c]" />
                    }<nerv-step-tier bars [tier]="r.node.tier" /><span class="wg-node-id">{{ r.node.id }}</span>
                    <span class="wg-node-title" [attr.title]="r.node.title">@for (part of titleParts(r.node.title); track $index) {@if (part.mark) {<mark>{{ part.text }}</mark>} @else {{{ part.text }}}}</span>
                    @if (roleOf(r.node.id); as role) {
                      <span class="wg-role" data-testid="wg-role">{{
                        role === 'needs' ? t().wgRoleNeeded : t().wgRoleWaits
                      }}</span>
                    }
                    <span class="wg-node-meta">{{ nodeHours(r.node) }}</span>
                    @if (macroShort(r.node); as m) {
                      <span class="wg-macro" data-testid="wg-macro" [attr.title]="macroFull(r.node)" aria-hidden="true">{{ m }}</span>
                      <span class="wg-sr">{{ macroFull(r.node) }}</span>
                    }
                    @if (queues().get(r.node.id); as q) {
                      <span class="wg-queue" data-testid="wg-queue"><bx-icon name="runner" />{{ queueWord(q) }}</span>
                    }
                    @if (working().get(r.node.id); as w) {
                      <span class="wg-working" data-testid="wg-working" [attr.title]="workingFull(w)" aria-hidden="true"
                        ><span>▶</span> {{ workingShort(w) }}</span
                      >
                      <span class="wg-sr">{{ workingFull(w) }}</span>
                    }
                    <span class="wg-sr">{{ stateWord(r.node.state) }}</span>
                  </button>
                  @if (r.node.state !== 'done') {
                    <span class="wg-move wg-move-row" data-testid="wg-move" role="group" [attr.aria-label]="t().wgMove + ' ' + r.node.stepId">
                      <bx-icon-button
                        size="sm"
                        data-testid="wg-move-earlier"
                        icon="chevron-up"
                        [label]="t().wgMoveEarlier + ' ' + r.node.stepId"
                        [disabled]="!canMove(r.node.id, -1)"
                        (pressed)="move(r.node.id, -1)"
                      />
                      <bx-icon-button
                        size="sm"
                        data-testid="wg-move-later"
                        icon="chevron-down"
                        [label]="t().wgMoveLater + ' ' + r.node.stepId"
                        [disabled]="!canMove(r.node.id, 1)"
                        (pressed)="move(r.node.id, 1)"
                      />
                      <bx-icon-button
                        size="sm"
                        data-testid="wg-menu"
                        icon="more"
                        [label]="t().wgMenu + ' ' + r.node.stepId"
                        (click)="menuFrom($event, r.node.id)"
                      />
                    </span>
                  }
                } @else if (r.kind === 'group') {
                  <button
                    type="button"
                    class="wg-btn wg-tree-group"
                    data-testid="wg-tree-group"
                    [attr.data-key]="r.key"
                    [class.critical]="r.critical"
                    [attr.aria-expanded]="r.expanded"
                    [attr.title]="r.level === 'project' ? t().wgTreeProjectNoMove : null"
                    (click)="toggleTree(r.key)"
                  >
                    <span class="wg-tree-chev" [class.open]="r.expanded" aria-hidden="true"></span>
                    @if (r.critical) {
                      <span class="wg-tree-star" aria-hidden="true" [attr.title]="t().wgCritical"></span>
                      <span class="wg-sr">{{ t().wgCritical }}</span>
                    }
                    {{ groupName(r) }} · {{ groupText(r) }}
                  </button>
                  @if (r.level !== 'project' && r.open) {
                    <span
                      class="wg-move wg-move-row"
                      data-testid="wg-tree-move"
                      role="group"
                      [attr.data-key]="r.key"
                      [attr.aria-label]="t().wgMove + ' ' + r.name"
                    >
                      <bx-icon-button
                        size="sm"
                        data-testid="wg-move-earlier"
                        icon="chevron-up"
                        [label]="t().wgMoveEarlier + ' ' + r.name"
                        [disabled]="!canMoveGroup(r, -1)"
                        (pressed)="moveGroup(r, -1)"
                      />
                      <bx-icon-button
                        size="sm"
                        data-testid="wg-move-later"
                        icon="chevron-down"
                        [label]="t().wgMoveLater + ' ' + r.name"
                        [disabled]="!canMoveGroup(r, 1)"
                        (pressed)="moveGroup(r, 1)"
                      />
                    </span>
                  }
                } @else {
                  <button
                    type="button"
                    class="wg-btn wg-tree-group"
                    data-testid="wg-tree-done"
                    [attr.aria-expanded]="r.expanded"
                    (click)="toggleTree(r.key)"
                  >
                    {{ r.expanded ? '▾' : '✓' }} {{ t().wgTreeDone.replace('{count}', '' + r.count) }}
                  </button>
                }
              </li>
            }
          </ul>
          @if (treeDrawn().length < tree().length) {
            <nerv-more-rows [drawn]="treeDrawn().length" (near)="treeRows.set(treeRows() + pageSize)" />
          }
        </div>
      } @else {
        <nerv-window-line [line]="windowText()" [missing]="notShown()" />
          <ng-container *ngTemplateOutlet="catLegendTpl" />
          @if (layoutChoice().kind === 'treemap' || layoutChoice().kind === 'matrix') {
          <div class="wg-legend" data-testid="wg-legend">
            @if (working().size) {
              <span class="wg-working-legend" data-testid="wg-working-legend"><span aria-hidden="true">▶</span> {{ t().wgWorkingLegend }}</span>
            }
            @if (layoutChoice().kind === 'treemap') {
              <nav class="wg-group wg-crumbs" [attr.aria-label]="t().wgTreemapPath">
                <button
                  type="button"
                  class="wg-btn"
                  data-testid="wg-tm-crumb"
                  [attr.aria-current]="treemapPath().length ? null : 'location'"
                  (click)="treemapPath.set([])"
                >
                  {{ t().wgTreemapAll }}
                </button>
                @for (k of treemapPath(); track k; let i = $index) {
                  <span aria-hidden="true">›</span>
                  <button
                    type="button"
                    class="wg-btn"
                    data-testid="wg-tm-crumb"
                    [attr.aria-current]="i === treemapPath().length - 1 ? 'location' : null"
                    (click)="treemapPath.set(treemapPath().slice(0, i + 1))"
                  >
                    {{ crumbText(i, k) }}
                  </button>
                }
              </nav>
              <ng-container *ngTemplateOutlet="groupByTpl" />
              <label class="wg-bar-label">
                {{ t().wgTmColour }}
                <select class="wg-btn" data-testid="wg-tm-colour" [value]="layoutChoice().colour" (change)="onTreemapColour($event)">
                  <option value="project">{{ t().wgByProject }}</option>
                  <option value="area">{{ t().wgByArea }}</option>
                  <option value="category">{{ t().wgByCategory }}</option>
                </select>
              </label>
              <label class="wg-bar-label">
                {{ t().wgTmSize }}
                <select class="wg-btn" data-testid="wg-tm-size" [value]="layoutChoice().size" (change)="onTreemapSize($event)">
                  <option value="hours">{{ t().wgTmHours }}</option>
                  <option value="steps">{{ t().wgTmSteps }}</option>
                </select>
              </label>
              @if (treemapLegend().length) {
                <ul class="wg-tm-legend" data-testid="wg-tm-legend" [attr.aria-label]="t().wgTmLegend">
                  @for (l of treemapLegend(); track l.key) {
                    <li>
                      <span class="wg-tm-swatch" aria-hidden="true" [style.background]="l.colour"></span>
                      @if (l.icon) {
                        <bx-icon class="wg-cat" [name]="l.icon" [label]="l.name" />
                      }
                      {{ l.name }}
                    </li>
                  }
                </ul>
              }
            }
            @if (layoutChoice().kind === 'matrix') {
              <label class="wg-bar-label">
                {{ t().wgMatrixRows }}
                <select class="wg-btn" data-testid="wg-matrix-rows" [value]="layoutChoice().rows" (change)="onMatrix('rows', $event)">
                  <option value="area">{{ t().wgByArea }}</option>
                  <option value="project">{{ t().wgByProject }}</option>
                  <option value="queue">{{ t().wgFilterQueue }}</option>
                  <option value="lane">{{ t().wgFilterLane }}</option>
                  <option value="macro">{{ t().wgFilterMacro }}</option>
                </select>
              </label>
              <label class="wg-bar-label">
                {{ t().wgMatrixCols }}
                <select class="wg-btn" data-testid="wg-matrix-cols" [value]="layoutChoice().cols" (change)="onMatrix('cols', $event)">
                  <option value="state">{{ t().wgByState }}</option>
                  <option value="kanban">{{ t().wgKanban }}</option>
                </select>
              </label>
            }
          </div>
          }
          <div #wrap class="wg-canvas-wrap" data-testid="wg-svg-wrap" (wheel)="onWheel($event)" (keydown)="onZoomKey($event)">
            <div class="wg-zoom-box" [style.width.px]="layout().width * zoom()" [style.height.px]="layout().height * zoom()">
            <div
              #stage
              class="wg-stage"
              data-testid="wg-stage"
              role="group"
              [attr.aria-label]="t().wgTabGraph + ' (' + graph().nodes.length + ')'"
              [attr.data-lines]="lineCount()"
              [attr.data-highlight]="highlightCount()"
              [style.width.px]="layout().width"
              [style.height.px]="layout().height"
              [style.transform]="'scale(' + zoom() + ')'"
            >
              <canvas
                #edges
                class="wg-svg"
                aria-hidden="true"
                [attr.width]="seen().width * pixelRatio()"
                [attr.height]="seen().height * pixelRatio()"
                [style.width.px]="seen().width"
                [style.height.px]="seen().height"
                [style.left.px]="seen().x"
                [style.top.px]="seen().y"
              ></canvas>

              @for (h of layout().heads; track h.kind + ' ' + h.key) {
                @if (h.kind === 'row' || h.kind === 'col') {
                  <div
                    [class]="'wg-head wg-head-' + h.kind"
                    [class.folded]="isFolded(h)"
                    [attr.data-testid]="'wg-head-' + h.kind"
                    [attr.data-key]="h.key"
                    [style.left.px]="h.x"
                    [style.top.px]="h.y"
                    [style.width.px]="h.width"
                    [style.height.px]="h.height"
                  >
                    @if (layoutChoice().kind === 'matrix') {
                      <bx-icon-button
                        size="sm"
                        class="wg-fold"
                        data-testid="wg-fold"
                        [icon]="foldIcon(h)"
                        [label]="(isFolded(h) ? t().wgUnfold : t().wgFold).replace('{name}', headText(h))"
                        (pressed)="toggleFold(h)"
                      />
                    }
                    <span class="wg-head-text">
                      @if (headMark(h); as m) {
                        <span aria-hidden="true">{{ m }}</span>
                      }
                      {{ headText(h) }}</span
                    >
                    @if (h.kind === 'col' && h.key === 'verify' && hiddenVerify(); as n) {
                      <span class="wg-done-hidden"
                        >{{ t().wgDoneHidden.replace('{n}', '' + n) }}
                        <button type="button" class="wg-btn" data-testid="wg-verify-show" (click)="toggleHideVerify()">
                          {{ t().wgShowVerify }}
                        </button></span
                      >
                    }
                    @if (h.kind === 'col' && h.key === 'done' && hiddenDone(); as n) {
                      <span class="wg-done-hidden"
                        >{{ t().wgDoneHidden.replace('{n}', '' + n) }}
                        <button type="button" class="wg-btn" data-testid="wg-done-show" (click)="setViews({ showDone: true })">
                          {{ t().wgShowDone }}
                        </button></span
                      >
                    }
                  </div>
                } @else {
                  <button
                    type="button"
                    [class]="'wg-head wg-drill wg-head-' + h.kind"
                    [attr.data-testid]="'wg-head-' + h.kind"
                    [attr.data-key]="h.key"
                    [style.--wg-tm-colour]="treemapColour(h)"
                    [attr.title]="headText(h)"
                    [attr.aria-label]="headText(h)"
                    [style.left.px]="h.x"
                    [style.top.px]="h.y"
                    [style.width.px]="h.width"
                    [style.height.px]="h.height"
                    (click)="treemapPath.set([...treemapPath(), h.key])"
                  >
                    @if (headFits(h)) {
                      <span class="wg-head-text">
                        @if (headMark(h); as m) {
                          <span aria-hidden="true">{{ m }}</span>
                        }
                        {{ headText(h) }}</span
                      >
                    }
                  </button>
                }
              }
              @for (r of layout().recaps; track r.row + ' ' + r.col) {
                <button
                  type="button"
                  class="wg-fold-recap"
                  data-testid="wg-recap"
                  [attr.data-row]="r.row"
                  [attr.data-col]="r.col"
                  [style.left.px]="r.x"
                  [style.top.px]="r.y"
                  [style.width.px]="r.width"
                  [style.height.px]="r.height"
                  [attr.title]="foldRecapText(r)"
                  (click)="unfold(r)"
                >
                  <span class="wg-sr">{{ t().wgRecapOpen }}</span>
                  <span>{{ t().wgRecapSteps.replace('{n}', '' + r.steps) }}</span>
                  @if (r.agentHours) {
                    <span>{{ r.agentHours }} {{ t().wgHours }}</span>
                  }
                  @if (r.ownerHours) {
                    <span>{{ t().wgRecapOwner.replace('{h}', '' + r.ownerHours) }}</span>
                  }
                  @if (r.ownerChecks) {
                    <span>{{ t().wgRecapChecks.replace('{n}', '' + r.ownerChecks) }}</span>
                  }
                </button>
              }
              @for (p of treemapTiles(); track p.node.id) {
                <bx-step-card
                  size="box"
                  class="wg-tile"
                  [item]="tileItem(p.node)"
                  [selected]="selectedId() === p.node.id"
                  [highlight]="tileHighlight(p.node)"
                  [attr.data-node-id]="p.node.id"
                  [style.--wg-tm-colour]="treemapColour(p.node) ?? areaColour(p.node)"
                  [style.left.px]="p.x"
                  [style.top.px]="p.y"
                  [style.width.px]="p.width"
                  [style.height.px]="p.height"
                  (click)="openNode(p.node.id, $event)"
                  (keydown)="onNodeKey($event, p.node.id)"
                  (focusin)="hover.show(p.node.id)"
                  (mouseenter)="hover.show(p.node.id)"
                  (mouseleave)="hover.leave()"
                />
              }
              @for (p of cards(); track p.node.id) {
                @if (folds().heads.get(p.node.id); as steps) {
                <button
                  type="button"
                  class="wg-node wg-node-box wg-area-head"
                  data-testid="wg-area-head"
                  aria-expanded="false"
                  [attr.data-area-head]="p.node.id"
                  (keydown)="onNodeKey($event, p.node.id)"
                  (focus)="focusedCard.set(p.node.id)"
                  [style.--wg-area]="areaColour(p.node)"
                  [style.left.px]="p.x"
                  [style.top.px]="p.y"
                  [style.width.px]="p.width"
                  [style.--wg-card-h.px]="p.height"
                  (click)="reveal(steps[0]!.id, true)"
                >
                  @let repo = repoMark(graph().repos, p.node.repo);
                  <span class="wg-node-top"
                    ><span class="wg-tree-chev" aria-hidden="true"></span><span class="wg-sr">{{ repo.name }}</span
                    ><span class="wg-repo" aria-hidden="true">{{ repo.mark }}</span></span
                  >
                  <span class="wg-node-title">{{ p.node.title }}</span>
                  <span class="wg-node-time">{{ stepsText(steps) }}</span>
                </button>
                } @else {
                @if (picking() && moveUsed() && p.node.state !== 'done') {
                  @let n = pickNumber(p.node.id);
                  <label
                    class="wg-pick"
                    data-testid="wg-pick"
                    (focusin)="focusedCard.set(p.node.id)"
                    [style.left.px]="layoutChoice().kind === 'list' ? null : p.x + 4"
                    [style.right.px]="layoutChoice().kind === 'list' ? layout().width - p.x - p.width + moveW() + 4 : null"
                    [style.top.px]="p.y + p.height - (listCoarse() ? 40 : 28)"
                  >
                    <input
                      type="checkbox"
                      [checked]="n > 0"
                      [attr.aria-label]="t().wgPick + ' ' + p.node.stepId"
                      (click)="pickClick($event, p.node.id)"
                    />
                    @if (n > 0) {
                      <span class="wg-pick-n" data-testid="wg-pick-n">{{ n }}</span>
                    }
                  </label>
                }
                @if (moveUsed() && p.node.state !== 'done') {
                  @let side = layoutChoice().kind === 'matrix';
                  <span
                    class="wg-move"
                    data-testid="wg-move"
                    (focusin)="focusedCard.set(p.node.id)"
                    role="group"
                    [attr.aria-label]="t().wgMove + ' ' + p.node.stepId"
                    [style.left.px]="p.x + p.width - moveW()"
                    [style.top.px]="p.y + p.height - (listCoarse() ? 48 : 28)"
                  >
                    <bx-icon-button
                      size="sm"
                      data-testid="wg-move-earlier"
                      [icon]="side ? 'chevron-left' : 'chevron-up'"
                      [label]="t().wgMoveEarlier + ' ' + p.node.stepId"
                      [disabled]="!canMove(p.node.id, -1)"
                      (pressed)="move(p.node.id, -1)"
                    />
                    <bx-icon-button
                      size="sm"
                      data-testid="wg-move-later"
                      [icon]="side ? 'chevron-right' : 'chevron-down'"
                      [label]="t().wgMoveLater + ' ' + p.node.stepId"
                      [disabled]="!canMove(p.node.id, 1)"
                      (pressed)="move(p.node.id, 1)"
                    />
                    <bx-icon-button
                      size="sm"
                      data-testid="wg-menu"
                      icon="more"
                      [label]="t().wgMenu + ' ' + p.node.stepId"
                      (click)="menuFrom($event, p.node.id)"
                    />
                  </span>
                }
                <button
                  type="button"
                  class="wg-node wg-node-box"
                  [class.wg-row]="layoutChoice().kind === 'list'"
                  [class.critical]="p.node.onCriticalPath"
                  [class.selected]="selectedId() === p.node.id"
                  [class.lineage]="inLineage(p.node.id) === true"
                  [class.dim]="inLineage(p.node.id) === false"
                  [class.needs]="roleOf(p.node.id) === 'needs'"
                  [class.waits]="roleOf(p.node.id) === 'waits'"
                  [class.outside]="outside(p.node)"
                  [class.waiting]="!!waitingWords(p.node)"
                  [attr.data-node-id]="p.node.id"
                  [attr.data-state]="p.node.state"
                  [attr.data-critical]="p.node.onCriticalPath ? 'true' : 'false'"
                  [style.--wg-area]="areaColour(p.node)"
                  [style.left.px]="p.x"
                  [style.top.px]="p.y"
                  [style.width.px]="p.width"
                  [style.--wg-card-h.px]="p.height"
                  [style.padding-inline-end.px]="layoutChoice().kind === 'list' ? 8 + listControls() : null"
                  [attr.aria-haspopup]="'dialog'"
                  [attr.title]="recapText(p.node) + startTip(p.node)"
                  (click)="openNode(p.node.id, $event)"
                  (contextmenu)="menuAt($event, p.node)"
                  (pointerdown)="pressStart($event, p.node)"
                  (pointerup)="pressEnd()"
                  (pointercancel)="pressEnd()"
                  (pointerleave)="pressEnd()"
                  (keydown)="onNodeKey($event, p.node.id)"
                  (focus)="focusedCard.set(p.node.id); hover.show(p.node.id)"
                  (mouseenter)="hover.show(p.node.id)"
                  (mouseleave)="hover.leave()"
                >
                  <span
                    class="wg-rank"
                    [attr.title]="t().wgRank + ' ' + (rankOf().get(p.node.id) ?? p.rank)"
                    [attr.aria-label]="t().wgRank + ' ' + (rankOf().get(p.node.id) ?? p.rank)"
                    >{{ rankOf().get(p.node.id) ?? p.rank }}</span
                  >
                  @if (roleOf(p.node.id); as role) {
                    <span class="wg-role" data-testid="wg-role">{{
                      role === 'needs' ? t().wgRoleNeeded : t().wgRoleWaits
                    }}</span>
                  }
                  <span class="wg-node-top">
                    @if (skin() === 'eva-skill-tree') {
                      <svg class="wg-eva-glyph" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                        @switch (p.node.state) {
                          @case ('done') {
                            <rect class="wg-glyph-frame" x="1" y="1" width="14" height="14" rx="1" />
                            <path class="wg-glyph-mark" d="M 4 8 L 7 11 L 12 5" />
                          }
                          @case ('available') {
                            <polygon class="wg-glyph-mark" points="8,1 15,8 8,15 1,8" />
                          }
                          @case ('locked') {
                            <rect class="wg-glyph-frame" x="2" y="6" width="12" height="9" rx="1" />
                            <path class="wg-glyph-mark" d="M 5 6 V 4 A 3 3 0 0 1 11 4 V 6" />
                          }
                          @case ('blocked') {
                            <polygon class="wg-glyph-frame" points="8,1 15,14 1,14" />
                            <line class="wg-glyph-mark" x1="8" y1="5" x2="8" y2="10" />
                          }
                        }
                      </svg>
                    }
                    @if (skin() !== 'eva-skill-tree') {
                      <span class="wg-tree-dot" aria-hidden="true"></span>
                    }
                    @let repo = repoMark(graph().repos, p.node.repo);
                    <span class="wg-sr">{{ repo.name }}</span>
                    <span class="wg-repo" aria-hidden="true">{{ repo.mark }}</span>
                    @if (p.node.category; as c) {
                      <bx-icon class="wg-cat" data-testid="wg-cat" [name]="c" [label]="catWords()[c]" [attr.title]="catWords()[c]" />
                    }<nerv-step-tier bars [tier]="p.node.tier" />
                    <span class="wg-node-id">{{ p.node.stepId }}</span>
                    @if (areaPos().get(p.node.id); as k) {
                      @let place = t().wgAreaPos.replace('{n}', '' + k.n).replace('{of}', '' + k.of);
                      <span class="wg-area-pos" [attr.title]="place"
                        ><span aria-hidden="true">{{ k.n }}/{{ k.of }}</span><span class="wg-sr">{{ place }}</span></span
                      >
                    }
                    @if (notes().has(p.node.id)) {
                      <span class="wg-note-mark" data-testid="wg-note-mark" [attr.title]="t().wgNoted"
                        ><span aria-hidden="true">✎</span><span class="wg-sr">{{ t().wgNoted }}</span></span
                      >
                    }
                    <span class="wg-node-meta"><span role="img" [attr.aria-label]="t().wgOwnTime">⏱</span> {{ nodeHours(p.node) }}</span>
                  </span>
                  <span class="wg-node-title" aria-hidden="true" [attr.title]="p.node.title">@for (part of titleParts(p.node.title); track $index) {@if (part.mark) {<mark>{{ part.text }}</mark>} @else {{{ part.text }}}}@if (layoutChoice().kind === 'list' && rowRecap(p.node, p.width - listControls()); as r) {<span class="wg-row-recap" data-testid="wg-row-recap"> · {{ r }}</span>}</span>
                  <!-- The wait before it and the slack on a line of their own, so the top line keeps the hours whole. -->
                  @if (startsShort(p.node) || prereqShort(p.node) || slackShort(p.node) || cardWorking(p.node.id) || queues().has(p.node.id) || macroShort(p.node) || p.node.runner) {
                    <span class="wg-node-time" aria-hidden="true">
                      @if (macroShort(p.node); as m) {
                        <span class="wg-macro" data-testid="wg-macro" [attr.title]="macroFull(p.node)">{{ m }}</span>
                      }
                      @if (queues().get(p.node.id); as q) {
                        <span class="wg-queue" data-testid="wg-queue"><bx-icon name="runner" />{{ queueWord(q) }}</span>
                      }
                      @if (p.node.runner; as rn) {
                        <span class="wg-queue" data-testid="wg-runner" [attr.title]="t().wgRunner + ': ' + rn">{{ rn }}</span>
                      }
                      @if (runnerPending().has(p.node.id)) {
                        <span class="wg-queue" data-testid="wg-runner-pending">{{ t().wgRunnerPendingOk }}</span>
                      }
                      @if (cardWorking(p.node.id); as w) {
                        <span class="wg-working" data-testid="wg-working" [attr.title]="workingFull(w)"
                          ><span aria-hidden="true">▶</span> {{ workingShort(w) }}</span
                        >
                      }
                      @if (startsShort(p.node); as s) {
                        <span class="wg-starts">{{ s }}</span>
                      }
                      @if (prereqShort(p.node); as r) {
                        <span class="wg-prereq">{{ r }}</span>
                      }
                      @if (slackShort(p.node); as k) {
                        <span class="wg-slack">{{ k }}</span>
                      }
                    </span>
                  }
                  @if (lateNotes.cards().get(p.node.id); as w) { <span class="wg-late" data-testid="wg-late">{{ w }}</span> }
                  @if (layoutChoice().kind === 'list') {
                    <span class="wg-row-state" aria-hidden="true">{{ stateWord(p.node.state) }}</span>
                  }
                  <span class="wg-sr"
                    >{{ p.node.title }} · {{ stateWord(p.node.state) }}@if (macroShort(p.node)) { · {{ macroFull(p.node) }}}@if (queues().get(p.node.id); as q) { · {{ queueWord(q) }}} · {{ startsLong(p.node) }} · {{ slackLong(p.node) }}@if (
                      working().get(p.node.id);
                      as w
                    ) {
                      · {{ workingFull(w) }}
                    }</span
                  >
                </button>
                }
              }
            </div>
            </div>
          </div>
      }
      </div>

      @if (!riverStep() && selectedNode(); as sel) {
        <!-- The step details are Bricks' side sheet (the owner's choice A), full screen on a phone; beside the River its dock's panel. -->
        <bx-dialog
          class="wg-sheet"
          side
          [open]="true"
          [label]="sel.title"
          [resizeLabel]="t().wgPanelResize"
          (closed)="closePanel()"
        >
          <ng-container [ngTemplateOutlet]="stepBody" />
        </bx-dialog>
      }
      <ng-template #stepBody>
        @if (selectedNode(); as sel) {
          <div #panel class="wg-detail wg-panel" data-testid="wg-detail" tabindex="-1">
            <div class="wg-detail-head" data-testid="wg-detail-head">
              <div class="wg-detail-meta">
                @let r = repoMark(graph().repos, sel.repo);
                <span class="wg-detail-id-wrap">
                  <button
                    type="button"
                    [class]="riverStep() ? 'wg-btn' : 'wg-detail-id'"
                    data-testid="wg-copy-id"
                    [attr.title]="t().wgCopyId"
                    [attr.aria-label]="t().wgCopyId + ' ' + sel.id"
                    (click)="copyId(sel.id)"
                  >
                    @if (!riverStep() && r && r.mark !== r.name) {
                      <span aria-hidden="true">{{ r.mark }}</span>
                    }
                    <!-- The dock's bar has the ID. --> @if (riverStep()) { {{ t().wgCopyId }} } @else { <strong>{{ sel.id }}</strong> }
                  </button>
                  <span class="wg-copied" role="status" aria-live="polite" data-testid="wg-copied">{{
                    copiedId() === sel.id ? t().wgCopied : ''
                  }}</span>
                </span>
                <nerv-step-tier [tier]="sel.tier" /> @if (!riverStep() || sel.tier) { · } <span class="wg-state-word">{{ isToVerify(sel) ? t().wgVerify : (waitsUntil(sel) ?? stateWord(sel.state)) }}</span>
                @if (working().get(sel.id); as w) {
                  · <span class="wg-working" data-testid="wg-working-full">{{ workingFull(w) }}</span>
                }
                @if (sel.onCriticalPath) {
                  · <span class="wg-crit-badge">{{ t().wgCritical }}</span>
                }
              </div>
              <span class="wg-detail-actions">
                <!-- Back and Forward through the steps this panel showed, as a browser does. -->
                <button
                  type="button"
                  class="wg-btn"
                  data-testid="wg-panel-back"
                  [disabled]="!history().canBack"
                  [attr.aria-label]="t().wgPanelBack"
                  [attr.title]="t().wgPanelBack"
                  (click)="goBack()"
                >
                  <span class="wg-arrow" data-arrow="←" aria-hidden="true"></span>
                </button>
                <button
                  type="button"
                  class="wg-btn"
                  data-testid="wg-panel-forward"
                  [disabled]="!history().canForward"
                  [attr.aria-label]="t().wgPanelForward"
                  [attr.title]="t().wgPanelForward"
                  (click)="goForward()"
                >
                  <span class="wg-arrow" data-arrow="→" aria-hidden="true"></span>
                </button>
                @if (sel.state !== 'done') {
                  <button
                    type="button"
                    class="wg-btn"
                    data-testid="wg-pin"
                    [attr.aria-pressed]="pinned(sel.id)"
                    (click)="pin(sel.id, !pinned(sel.id))"
                  >
                    {{ pinned(sel.id) ? t().wgUnpin : t().wgPinNow }}
                  </button>
                }
                @if (!riverStep()) {
                <button
                  type="button"
                  class="wg-btn wg-panel-close"
                  data-testid="wg-panel-close"
                  [attr.aria-label]="t().wgCloseDetail"
                  [attr.title]="t().wgCloseDetail"
                  (click)="closePanel()"
                >
                  <span aria-hidden="true">×</span>
                </button>
                }
              </span>
            </div>
            <h3 id="wg-panel-title" class="wg-detail-title">{{ sel.title }}</h3>
            @if (queueOn(sel.id); as q) {
              <nerv-queue-rows class="wg-queue-on" [only]="q" />
            }
            @if (sel.ownerKind && sel.state !== 'done') {
              <!-- An owner step opens with what the problem is and what to do or decide. -->
              <section class="wg-owner-brief" data-testid="wg-owner-brief" [attr.aria-label]="t().wgBrief">
                @if (recordProblem(); as problem) {
                  <p><span class="wg-recap-label">{{ t().wgBriefProblem }}</span> {{ problem }}</p>
                }
                @if (sel.ownerKind !== 'decision') {
                  <p>
                    <span class="wg-recap-label">{{ t().wgBriefDo }}</span>
                    @if (!stepPaste().length) {
                      {{ sel.title }}
                    }
                  </p>
                  @for (c of stepPaste(); track c) {
                    <bx-copy-block [text]="c" [copyLabel]="t().pasteCopy" [copiedLabel]="t().pasteCopied" />
                  }
                }
                @if (sel.ownerKind !== 'procedure') {
                  <p>
                    <span class="wg-recap-label">{{ t().wgBriefDecide }}</span>
                    @if (!stepOptions().length) {
                      {{ sel.title }}
                    }
                  </p>
                  @if (stepOptions().length) {
                    <ul>
                      @for (o of stepOptions(); track o) {
                        <li>{{ o }}</li>
                      }
                    </ul>
                  }
                }
              </section>
            }
            @let recap = recapOf(sel);
            <section class="wg-recap" data-testid="wg-recap" [attr.aria-label]="t().wgRecap">
              <p class="wg-recap-state" data-testid="wg-recap-state">{{ recapWords().state[recap.state] }}</p>
              @if (recap.waits.length) {
                <p class="wg-recap-waits">
                  <span class="wg-recap-label">{{ t().wgRecapWaitingOn }}</span>
                  @for (w of recap.waits; track w.id) {
                    <button type="button" class="wg-chip" data-testid="wg-recap-wait" (click)="selectNode(w.id)">
                      {{ refLabel(w.id) }} <span class="wg-dep-status" [attr.data-s]="w.status">{{ recapWords().status[w.status] }}</span>
                    </button>
                  }
                </p>
              } @else if (recap.block; as b) {
                <p class="wg-recap-waits" data-testid="wg-recap-block">
                  @if (hasNode(b.id)) {
                    <button type="button" class="wg-chip" (click)="selectNode(b.id)">{{ blockWords(b) }}</button>
                  } @else {
                    {{ blockWords(b) }}
                  }
                </p>
              }
              @if (recapNext(); as next) {
                <p class="wg-recap-next" data-testid="wg-recap-next">
                  <span class="wg-recap-label">{{ t().wgRecapNext }}@if (next.day) {
                      · <time [attr.datetime]="next.day" [title]="day(next.day).full"
                        ><span class="bx-sr-only">{{ day(next.day).full }}</span
                        ><span aria-hidden="true">{{ day(next.day).short }}</span></time
                      >
                    }</span>
                  {{ next.text }}
                </p>
              }
            </section>
            <nerv-holds-up
              [nodes]="graph().nodes"
              [areas]="areaList()"
              [step]="sel.id"
              [run]="runForecast()" [now]="forecastNow"
              [only]="chainOf() === sel.id" (onlyChange)="chainOf.set($event ? sel.id : '')"
            />
            <dl class="wg-detail-dl">
              <dt>{{ t().wgFilterRepo }}</dt>
              <dd data-testid="wg-project">{{ repoMark(graph().repos, sel.repo).name }}</dd>
              <dt>{{ t().wgFilterLane }}</dt>
              <dd>{{ sel.lane }}</dd>
              <dt>{{ t().wgEstimate }}</dt>
              <dd>
                {{ sel.estimateMissing ? t().wgMissingEst : (sel.remainingHours ?? 0) + ' ' + t().wgHours }}
              </dd>
              @if (sel.actualHours !== null) {
                <dt>{{ t().wgActual }}</dt>
                <dd>{{ sel.actualHours }} {{ t().wgHours }}</dd>
              }
              @if (startsLong(sel)) {
                <dt>{{ t().wgStartsLabel }}</dt>
                <dd data-testid="wg-starts">@if (startAt(sel); as d) {<time [attr.datetime]="d.iso" [title]="d.full"
                      ><span class="bx-sr-only">{{ d.full }}</span
                      ><span aria-hidden="true">{{ d.short }}</span></time
                    >}@if (prerequisites(sel); as p) {
                    · {{ p }}
                  }@if (startAt(sel)) {
                    <span data-testid="wg-starts-plan"> · {{ startsPlan() }}</span>
                  }</dd>
              }
              @if (slackLong(sel); as k) {
                <dt>{{ t().wgSlack }}</dt>
                <dd data-testid="wg-slack">{{ k }}</dd>
              }
              @if (sel.areas.length) {
                <dt>{{ t().wgAreas }}</dt>
                <dd>{{ sel.areas.join(', ') }}</dd>
              }
              @if (sel.block; as b) {
                <dt>{{ t().wgBlockedBy }}</dt>
                <dd data-testid="wg-block">
                  @if (hasNode(b.id)) {
                    <button type="button" class="wg-chip" (click)="selectNode(b.id)">{{ blockWords(b) }}</button>
                  } @else {
                    {{ blockWords(b) }}
                  }
                </dd>
              }
              @if (parkedWait(sel); as w) {
                <dt>{{ t().wgBlockedBy }}</dt>
                <dd data-testid="wg-waits-parked">{{ w }}</dd>
              }
              @if (ownerLink(); as link) {
                <dt>{{ t().wgProcedure }}</dt>
                <dd class="wg-chips">
                  <button type="button" class="wg-chip" data-testid="wg-owner-link" (click)="openOwnerLink(sel.repo, link)">
                    {{ link }}
                  </button>
                  @if (githubFile(link); as u) {
                    <a [href]="u" target="_blank" rel="noopener" data-testid="wg-owner-link-github">{{ t().wgOpenExternally }}</a>
                  }
                </dd>
              }
              @if (sel.dependsOn.length) {
                <dt>{{ t().wgDependsOn }}</dt>
                <dd class="wg-chips">
                  @for (d of sel.dependsOn; track d) {
                    <button type="button" class="wg-chip" data-testid="wg-dep" (click)="selectNode(d)">
                      {{ refLabel(d) }} <span class="wg-dep-status" [attr.data-s]="depOf(d)">{{ depWord(d) }}</span>
                    </button>
                  }
                </dd>
              }
              @if (sel.unlocks.length) {
                <dt>{{ t().wgUnlocks }}</dt>
                <dd class="wg-chips">
                  @for (u of sel.unlocks; track u) {
                    <button type="button" class="wg-chip" data-testid="wg-unlock" (click)="selectNode(u)">
                      {{ refLabel(u) }} <span class="wg-dep-status" [attr.data-s]="depOf(u)">{{ depWord(u) }}</span>
                    </button>
                  }
                </dd>
              }
              @if (sel.prs.length) {
                <dt>{{ t().wgPrs }}</dt>
                <dd data-testid="wg-prs">
                  @for (p of sel.prs; track p.number) {
                    @if (prUrl(sel, p.number); as url) {
                      <a class="wg-pr" data-testid="wg-pr" [href]="url" target="_blank" rel="noopener"
                        >#{{ p.number }} · {{ prStateWord(p.state) }}</a
                      >
                    } @else {
                      <span class="wg-pr" data-testid="wg-pr">#{{ p.number }} · {{ prStateWord(p.state) }}</span>
                    }
                    @if (p.state === 'open') {
                      <!-- The open PR's buttons, each the owner's card. -->
                      <nerv-pr-buttons [repo]="sel.repo" [pr]="p.number" [about]="sel.id" />
                    }
                  }
                </dd>
              }
            </dl>
            @if (acceptance().length) {
              <section class="wg-acceptance" data-testid="wg-acceptance" [attr.aria-label]="t().wgAcceptance">
                <!-- Folded, closed by default; agents read it in the step file. -->
                <bx-disclosure [summary]="t().wgAcceptance">
                  <ul>
                    @for (a of acceptance(); track $index) {
                      <li>
                        <span class="wg-check" [class.on]="sel.state === 'done'" aria-hidden="true"></span>
                        <span class="wg-sr">{{ sel.state === 'done' ? t().wgAcceptanceMet : t().wgAcceptanceOpen }}</span>
                        {{ a }}
                      </li>
                    }
                  </ul>
                </bx-disclosure>
              </section>
            }
            @if (proposals().length) {
              <!-- The step's open proposals, read only; Accept and Decline come with their own step. -->
              <section class="wg-proposals" data-testid="wg-proposals" [attr.aria-label]="t().wgProposals">
                <h4>{{ t().wgProposals }}</h4>
                <ul>
                  @for (p of proposals(); track p.id) {
                    @let target = proposalDocTarget(p.file, p.doc);
                    <li data-testid="wg-proposal">
                      <span data-testid="wg-proposal-title"
                        ><span class="wg-proposal-id">{{ p.id }}</span> · {{ p.title }}</span
                      >
                      @if (p.detailHtml || target) {
                        <bx-disclosure data-testid="wg-proposal-inspect" [summary]="t().wgProposalInspect">
                          @if (p.detailHtml) {
                            <div
                              class="wg-doc-body"
                              data-testid="wg-proposal-detail"
                              [innerHTML]="p.detailHtml"
                              (click)="onDocClick($event, p.file)"
                            ></div>
                          }
                          @if (target && 'inside' in target) {
                            <button
                              type="button"
                              class="wg-chip"
                              data-testid="wg-proposal-doc"
                              (click)="openOwnerLink(sel.repo, target.inside)"
                            >
                              {{ t().wgProposalDoc }}
                            </button>
                          } @else if (target && 'outside' in target) {
                            <a [href]="target.outside" target="_blank" rel="noopener" data-testid="wg-proposal-doc">{{
                              t().wgProposalDoc
                            }}</a>
                          }
                        </bx-disclosure>
                      }
                    </li>
                  }
                </ul>
              </section>
            }
            @if (featureMock(); as fm) {
              <nerv-mock-compare [mock]="fm" />
            }
            @if (sel.source.url) {
              <p class="wg-detail-link">
                <a [href]="sel.source.url" target="_blank" rel="noopener">{{ t().wgOpenExternally }}</a>
                <span class="wg-doc-file">{{ sel.source.file }}</span>
              </p>
            }
            @if (sel.ownerKind && sel.state !== 'done') {
              <section class="wg-explain" [attr.aria-label]="t().wgExplain">
                <button type="button" class="wg-btn" data-testid="wg-explain" (click)="explain(sel.id)">
                  {{ t().wgExplain }}
                </button>
                <p class="wg-explain-state" role="status" aria-live="polite" data-testid="wg-explain-state">
                  {{ explainState() }}
                </p>
                @if (explainText()) {
                  <p class="wg-explain-label">{{ t().wgExplainModel }}</p>
                  <p class="wg-explain-text" data-testid="wg-explain-text">{{ explainText() }}</p>
                }
              </section>
            }
            @if (sel.kind === 'step') {
              <nerv-step-note
                [note]="notes().get(sel.id) ?? ''"
                (save)="saveNote(sel.id, $event)"
                (remove)="removeNote(sel.id)"
                [count]="notes().size"
                [commitState]="noteCommit()"
                [waits]="prWaits()"
                (commit)="commitNotes()"
              />
            }
            <section class="wg-doc" data-testid="wg-doc" [attr.aria-label]="t().wgRecord + ' ' + docFile()">
              <div class="wg-doc-head">
                <strong>{{ t().wgRecord }}</strong> <span class="wg-doc-file">{{ docFile() }}</span>
                @if (docUrl(); as u) {
                  · <a [href]="u" target="_blank" rel="noopener" data-testid="wg-doc-external">{{ t().wgOpenExternally }}</a>
                }
              </div>
              @switch (doc().state) {
                @case ('loading') {
                  <p class="wg-doc-note" role="status">{{ t().wgDocLoading }}</p>
                }
                @case ('missing') {
                  <p class="wg-doc-note" role="status">{{ t().wgDocMissing }} {{ doc().reason }}</p>
                }
                @case ('ready') {
                  @if (doc().truncated) {
                    <p class="wg-doc-note" data-testid="wg-doc-truncated">{{ t().wgDocTruncated }}</p>
                  }
                  <div class="wg-doc-body" data-testid="wg-doc-body" [innerHTML]="doc().html" (click)="onDocClick($event)"></div>
                }
              }
            </section>
          </div>
        }
      </ng-template>
      <bx-menu
        data-testid="wg-card-menu"
        [items]="menuItems()"
        [(open)]="menuOpen"
        [anchor]="menuAnchor()"
        [point]="menuPoint()"
        [label]="t().wgMenu + ' ' + stepIdOf(menuFor())"
        (chosen)="onMenu($event)"
      />
      <nerv-queue-stop (stopped)="controlQueue($event.queue, 'stop')" />
    </div>
      <!-- The categories of the steps on screen, each icon with its name. -->
    <ng-template #catLegendTpl>
      @if (catLegend().length) {
        <p class="wg-cat-legend" data-testid="wg-cat-legend">
          @for (c of catLegend(); track c) {
            <span class="wg-cat-legend-item" data-testid="wg-cat-legend-item"
              ><bx-icon class="wg-cat" [name]="c" /> {{ catWords()[c] }}</span
            >
          }
        </p>
      }
    </ng-template>
    <!-- What the Treemap and the Tree start from. -->
    <ng-template #groupByTpl>
      <label class="wg-bar-label">
        {{ t().wgGroupBy }}
        <select class="wg-btn" data-testid="wg-group-by" [value]="layoutChoice().group" (change)="onGroup($event)">
          <option value="project">{{ t().wgByProject }}</option>
          <option value="macro">{{ t().wgFilterMacro }}</option>
        </select>
      </label>
    </ng-template>
  `,
  styles: `
    .wg-root {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
      margin-top: 4px;
    }
    /* On a wide screen a filling view takes all the height its host is given and scrolls inside itself. */
    @media (min-width: 641px) {
      :host(.fill) {
        display: flex;
        flex-direction: column;
      }
      :host(.fill) .wg-root {
        flex: 1 1 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }
      :host(.fill) .wg-root > * {
        flex: none;
        min-width: 0;
      }
      :host(.fill) .wg-root > .wg-view {
        flex: 1 1 0;
        min-height: 0;
      }
    }
    /* One Bricks toolbar of icon buttons on the workspace tokens: the page switches, the filters and actions,
       then the counters and the zoom, each a group apart on one row; a group moves to the next row whole, never split. */
    .wg-bar {
      font-size: 12px;
    }
    /* The counters on the toolbar line: total, shown (when filtered), selected; muted text, no boxes. */
    .wg-counts {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      margin: 0;
      min-width: 0;
      font-size: 12px;
      color: var(--muted);
    }
    .wg-group {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
    }
    .wg-bar-label,
    .wg-empty {
      color: var(--muted);
      font-size: 12px;
    }
    .wg-bar-label {
      margin: 0;
    }
    /* The arrow is drawn by CSS, not a text node: a symbol-only text node leaves axe undecided on contrast. */
    .wg-arrow::before {
      content: attr(data-arrow);
    }
    .wg-btn {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 3px 8px;
      font-size: 12px;
      cursor: pointer;
    }
    .wg-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .wg-btn.active {
      background: var(--accent);
      color: var(--brand-fg);
      border-color: var(--accent);
      font-weight: 600;
    }
    .wg-btn:focus-visible,
    .wg-row-btn:focus-visible,
    .wg-chip:focus-visible,
    .wg-node:focus-visible,
    a:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    .wg-canvas-wrap {
      position: relative;
      overflow-x: auto;
      max-width: 100%;
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 4px;
    }
    .wg-stage {
      position: relative;
      transform-origin: 0 0;
    }
    .wg-view.fill {
      overflow: auto;
      /* Room for the scroll bar kept, so the rows never move when more steps show */
      scrollbar-gutter: stable;
    }
    .wg-list {
      list-style: none;
      margin: 8px 0 0;
      padding: 0;
      display: grid;
      gap: 6px;
    }
    /* Each part in its own column, the same width on every row. */
    .wg-list-row {
      width: 100%;
      display: grid;
      grid-template-columns: 1.5em 7em 7.5em 4.5em minmax(0, 1fr) 9em 4.5em;
      align-items: baseline;
      gap: 4px 10px;
      text-align: left;
      background: var(--panel);
      color: var(--text);
      border: 1.5px solid var(--border);
      border-inline-start: 4px solid var(--wg-area, var(--border));
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 12px;
      cursor: pointer;
    }
    .wg-list-row .wg-node-title {
      min-width: 0;
    }
    /* Why a step is in its group (its slack, what it waits on, its block), on its own line under the row. */
    .wg-turn-why {
      grid-column: 2 / -1;
      color: var(--muted);
    }
    bx-disclosure {
      margin-top: 10px;
    }
    .wg-list-row .wg-node-meta {
      text-align: end;
    }
    /* On the phone icon, step ID and title on the first line; project, kind, area and hours on the second. */
    @media (max-width: 640px) {
      .wg-list-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
      }
      .wg-list-row > * {
        order: 1;
      }
      .wg-list-row > .wg-list-icon,
      .wg-list-row > .wg-node-id,
      .wg-list-row > .wg-node-title {
        order: 0;
      }
      .wg-list-row > .wg-list-icon {
        flex: none;
        width: 1.5em;
      }
      .wg-list-row > .wg-node-id {
        flex: none;
        width: 7.5em;
      }
      .wg-list-row > .wg-node-title {
        flex: 1 1 calc(100% - 9em - 20px);
      }
    }
    /* Your turn's cards, as many as fit: project, ID and hours, the title, kind and area, why it is in its group. */
    .wg-turn-cards {
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
      row-gap: 4px;
    }
    .wg-turn-cards > li {
      display: grid;
      grid: subgrid / minmax(0, 1fr); /* Card, session and paste text each keep one height along a row. */
      grid-row: span 3;
      margin-block-end: 10px;
      min-width: 0;
    }
    /* The step's session under its card: the words, the day and time, Keep and a day pick, near it. */
    .wg-turn-sess input {
      width: auto;
      margin: 0;
    }
    .wg-turn-sess,
    .wg-turn-paste {
      min-width: 0;
      font-size: 12px;
      color: var(--muted);
    }
    /* A kept session that passed with the step open: an icon and the word, not colour alone. */
    .wg-turn-missed {
      color: var(--warn);
      font-weight: 600;
    }
    .wg-turn-cards .wg-list-row {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      align-content: flex-start;
    }
    .wg-turn-cards .wg-list-row > * {
      order: 2;
    }
    .wg-turn-cards .wg-list-row > .wg-list-icon,
    .wg-turn-cards .wg-list-row > .wg-list-project,
    .wg-turn-cards .wg-list-row > .wg-node-id,
    .wg-turn-cards .wg-list-row > .wg-node-meta {
      order: 0;
      flex: none;
      width: auto;
    }
    .wg-turn-cards .wg-list-row > .wg-node-meta {
      margin-inline-start: auto;
    }
    /* A title clamps at two lines (the whole title in its tooltip), so a row's cards keep one height. */
    .wg-turn-cards .wg-list-row > .wg-node-title {
      order: 1;
      flex: 1 1 100%;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
      line-height: 1.3;
      overflow-wrap: anywhere;
    }
    .wg-turn-cards .wg-list-row > .wg-turn-why {
      order: 3;
      flex: 1 1 100%;
    }
    /* Waiting and Blocked with dependency lines: bricks' work graph on the workspace tokens; a card holds the
       project and step ID, the title on up to two lines, then kind, area and why on one muted line. */
    .wg-turn-graph {
      display: block;
    }
    /* The area's colour on the card's leading edge, as on the Steps tab's cards. */
    .wg-tc {
      display: grid;
      gap: 2px;
      min-width: 0;
      padding-inline-start: 6px;
      border-inline-start: 4px solid var(--wg-area, var(--border));
    }
    .wg-tc-line {
      display: flex;
      gap: 4px;
      min-width: 0;
      font-size: 11px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .wg-tc-muted {
      display: block;
      color: var(--muted);
    }
    .wg-tc-title {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow: hidden;
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    .wg-list-project,
    .wg-list-kind {
      font-weight: 700;
    }
    .wg-list-area {
      color: var(--muted);
    }
    .wg-head {
      position: absolute;
      box-sizing: border-box;
      z-index: 0;
      pointer-events: none;
    }
    /* The tip of a head's fold button is above the cards and the folded column's dashed card. */
    .wg-head:is(:hover, :focus-within) {
      z-index: 5;
    }
    .wg-head-text {
      display: block;
      padding: 2px 4px;
      background: var(--panel2);
      font-size: 11px;
      font-weight: 700;
      color: var(--text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .wg-head-row,
    .wg-head-col {
      border-bottom: 1px solid var(--border);
    }
    .wg-head-col {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      align-content: center;
      gap: 2px 4px;
      background: var(--panel2);
    }
    .wg-head-col .wg-head-text {
      flex: 1 1 0;
      min-width: 0;
    }
    /* The done steps that Show done hides, counted on a line of their own, so the Done column's name stays whole. */
    .wg-done-hidden {
      flex-basis: 100%;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      color: var(--muted);
      white-space: nowrap;
      pointer-events: auto;
    }
    .wg-done-hidden .wg-btn {
      padding: 0 6px;
      font-size: 11px;
    }
    .wg-head-project,
    .wg-head-area,
    .wg-head-record {
      border: 1px solid var(--border);
    }
    .wg-drill {
      display: flex;
      align-items: flex-end;
      justify-content: flex-start;
      padding: 4px;
      text-align: start;
      font: inherit;
      background: var(--panel);
      color: var(--text);
      pointer-events: auto;
      cursor: pointer;
    }
    .wg-drill .wg-head-text {
      display: inline-block;
      max-width: 100%;
      padding: 2px 6px;
      border-radius: 4px;
    }
    /* A treemap box is filled with its colour, mixed into the panel so its name keeps its contrast. */
    .wg-drill[style*='--wg-tm-colour'] {
      background: color-mix(in srgb, var(--wg-tm-colour) 38%, var(--panel));
    }
    .wg-tm-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
      margin: 0;
      padding: 0;
      list-style: none;
      color: var(--text);
      font-size: 0.85em;
    }
    .wg-tm-legend li {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .wg-tm-swatch {
      inline-size: 12px;
      block-size: 12px;
      border-radius: 2px;
    }
    .wg-drill:hover {
      border-color: var(--accent);
    }
    .wg-drill:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
    .wg-crumbs {
      margin: 0;
      color: var(--muted);
    }
    /* A step's tile fills the box its hours give it; its colour is in styles.css, with Bricks' others. */
    .wg-tile {
      position: absolute;
      z-index: 1;
    }
    /* The step's PRs and its acceptance checklist in the task panel. */
    .wg-pr {
      margin-right: 8px;
    }
    .wg-acceptance {
      margin: 12px 0 4px;
      font-size: 12px;
    }
    .wg-acceptance ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .wg-check {
      flex: none;
      width: 10px;
      height: 10px;
      margin-top: 3px;
      border: 1px solid var(--muted);
      border-radius: 2px;
    }
    .wg-check.on {
      border-color: var(--ok);
      background: var(--ok);
    }
    /* A step's open proposals, each with Inspect more under its title. */
    .wg-proposals h4 {
      margin: 12px 0 4px;
      font-size: 12px;
    }
    .wg-proposals ul {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .wg-proposals li {
      margin: 6px 0;
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    .wg-proposal-id {
      font-weight: 600;
    }
    .wg-acceptance li {
      display: flex;
      gap: 6px;
      margin: 4px 0;
      font-size: 12px;
      overflow-wrap: anywhere;
    }
    /* The marker of a step being worked on. */
    .wg-working {
      color: var(--accent);
      white-space: nowrap;
    }
    /* A step's macro-area as a short tag, muted, framed by a hairline. */
    .wg-macro {
      padding: 0 3px;
      border: 1px solid var(--border);
      border-radius: 3px;
      color: var(--muted);
      white-space: nowrap;
    }
    /* The queue a step is in: the runner icon beside the queue's name, muted. */
    .wg-queue {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      color: var(--muted);
      white-space: nowrap;
    }
    .wg-working-legend {
      color: var(--muted);
      font-size: 12px;
    }
    /* A folded matrix column or lane: its cells as recaps, its heading short. */
    .wg-fold-recap {
      position: absolute;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 2px;
      padding: 4px;
      border: 1px dashed var(--border);
      border-radius: 6px;
      background: var(--panel2);
      color: var(--text);
      font: inherit;
      font-size: 11px;
      text-align: left;
      overflow: hidden;
      cursor: pointer;
    }
    .wg-fold-recap:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .wg-head.folded .wg-done-hidden {
      display: none;
    }
    .wg-fold-recap > span {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .wg-head .wg-fold {
      float: right;
      pointer-events: auto;
    }
    /* A step's category icon: muted beside the ID, its name as tooltip and accessible name; a legend names each one. */
    .wg-cat {
      --bx-icon-size: 12px;
      --bx-icon-stroke: 2;
      color: var(--muted);
    }
    .wg-cat-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
      margin: 0 0 6px;
      color: var(--muted);
      font-size: 12px;
    }
    .wg-cat-legend-item {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .wg-legend {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-bottom: 6px;
    }
    .wg-zoom-fit {
      margin-inline-start: auto;
    }
    .wg-svg {
      position: absolute;
      inset: 0 auto auto 0;
      z-index: 0;
      display: block;
      pointer-events: none;
    }
    /* A card's Move earlier and Move later (Bricks icon buttons), on its bottom-right corner above it. */
    .wg-move {
      position: absolute;
      z-index: 4;
      display: inline-flex;
      gap: 4px;
    }
    /* Select mode's checkbox on a card's bottom-left corner, with the pick's number. */
    .wg-pick {
      position: absolute;
      z-index: 4;
      margin: 0;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      min-width: 24px;
      min-height: 24px;
      padding: 2px 6px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--panel2);
      color: var(--text);
      font-size: 12px;
      cursor: pointer;
    }
    .wg-pick input {
      margin: 0;
      accent-color: var(--accent);
    }
    .wg-pick:focus-within {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .wg-pick-n {
      font-weight: 600;
    }
    .wg-move-row {
      position: static;
      margin-inline-start: 4px;
      vertical-align: middle;
    }
    .wg-detail-actions {
      display: inline-flex;
      flex-wrap: nowrap;
      align-items: center;
      flex-shrink: 0;
      gap: 6px;
    }
    .wg-panel-close {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      min-width: 28px;
      min-height: 28px;
      padding: 0 6px;
      font-size: 16px;
      line-height: 1;
    }
    .wg-pos-bar {
      display: inline-flex;
      flex-wrap: wrap;
      /* The toolbar group keeps its controls on one line; a sentence in it wraps. */
      white-space: normal;
      align-items: center;
      gap: 6px;
      color: var(--muted);
    }
    .wg-pos-warn {
      color: var(--warn);
    }
    .wg-node-box {
      position: absolute;
      z-index: 1;
      box-sizing: border-box;
      /* The rank on the top-left corner; a line of state, repository icon, step ID and hours; the title on up to three
         lines, in full on hover and focus; the area's colour on the leading edge. One height per row; the top line sits at
         the top whatever the title's length, so a row lines up. */
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      gap: 2px;
      height: var(--wg-card-h);
      padding: 2px 8px 2px 12px;
      text-align: left;
      background: var(--panel);
      color: var(--text);
      border: 1.5px solid var(--border);
      border-inline-start: 5px solid var(--wg-area, var(--border));
      border-radius: 6px;
      cursor: pointer;
      /* Emphasis never changes the border width or style (nothing moves); it eases in and out. */
      transition:
        border-color 100ms ease-out,
        box-shadow 100ms ease-out,
        opacity 100ms ease-out;
    }
    .wg-node-box .wg-node-title,
    .wg-node-box .wg-node-id {
      transition: color 100ms ease-out;
    }
    /* Done but not finished (to verify, or in an open PR): diagonal stripes and muted text, with the words on
       the card so the pattern is never the only cue; hover and focus restore full contrast. */
    .wg-node-box.waiting {
      background: repeating-linear-gradient(135deg, var(--panel) 0 8px, var(--panel2) 8px 16px);
    }
    .wg-node-box.waiting .wg-node-title,
    .wg-node-box.waiting .wg-node-id {
      color: var(--muted);
    }
    .wg-node-box.waiting:hover .wg-node-title,
    .wg-node-box.waiting:focus .wg-node-title,
    .wg-node-box.waiting:hover .wg-node-id,
    .wg-node-box.waiting:focus .wg-node-id {
      color: var(--text);
    }
    /* Outside the focused step's lineage: muted, never faded below the theme's text contrast. */
    .wg-node.dim .wg-node-title,
    .wg-node.dim .wg-node-id {
      color: var(--muted);
    }
    /* A search match inside a title. */
    .wg-node-title mark {
      background: none;
      color: inherit;
      font-weight: 700;
      text-decoration: underline;
      text-decoration-color: var(--accent);
      text-decoration-thickness: 2px;
    }
    .wg-explain {
      display: grid;
      gap: 4px;
      margin: 10px 0;
    }
    .wg-explain .wg-btn {
      justify-self: start;
    }
    .wg-explain-state,
    .wg-explain-label {
      margin: 0;
      font-size: 0.8rem;
      color: var(--muted);
    }
    .wg-explain-text {
      margin: 0;
      padding: 6px 8px;
      border-left: 3px solid var(--accent);
      background: var(--panel2);
      color: var(--text);
      white-space: pre-wrap;
    }
    .wg-node.outside .wg-node-title,
    .wg-node.outside .wg-node-id,
    .wg-node.outside .wg-node-meta {
      color: var(--muted);
    }
    /* Outside the picked area, the card recedes (text muted, border dashed). */
    .wg-node.outside {
      border-style: dashed;
    }
    /* On a narrow card the area position gives way first, cut with an ellipsis, so the top line stays inside the card. */
    .wg-area-pos {
      flex: 0 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--accent);
      font-size: 11px;
      font-weight: 700;
    }
    .wg-node.lineage {
      border-color: var(--accent);
      box-shadow: inset 0 0 0 1px var(--accent);
    }
    /* A step that waits on the focused one: the info colour, tagged in words; one border style for every card. */
    .wg-node.waits {
      border-color: var(--info);
      box-shadow: inset 0 0 0 1px var(--info);
    }
    /* Between a card's buttons and the card below, clear of its rank, so it covers nothing; a list row's top edge. */
    .wg-role {
      position: absolute;
      bottom: -8px;
      left: 14px;
      z-index: 2;
      padding: 0 5px;
      border-radius: 6px;
      border: 1px solid var(--accent);
      background: var(--panel2);
      color: var(--text);
      font-size: 10px;
      font-weight: 700;
      line-height: 10px;
    }
    .wg-row .wg-role {
      inset: -9px 8px auto auto;
    }
    .wg-tree-card .wg-role {
      position: static;
      line-height: 16px;
    }
    .wg-node.waits .wg-role {
      border-style: dotted;
      border-color: var(--info);
    }
    .wg-tree-wrap {
      position: relative;
    }
    .wg-node.selected {
      border-color: var(--accent);
      box-shadow: inset 0 0 0 1.5px var(--accent);
    }
    .wg-node-top {
      display: flex;
      flex: 0 0 auto;
      align-items: center;
      gap: 5px;
      min-width: 0;
    }
    .wg-node-box .wg-node-title {
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 3;
      line-clamp: 3;
      white-space: normal;
      line-height: 1.25;
    }
    .wg-node-box {
      padding-bottom: 30px;
    }
    .wg-node-box.wg-row {
      padding-bottom: 4px;
    }
    .wg-node-box:hover,
    .wg-node-box:focus {
      z-index: 3;
      height: auto;
      min-height: var(--wg-card-h);
    }
    .wg-node-box:hover .wg-node-title,
    .wg-node-box:focus .wg-node-title {
      -webkit-line-clamp: none;
      line-clamp: none;
    }
    /* The List layout: two lines per step. The rank, state, project icon, ID, hours, wait and slack on the first, the
       state in words at its end; the whole title on the second, wrapping, never cut. */
    .wg-node-box.wg-row {
      flex-direction: row;
      flex-wrap: wrap;
      align-items: center;
      align-content: flex-start;
      gap: 0 8px;
      padding: 6px 8px 6px 12px;
      line-height: 18px;
    }
    .wg-node-box.wg-row .wg-rank {
      position: static;
    }
    .wg-node-box.wg-row .wg-node-top {
      flex: 0 1 auto;
      min-width: 0;
    }
    .wg-node-box.wg-row .wg-row-state {
      margin-inline-start: auto;
    }
    .wg-node-box.wg-row .wg-node-title {
      order: 1;
      flex: 1 0 100%;
      display: block;
      -webkit-line-clamp: none;
      line-clamp: none;
      line-height: 18px;
      overflow-wrap: anywhere;
    }
    .wg-row-state {
      flex: none;
      font-size: 11px;
      color: var(--muted);
    }
    /* Where a step named in the task panel stands: an icon (never read aloud) before the words, never colour alone. */
    .wg-dep-status {
      font-weight: 400;
      color: var(--muted);
    }
    .wg-dep-status::before {
      content: '? ' / '';
    }
    .wg-dep-status[data-s='done']::before {
      content: '✓ ' / '';
    }
    .wg-dep-status[data-s='verify']::before {
      content: '◐ ' / '';
    }
    .wg-dep-status[data-s='owner']::before {
      content: '● ' / '';
    }
    .wg-dep-status[data-s='ready']::before {
      content: '▶ ' / '';
    }
    .wg-dep-status[data-s='waiting']::before {
      content: '… ' / '';
    }
    .wg-dep-status[data-s='blocked']::before {
      content: '⚠ ' / '';
    }
    .wg-node-box .wg-node-meta {
      flex: 0 0 auto;
      margin-inline-start: auto;
    }
    .wg-note-mark {
      flex: 0 0 auto;
      color: var(--accent);
      font-size: 12px;
    }
    /* The wait and the slack on their own line under the title; each stays whole and wraps as a unit. */
    .wg-node-time {
      display: flex;
      flex: 0 0 auto;
      flex-wrap: wrap;
      gap: 0 4px;
      font-size: 11px;
      color: var(--muted);
    }
    .wg-starts,
    .wg-prereq,
    .wg-slack {
      white-space: nowrap;
    }
    .wg-starts + .wg-prereq::before,
    .wg-starts + .wg-slack::before,
    .wg-prereq + .wg-slack::before {
      content: '· ' / '';
    }
    /* A row has no line to spare: the time follows the title and keeps its words. */
    .wg-node-box.wg-row .wg-node-time {
      flex-wrap: nowrap;
    }
    .wg-repo {
      flex: 0 0 auto;
      font-size: 12px;
      font-weight: 700;
      /* A set line height: an emoji mark (taller in the macOS emoji font) never makes one card's top line taller. */
      line-height: 1.25;
    }
    .wg-node-box .wg-node-id {
      flex: 0 0 auto;
      overflow: visible;
    }
    .wg-node-box .wg-rank {
      position: absolute;
      top: -7px;
      left: -9px;
      z-index: 2;
    }
    .wg-rank {
      flex: 0 0 auto;
      min-width: 18px;
      padding: 0 4px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--panel2);
      color: var(--text);
      font-size: 11px;
      font-weight: 700;
      text-align: center;
    }
    .wg-node-id {
      font-size: 11px;
      font-weight: 700;
      color: var(--text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .wg-node-title {
      font-size: 12px;
      color: var(--text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .wg-sr {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .wg-node-meta {
      font-size: 11px;
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* Eva skill tree skin — distinct shapes, borders, and tokens for locked / available / done / blocked. */
    .wg-root[data-skin='eva-skill-tree'] .wg-node-box {
      border-radius: 2px;
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='done'] {
      border-color: var(--ok);
      box-shadow: inset 0 0 0 1px var(--ok);
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='available'] {
      border-color: var(--accent);
      box-shadow: inset 0 0 0 1px var(--accent);
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='locked'] {
      border-color: var(--muted);
      border-style: dashed;
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='blocked'] {
      border-color: var(--warn);
      box-shadow: inset 0 0 0 1px var(--warn);
      border-style: dotted;
    }
    /* The state frame colours the other sides; the leading edge stays the area colour. */
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state] {
      border-inline-start-color: var(--wg-area, var(--border));
    }
    /* Outside the focused step's lineage every part dims: the number badge and area place go muted, the area edge
       takes the border colour (owner 2026-12-04). */
    .wg-root .wg-node.dim .wg-rank,
    .wg-root .wg-node.dim .wg-area-pos {
      color: var(--muted);
    }
    .wg-root .wg-node.dim,
    .wg-root[data-skin='eva-skill-tree'] .wg-node.dim[data-state] {
      border-inline-start-color: var(--border);
    }
    .wg-eva-glyph {
      flex: 0 0 auto;
    }
    .wg-glyph-frame {
      fill: none;
      stroke: var(--text);
      stroke-width: 1.5;
    }
    .wg-glyph-mark {
      fill: none;
      stroke: var(--accent);
      stroke-width: 1.8;
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='done'] .wg-glyph-mark {
      stroke: var(--ok);
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='locked'] .wg-glyph-mark {
      stroke: var(--muted);
    }
    .wg-root[data-skin='eva-skill-tree'] .wg-node[data-state='blocked'] .wg-glyph-mark {
      stroke: var(--warn);
    }
    .wg-state-word {
      font-size: 11px;
      padding: 1px 6px;
      border-radius: 4px;
      border: 1px solid var(--border);
      background: var(--panel);
      color: var(--text);
    }
    .wg-tree {
      list-style: none;
      margin: 0;
      padding: 4px;
      display: grid;
      gap: 4px;
      background: var(--panel2);
      border: 1px solid var(--border);
      border-radius: 6px;
    }
    .wg-tree-row {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    /* The row a dragged Tree row would land on. */
    .wg-tree-row.wg-drop {
      outline: 2px dashed var(--accent);
      outline-offset: -2px;
    }
    .wg-tree-gap {
      flex: none;
      width: 24px;
      height: 24px;
    }
    .wg-tree-chev {
      display: inline-block;
      width: 6px;
      height: 6px;
      border-right: 2px solid currentColor;
      border-bottom: 2px solid currentColor;
      transform: rotate(-45deg);
    }
    .wg-tree-chev.open {
      transform: rotate(45deg);
    }
    /* One line per row, about 28 px: details open in the side panel. */
    .wg-tree-card {
      position: relative;
      flex: 1;
      min-width: 0;
      display: flex;
      flex-wrap: nowrap;
      align-items: center;
      gap: 8px;
      white-space: nowrap;
      text-align: left;
      background: var(--panel);
      color: var(--text);
      border: 1.5px solid var(--border);
      border-radius: 6px;
      padding: 3px 8px;
      font-size: 12px;
      line-height: 20px;
      cursor: pointer;
    }
    .wg-tree-card .wg-node-title {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .wg-tree-card .wg-node-meta {
      flex: none;
    }
    .wg-tree-star::before {
      content: '★';
      color: var(--accent);
    }
    .wg-tree-dot {
      flex: none;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--muted);
    }
    .wg-tree-card[data-state='done'] .wg-tree-dot,
    .wg-node-box[data-state='done'] .wg-tree-dot {
      background: var(--ok);
    }
    .wg-tree-card[data-state='available'] .wg-tree-dot,
    .wg-node-box[data-state='available'] .wg-tree-dot {
      background: var(--accent);
    }
    .wg-tree-card[data-state='blocked'] .wg-tree-dot,
    .wg-node-box[data-state='blocked'] .wg-tree-dot {
      background: var(--warn);
    }
    .wg-sr {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
      white-space: nowrap;
    }
    /* A Tree project, area or record row: its chevron, name, open steps and hours left. */
    .wg-tree-group {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      text-align: left;
    }
    .wg-crit-badge {
      font-size: 11px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--accent);
      color: var(--brand-fg);
    }
    /* The Bricks side sheet takes the panel's own colour and lets its sticky top bar reach the edges. */
    .wg-sheet {
      --bx-dialog-padding: 0;
    }
    .wg-detail.wg-panel {
      border: 0;
      border-radius: 0;
    }
    /* Text fits the panel: long words, paths and table cells wrap; code wraps too, so nothing scrolls sideways. */
    /* clip, not hidden: the sheet's box scrolls, and a hidden overflow here would stop the top bar sticking. */
    .wg-panel {
      overflow-x: clip;
    }
    .wg-doc-body ::ng-deep table {
      width: 100%;
      border-collapse: collapse;
      margin: 0 0 6px;
    }
    .wg-doc-body ::ng-deep :is(th, td) {
      border: 1px solid var(--border);
      padding: 2px 6px;
      text-align: left;
      vertical-align: top;
      overflow-wrap: anywhere;
    }
    .wg-doc-body ::ng-deep tr > :is(th, td):first-child {
      width: 1%;
      white-space: nowrap;
    }
    .wg-doc-file {
      display: block;
    }
    /* The status recap at the top of the panel: the state in words, what the step waits on, the next action. */
    .wg-recap {
      display: grid;
      gap: 4px;
      margin: 6px 0 10px;
      padding: 8px 10px;
      background: var(--panel2);
      border: 1px solid var(--border);
      border-inline-start: 3px solid var(--accent);
      border-radius: 6px;
      font-size: 0.85rem;
    }
    .wg-queue-on {
      margin-block: 6px;
    }
    /* An owner step's problem and what to do or decide, on top. */
    .wg-owner-brief {
      display: grid;
      gap: 4px;
      margin: 6px 0;
      padding: 8px 10px;
      background: var(--panel2);
      border: 1px solid var(--border);
      border-inline-start: 3px solid var(--warn);
      border-radius: 6px;
      font-size: 0.9rem;
    }
    .wg-owner-brief p,
    .wg-owner-brief ul {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .wg-owner-brief ul {
      padding-inline-start: 18px;
    }
    .wg-owner-brief code {
      margin-inline-end: 6px;
      overflow-wrap: anywhere;
    }
    .wg-recap p {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .wg-recap-state {
      font-weight: 600;
    }
    .wg-recap-waits {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
    }
    .wg-recap-label {
      margin-inline-end: 4px;
      color: var(--muted);
    }
    .wg-recap time {
      white-space: nowrap;
    }
    .wg-row-recap {
      color: var(--muted);
      font-size: 11px;
    }
    .wg-chip {
      max-width: 100%;
      overflow-wrap: anywhere;
      text-align: left;
    }
    .wg-panel:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: -3px;
    }
    .wg-doc {
      display: grid;
      gap: 6px;
      border-top: 1px solid var(--border);
      padding-top: 8px;
      font-size: 13px;
    }
    .wg-doc-file,
    .wg-doc-note {
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    .wg-doc-note {
      margin: 0;
    }
    .wg-doc-body {
      overflow-wrap: anywhere;
    }
    .wg-doc-body ::ng-deep :is(h1, h2, h3, h4) {
      font-size: 14px;
      margin: 10px 0 4px;
      color: var(--text);
    }
    .wg-doc-body ::ng-deep :is(p, ul) {
      margin: 0 0 6px;
      color: var(--text);
    }
    .wg-doc-body ::ng-deep pre {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      background: var(--panel);
      padding: 6px;
      border-radius: 4px;
    }
    /* The rendered document is inserted HTML: emulated encapsulation does not reach it without ::ng-deep. */
    /* Links in the panel never break across lines, so each is one box over the panel (axe reads its background). */
    .wg-detail-link a,
    .wg-doc-head a {
      display: inline-block;
    }
    .wg-doc-body ::ng-deep a,
    .wg-doc-head a {
      color: var(--accent);
    }
    .wg-detail {
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--panel2);
      padding: 0 12px 10px;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 8px;
    }
    .wg-detail-head {
      position: sticky;
      top: 0;
      z-index: 2;
      margin: 0 -12px;
      padding: 10px 12px 8px;
      background: var(--panel2);
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-wrap: nowrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 13px;
    }
    .wg-detail-meta {
      display: inline-flex;
      flex: 1 1 auto;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      min-width: 0;
    }
    /* In words it is long: it wraps before the buttons beside it. */
    .wg-detail-meta .wg-working {
      white-space: normal;
    }
    .wg-detail-id-wrap {
      display: inline-flex;
      align-items: center;
    }
    .wg-detail-id {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 4px;
      margin: -2px -4px;
      border: 0;
      border-radius: 4px;
      background: none;
      color: var(--text);
      font: inherit;
      cursor: pointer;
    }
    .wg-detail-id:hover,
    .wg-detail-id:focus-visible {
      color: var(--accent);
    }
    .wg-copied {
      font-size: 11px;
      color: var(--ok);
    }
    .wg-copied:not(:empty) {
      margin-inline-start: 6px;
    }
    .wg-detail-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .wg-detail-dl {
      margin: 0;
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: 4px 12px;
      font-size: 13px;
    }
    .wg-detail-dl dt {
      color: var(--muted);
    }
    .wg-detail-dl dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .wg-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .wg-chip {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 6px;
      font-size: 12px;
      cursor: pointer;
    }
    .wg-detail-link {
      margin: 0;
      font-size: 13px;
    }
    .wg-detail-link a {
      color: var(--accent);
    }
    @media (prefers-reduced-motion: reduce) {
      .wg-node-box,
      .wg-node-box .wg-node-title,
      .wg-node-box .wg-node-id {
        transition: none;
      }
    }
  `,
})
export class WorkGraphView {
  readonly graph = input.required<WorkGraphData>();
  readonly skin = input<'plain' | 'eva-skill-tree'>('plain');
  /** F-164: the queue order (node ids, rank 1 first) the cards follow. */
  /** The queue order from the coordinator's placement (B-209); the views follow a positions draft on top of it. */
  readonly placed = input<readonly string[]>([], { alias: 'order' });
  /** F-164-T41: the positions draft the cards' move buttons and Pin to Now write (shared with Arrange). */
  protected readonly positionsDraft = inject(PositionsDraft);
  /** F-164-T41: the order the views draw and number: the placement, with the uncommitted draft applied at once. */
  protected readonly order = computed(() => {
    const draft = this.positionsDraft.draft();
    const d = draft?.positions;
    const placed = d ? orderAfterPositions(this.placed(), this.graph().nodes, d) : this.placed();
    // F-197-T02: an area order the draft changed is followed at once too.
    const view = this.positionsDraft.view();
    const was = view?.state === 'ready' ? view.areaOrder : [];
    return d && draft?.areaOrder && draft.areaOrder.join() !== was.join()
      ? orderAfterAreaOrder(placed, this.graph().nodes, d, draft.areaOrder)
      : placed;
  });
  /** F-164-T41: a card's Move earlier (-1) or later (+1): one place inside its area, or inside Now when pinned. */
  protected async move(id: string, by: -1 | 1): Promise<void> {
    if (!(await this.positionsDraft.ready())) return;
    const next = positionsAfterMove(this.positionsDraft.positions(), this.graph().nodes, id, by);
    if (next) await this.positionsDraft.save({ positions: next });
  }
  /** F-164-T41: whether a move is possible, once the positions are read (before, every button is offered). */
  protected canMove(id: string, by: -1 | 1): boolean {
    if (this.positionsDraft.view()?.state !== 'ready') return true;
    return !!positionsAfterMove(this.positionsDraft.positions(), this.graph().nodes, id, by);
  }
  /** F-197-T02: the Tree's area or record rows beside `r` under the same parent row, in the Tree's order. */
  private treeSiblings(r: TreeGroupRow): string[] {
    const prefix = r.key.slice(0, r.key.lastIndexOf(':') + 1);
    return this.tree()
      .filter((x): x is TreeGroupRow => x.kind === 'group' && x.level === r.level && x.key.startsWith(prefix))
      .map((x) => x.key);
  }
  /** F-197-T02: an area row's move (the solution's area order) or a record row's (its open steps as one block). */
  private groupMoved(r: TreeGroupRow, by: -1 | 1): { positions?: Positions; areaOrder?: string[] } | null {
    const [, repo = '', area = ''] = r.key.split(':');
    if (r.level === 'record') {
      const next = positionsAfterRecordMove(
        this.positionsDraft.positions(),
        this.graph().nodes,
        `${repo}:${area}`,
        r.name,
        by,
      );
      return next && { positions: next };
    }
    if (r.level !== 'area') return null;
    const siblings = this.treeSiblings(r);
    const neighbour = siblings[siblings.indexOf(r.key) + by];
    if (!neighbour) return null;
    return {
      areaOrder: areaOrderAfterMove(this.positionsDraft.areaOrder(), `${repo}:${area}`, neighbour.slice(2), by),
    };
  }
  protected async moveGroup(r: TreeGroupRow, by: -1 | 1): Promise<void> {
    if (!(await this.positionsDraft.ready())) return;
    const next = this.groupMoved(r, by);
    if (next) await this.positionsDraft.save(next);
  }
  protected canMoveGroup(r: TreeGroupRow, by: -1 | 1): boolean {
    if (this.positionsDraft.view()?.state !== 'ready') return true;
    return !!this.groupMoved(r, by);
  }
  /** F-197-T02: the Tree row being dragged and the row a drop would land on (NERV's own rows: the Tree is not Bricks'). */
  private dragged: TreeRow<WorkGraphNode> | null = null;
  protected readonly dropOn = signal('');
  protected treeDraggable(r: TreeRow<WorkGraphNode>): boolean {
    return r.kind === 'node' ? r.node.state !== 'done' : r.kind === 'group' && r.level !== 'project' && r.open > 0;
  }
  protected treeDragStart(e: DragEvent, r: TreeRow<WorkGraphNode>): void {
    if (!this.treeDraggable(r)) return;
    this.dragged = r;
    e.dataTransfer?.setData('text/plain', r.key);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  }
  /** F-197-T02: where the dragged row would go if dropped on `r`, or null when it cannot go there. */
  private dropped(r: TreeRow<WorkGraphNode>): { positions?: Positions; areaOrder?: string[] } | null {
    const d = this.dragged;
    if (!d || d.key === r.key || d.kind !== r.kind) return null;
    if (d.kind === 'node' && r.kind === 'node') {
      const next = positionsAfterDrop(this.positionsDraft.positions(), this.graph().nodes, {
        kind: 'step',
        id: d.node.id,
        target: r.node.id,
      });
      return next && { positions: next };
    }
    if (d.kind !== 'group' || r.kind !== 'group' || d.level !== r.level || !this.treeSiblings(d).includes(r.key))
      return null;
    const [, repo = '', area = ''] = d.key.split(':');
    if (d.level === 'area') {
      const siblings = this.treeSiblings(d);
      const by = siblings.indexOf(r.key) < siblings.indexOf(d.key) ? -1 : 1;
      return { areaOrder: areaOrderAfterMove(this.positionsDraft.areaOrder(), `${repo}:${area}`, r.key.slice(2), by) };
    }
    const next = positionsAfterDrop(this.positionsDraft.positions(), this.graph().nodes, {
      kind: 'record',
      areaRef: `${repo}:${area}`,
      record: d.name,
      target: r.name,
    });
    return next && { positions: next };
  }
  protected treeDragOver(e: DragEvent, r: TreeRow<WorkGraphNode>): void {
    if (this.positionsDraft.view()?.state !== 'ready' || !this.dropped(r)) return;
    e.preventDefault();
    this.dropOn.set(r.key);
  }
  protected async treeDrop(e: DragEvent, r: TreeRow<WorkGraphNode>): Promise<void> {
    e.preventDefault();
    const next = this.dropped(r);
    this.treeDragEnd();
    if (next) await this.positionsDraft.save(next);
  }
  protected treeDragEnd(): void {
    this.dragged = null;
    this.dropOn.set('');
  }
  protected pinned(id: string): boolean {
    return this.positionsDraft.positions().now.includes(id);
  }
  /** F-164-T41: Pin to Now / Unpin from the task panel. */
  protected async pin(id: string, on: boolean): Promise<void> {
    if (!(await this.positionsDraft.ready())) return;
    await this.positionsDraft.save({ positions: positionsAfterPin(this.positionsDraft.positions(), id, on) });
  }
  /**
   * F-164-T99: a card's menu (Bricks bx-menu), from its ⋯ button, a right click, a long press on the phone, the Menu
   * key or Shift+F10; only an open step's card, in the views with move buttons, has one.
   */
  protected readonly menuFor = signal('');
  protected readonly menuOpen = signal(false);
  protected readonly menuAnchor = signal<HTMLElement | null>(null);
  protected readonly menuPoint = signal<MenuPoint | null>(null);
  private pressTimer: ReturnType<typeof setTimeout> | undefined;
  private longPressed = false;
  /** F-185-T03: Runner ▸ shows the runner list in the menu's place, the step's current runner ticked. */
  protected readonly menuRunners = signal(false);
  protected readonly menuItems = computed((): MenuItem[] => {
    const id = this.menuFor();
    const t = this.t();
    if (this.menuRunners()) {
      const current = this.nodeById().get(id)?.runner ?? null;
      const tick = (on: boolean, label: string) => (on ? `✓ ${label}` : label);
      return [
        ...RUNNERS.map((r) => ({ value: `runner:${r}`, label: tick(current === r, r) })),
        { value: 'runner:', label: tick(current === null, t.wgMenuNoRunner) },
      ];
    }
    const pick = { value: 'pick', label: this.picked().includes(id) ? t.wgMenuDeselect : t.wgPick };
    const runner = [{ value: 'runners', label: t.wgMenuRunner }, ...suggestMenuItems(this.suggestion(), t)];
    const running = this.queueItems(id);
    const { queues = [], parked = [] } = this.positionsDraft.positions();
    // F-185-T02: a parked step leaves every queue and prioritising until it is unparked.
    if (parked.includes(id)) return [...running, pick, { value: 'unpark', label: t.wgMenuUnpark }, ...runner];
    return [
      ...running,
      pick,
      { value: 'prioritise', label: t.wgMenuPrioritise },
      { value: 'pin', label: this.pinned(id) ? t.wgUnpin : t.wgPinNow },
      ...queues.flatMap((q, i) =>
        q.includes(id) ? [] : [{ value: `queue:${i}`, label: t.wgMenuQueueMove.replace('{n}', queueName(i + 1)) }],
      ),
      { value: `queue:${queues.length}`, label: t.wgMenuQueueNew },
      { value: 'park', label: t.wgMenuPark },
      ...runner,
    ];
  });
  private hasMenu(node: WorkGraphNode): boolean {
    return this.moveUsed() && node.state !== 'done';
  }
  private openMenu(id: string, anchor: HTMLElement | null, point: MenuPoint | null): void {
    this.menuRunners.set(false);
    this.menuFor.set(id);
    void this.fetchSuggestion(this.menuRefs());
    this.menuAnchor.set(anchor);
    this.menuPoint.set(point);
    this.menuOpen.set(true);
  }
  protected menuFrom(ev: Event, id: string): void {
    this.openMenu(id, ev.currentTarget as HTMLElement, null);
  }
  protected menuAt(ev: MouseEvent, node: WorkGraphNode): void {
    if (!this.hasMenu(node)) return;
    ev.preventDefault();
    this.openMenu(node.id, ev.currentTarget as HTMLElement, { x: ev.clientX, y: ev.clientY });
  }
  /** The Menu key or Shift+F10 on a card opens its menu under the card; true when it did. */
  protected menuKey(ev: KeyboardEvent, node: WorkGraphNode): boolean {
    if (!(ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10')) || !this.hasMenu(node)) return false;
    ev.preventDefault();
    this.openMenu(node.id, ev.currentTarget as HTMLElement, null);
    return true;
  }
  protected pressStart(ev: PointerEvent, node: WorkGraphNode): void {
    this.pressEnd();
    if (ev.pointerType !== 'touch' || !this.hasMenu(node)) return;
    const at = { x: ev.clientX, y: ev.clientY };
    const card = ev.currentTarget as HTMLElement;
    this.pressTimer = setTimeout(() => {
      this.longPressed = true;
      this.openMenu(node.id, card, at);
    }, LONG_PRESS_MS);
  }
  protected pressEnd(): void {
    clearTimeout(this.pressTimer);
  }
  /** F-185-T03: a runner choice applies to every picked step when the menu's card is one of them. */
  private menuRefs(): string[] {
    const id = this.menuFor();
    return this.picked().includes(id) ? [...this.picked()] : [id];
  }
  private readonly queueHealth = inject(QueueHealthReading);
  private readonly queueStop = viewChild(QueueStop);
  /** F-221-T04: the queue whose agent is on the step now, from the queues' own health; null without that word. */
  protected queueOn(id: string): number | null {
    return [...(this.queueHealth.health()?.values() ?? [])].find((h) => h.job?.step === id)?.queue ?? null;
  }
  /** Pause or Resume and Stop of that queue, as in its row on the Timeline (F-221-T03). */
  private queueItems(id: string): MenuItem[] {
    const queue = this.queueOn(id);
    if (queue === null || !this.forecastStore.controlsRead()) return [];
    const row = controlRows(this.forecastStore.saved(), this.forecastStore.controls(), this.queueHealth.health()).find(
      (r) => r.queue === queue,
    );
    const actions: QueueButton[] = [...(row?.hold ? [row.hold] : []), ...(row?.stop ? (['stop'] as const) : [])];
    return actions.map((a) => ({ value: `control:${a}`, label: queueActionLabel(this.t(), a, queue) }));
  }
  /** A change NERV did not take is said on the step's panel, with Try again. */
  protected async controlQueue(queue: number, action: QueueButton, step = this.menuFor()): Promise<void> {
    await this.forecastStore.control(queue, action);
    this.queueHealth.readSoon();
    if (this.forecastStore.failed().has(queue)) this.selectNode(step);
  }
  protected async onMenu(value: string): Promise<void> {
    const id = this.menuFor();
    if (value.startsWith('control:')) {
      const queue = this.queueOn(id);
      const action = value.slice(8) as QueueButton;
      if (queue === null) return;
      if (action === 'stop') this.queueStop()?.ask(queue);
      else void this.controlQueue(queue, action);
      return;
    }
    const refs = this.menuRefs();
    if (value === 'runners') {
      this.menuRunners.set(true);
      setTimeout(() => this.menuOpen.set(true));
      return;
    }
    if (value.startsWith('runner:')) return void (await this.setRunner(refs, value.slice(7) || null));
    if (value === 'suggest') return this.postSuggestion();
    if (value === 'suggest-retry') {
      setTimeout(() => this.menuOpen.set(true));
      return this.fetchSuggestion(refs);
    }
    if (value === 'suggest-open') return void this.router.navigate(['/full'], { fragment: 'needs' });
    if (value === 'suggest-pack') return void open(CODING_PACK_GUIDE, '_blank', 'noopener');
    if (value === 'pick') {
      this.picking.set(true);
      this.togglePick(id);
    } else if (value === 'pin') {
      await this.pin(id, !this.pinned(id));
    } else if (
      (value === 'park' || value === 'unpark' || value.startsWith('queue:')) &&
      (await this.positionsDraft.ready())
    ) {
      const positions = this.positionsDraft.positions();
      await this.positionsDraft.save({
        positions: value.startsWith('queue:')
          ? positionsAfterQueue(positions, id, Number(value.slice(6)))
          : positionsAfterPark(positions, id, value === 'park'),
      });
    } else if (value === 'prioritise' && (await this.positionsDraft.ready())) {
      const r = positionsAfterPrioritise(this.positionsDraft.positions(), this.graph().nodes, [id]);
      await this.positionsDraft.save({ positions: r.positions });
      this.pickAdded.set(r.added);
    }
    this.refocus(id);
  }
  private readonly injector = inject(Injector);
  /** F-164-T04: Select mode: a checkbox on each open card; the steps picked, in the order picked (numbered 1..n). */
  protected readonly picking = signal(false);
  protected readonly picked = signal<readonly string[]>([]);
  /** F-164-T04: after Prioritise these, the prerequisites it pulled in that were not picked. */
  protected readonly pickAdded = signal<readonly string[]>([]);
  protected togglePicking(): void {
    this.picking.update((on) => !on);
    this.picked.set([]);
    this.pickAdded.set([]);
  }
  protected togglePick(id: string): void {
    this.picked.update((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  }
  protected pickNumber(id: string): number {
    return this.picked().indexOf(id) + 1;
  }
  /** F-164-T04: the picked steps first in Now, each after its unfinished prerequisites, as a positions draft. */
  protected async prioritise(): Promise<void> {
    if (!this.picked().length || !(await this.positionsDraft.ready())) return;
    const r = positionsAfterPrioritise(this.positionsDraft.positions(), this.graph().nodes, this.picked());
    await this.positionsDraft.save({ positions: r.positions });
    this.pickAdded.set(r.added);
    this.picked.set([]);
  }
  /** F-164-T13: a click on a card's checkbox; with Shift it picks the range from the last picked step in queue order. */
  protected pickClick(ev: MouseEvent, id: string): void {
    // The picks drive the box through [checked]; the browser's own toggle would disagree when a range keeps it picked.
    ev.preventDefault();
    this.bulkRefused.set('');
    // A range covers only the cards with a checkbox now: the shown open steps, in queue order.
    const boxed = new Set(
      this.layout()
        .nodes.filter((p) => p.node.state !== 'done')
        .map((p) => p.node.id),
    );
    const order = this.order().filter((x) => boxed.has(x));
    this.picked.update((ids) => selectionAfterPick(ids, id, ev.shiftKey, order));
  }
  /** F-164-T13: Select their steps: every open step of the picked areas joins the selection. */
  protected pickAreas(): void {
    const add = openStepsOfAreas(this.graph().nodes, this.areas(), this.order());
    this.picked.update((ids) => [...ids, ...add.filter((id) => !ids.includes(id))]);
  }
  /** F-164-T13: the bar's count, agent and owner hours, and the forecast finish of the selection (weekends counted). */
  protected readonly pickTotalsText = computed(() => {
    const t = this.t();
    if (!this.picked().length) return t.wgPicked.replace('{n}', '0');
    const s = selectionTotals(this.graph().nodes, this.picked(), this.allForecast().items);
    const parts = [t.wgPicked.replace('{n}', '' + s.steps)];
    if (s.agentHours) parts.push(`${s.agentHours} ${t.wgHours}`);
    if (s.ownerHours) parts.push(t.wgRecapOwner.replace('{h}', '' + s.ownerHours));
    if (s.finish !== null) parts.push(t.wgPickFinish.replace('{d}', this.day(new Date(s.finish).toISOString()).short));
    return parts.join(' · ');
  });
  /** F-164-T13: the bulk actions menu and the reason a change the repositories cannot take yet is refused. */
  protected readonly bulkOpen = signal(false);
  protected readonly bulkRefused = signal('');
  protected readonly bulkItems = computed((): MenuItem[] => {
    const t = this.t();
    const queues = this.positionsDraft.positions().queues ?? [];
    return [
      ...queues.map((_, i) => ({ value: `queue:${i}`, label: t.wgMenuQueueMove.replace('{n}', queueName(i + 1)) })),
      { value: `queue:${queues.length}`, label: t.wgMenuQueueNew },
      { value: 'park', label: t.wgMenuPark },
      { value: 'unpark', label: t.wgMenuUnpark },
      { value: 'state', label: t.wgBulkState },
      { value: 'area', label: t.wgBulkArea },
    ];
  });
  /** F-164-T13: one bulk action on every picked step, saved at once in the positions draft (one batched PR). */
  protected async onBulk(value: string): Promise<void> {
    this.bulkRefused.set('');
    if (value === 'state' || value === 'area') {
      this.bulkRefused.set(value === 'state' ? this.t().wgBulkStateRefused : this.t().wgBulkAreaRefused);
      return;
    }
    if (!this.picked().length || !(await this.positionsDraft.ready())) return;
    const action: BulkAction = value.startsWith('queue:')
      ? { kind: 'queue', queue: Number(value.slice(6)) }
      : { kind: value === 'park' ? 'park' : 'unpark' };
    await this.positionsDraft.save({
      positions: positionsAfterBulk(this.positionsDraft.positions(), this.picked(), action),
    });
    this.picked.set([]);
  }
  protected stepIdOf(id: string): string {
    return id.split(':')[1] ?? id;
  }
  /** F-164-T41: the views with move buttons on their cards: Graph, Kanban (Matrix), List and Tree; not the Treemap. */
  protected readonly moveUsed = computed(
    () => this.mode() === 'tree' || (this.mode() === 'graph' && this.layoutChoice().kind !== 'treemap'),
  );
  /** B-400: a touch screen (coarse pointer): Bricks grows each small icon button to 44 px, so a List row keeps a band under its text for them. */
  private readonly coarse = signal(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  protected readonly listCoarse = computed(() => this.coarse() && this.layoutChoice().kind === 'list');
  /** A card's move group: three buttons and two gaps (24 px each, 44 px on a touch screen), and 6 px from the edge. */
  protected readonly moveW = computed(() => (this.listCoarse() ? 146 : 86));
  /** B-395, B-396: the room a List row keeps on its right for its move and menu buttons, and its checkbox in Select; at phone width none, they sit in a band under the text. */
  protected readonly listControls = computed(() =>
    this.moveUsed() && !this.listCoarse() && !this.narrow() ? this.moveW() + 4 + (this.picking() ? 50 : 0) : 0,
  );
  /** F-164-T39: the picked areas ("repo:area"): only their cards show, each with its place in its area. */
  readonly areas = input<readonly string[]>([]);
  /** B-233: the areas list, so a Your turn row names its area; the ID stands in when the list has no name for it. */
  readonly areaList = input<readonly WorkshopArea[]>([]);
  /** F-164-T39: the area under the pointer or focus in the areas panel, or none: the other areas' cards dim. */
  readonly hoverArea = input<readonly string[]>([]);
  /** F-169-T05: the refs the search box found (steps, records, areas), or null: only their cards show. */
  readonly found = input<readonly string[] | null>(null);
  /** F-169-T05: the search's words, marked on the cards' titles. */
  readonly query = input('');
  /** F-164-T29: the steps a NERV coding job is running on ("repo:STEP"), In progress in the Kanban preset. */
  readonly running = input<readonly string[]>([]);
  /** F-185-T06: each step's queue from NERV's queue state ("repo:ID" to the queue number). */
  readonly queues = input<ReadonlyMap<string, number>>(new Map());
  /** F-164-T05: the coding jobs, so a step a job runs on says which job and since when. */
  readonly jobs = input<readonly CodingJobSummary[]>([]);
  /** F-164-T05: the minute the markers are measured against, so an expired claim drops without a reload. */
  private readonly clock = signal(new Date());
  /** F-164-T05: what each step being worked on shows, from evidence only (src/working-marker.ts). */
  protected readonly working = computed(() => {
    const now = this.clock();
    const jobs = this.jobs();
    const out = new Map<string, WorkingMarker>();
    for (const n of this.graph().nodes) {
      const w = workingMarker(n, jobs, now);
      if (w) out.set(n.id, w);
    }
    return out;
  });
  /** F-164-T05: a card's marker; an open PR is left out there, as the card's top line already says "In PR #n". */
  protected cardWorking(id: string): WorkingMarker | null {
    const w = this.working().get(id);
    return w && w.source !== 'pr' ? w : null;
  }
  /** F-164-T65: a step's marker in short and in words, for the Now lane beside the graph; null without evidence. */
  workingWords(id: string): { short: string; full: string } | null {
    const w = this.working().get(id);
    return w ? { short: this.workingShort(w), full: this.workingFull(w) } : null;
  }
  /** F-164-T05: a short marker: the agent and its start, a claim and its start, or the PR. */
  protected workingShort(w: WorkingMarker): string {
    return workingShort(w, this.t(), this.language.lang());
  }
  /** F-164-T05: the marker in words, naming its source and age, for hover, screen readers and the step panel. */
  protected workingFull(w: WorkingMarker): string {
    return workingFull(w, this.t(), this.language.lang());
  }
  /** F-164-T30: on the Workshop page the view fills the window below the page bar and scrolls inside. */
  readonly fill = input(false);
  /** F-164-T52: the Your turn tab: only the owner's steps, their kind filter and count; none of the graph's controls. */
  readonly todo = input(false);
  readonly nodeSelect = output<string>();
  /** F-164-T86: a picked area's chip asks the Areas panel to take it out. */
  readonly areaOff = output<string>();
  /** F-170-T09: the view picked (graph, tree, timeline, river or backlog), so the card folds its side on the Timeline. */
  readonly viewChange = output<string>();
  /** F-164-T86: a picked area's name: its title in the areas list, else its ID. */
  protected areaTitle(ref: string): string {
    return this.areaList().find((a) => a.ref === ref)?.title ?? ref.slice(ref.indexOf(':') + 1);
  }

  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  private readonly indexStatus = inject(WorkshopStatus);
  /** F-196-T02: why a PR action waits (the index shown is stale), else empty; drafts and notes stay. */
  protected readonly prWaits = computed(() => (this.indexStatus.stale() ? this.t().liStaleWaits : ''));
  /** Cards per row: one on the phone (top to bottom), four on the Mac (left to right, then the next row). */
  private readonly narrow = signal(typeof matchMedia === 'function' && matchMedia('(max-width: 640px)').matches);
  protected readonly selectedId = linkedSignal<WorkGraphData, string>({
    source: this.graph,
    computation: (g, prev) => (prev?.value && g.nodes.some((n) => n.id === prev.value) ? prev.value : ''),
  });
  /** F-275-T01: the step whose chain alone is drawn, whole, whatever areas or search are picked; '' draws all. */
  protected readonly chainOf = linkedSignal<WorkGraphData, string>({
    source: this.graph,
    computation: (g, prev) => (g.nodes.some((n) => n.id === prev?.value) ? prev!.value : ''),
  });
  protected readonly areaPicks = computed(() => this.areas().map((ref) => ({ ref, title: this.areaTitle(ref) })));
  /** F-164: show done (off by default) and the tail stack, shared between devices through the service. */
  private readonly viewsStore = inject(WorkshopViewsStore);
  protected readonly views = this.viewsStore.views;
  protected readonly pageSize = PAGE;
  /** The steps the area pick, the search and Hide to verify leave, in queue order (done ones included). */
  private readonly filtered = computed(() => {
    const pos = new Map(this.order().map((id, i) => [id, i]));
    const chain = this.chainOf() && lineage(this.graph().nodes, this.chainOf());
    const nodes = chain
      ? this.graph().nodes.filter((n) => chain.has(n.id))
      : (this.areas().length || this.found() ? this.graph().nodes.filter((n) => !this.hidden(n)) : this.graph().nodes)
          .filter((n) => !this.hideVerify() || !toVerify(n))
          .filter((n) => !n.category || !this.hiddenCats().includes(n.category));
    return [...nodes].sort(
      (a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || a.id.localeCompare(b.id),
    );
  });
  /**
   * B-244: with Show done on, the picked areas' done steps the Areas panel counts but the graph does not list: the
   * index lists a done step only while open work depends on it.
   */
  protected readonly doneNotListed = computed(() => {
    if (!this.views().showDone || !this.areas().length) return 0;
    const picked = new Set(this.areas());
    const counted = this.areaList()
      .filter((a) => picked.has(a.ref))
      .reduce((sum, a) => sum + a.done, 0);
    const listed = this.graph().nodes.filter((n) => n.state === 'done' && picked.has(`${n.repo}:${n.area}`)).length;
    return Math.max(0, counted - listed);
  });
  /** F-164-T86: the area pick, now made in the view, leaves no step at all. */
  protected readonly pickedNone = computed(() => this.areas().length > 0 && !this.filtered().length);
  /** B-231: the done steps Show done off hides, said in the Done column with Show done in place. */
  protected readonly hiddenDone = computed(() =>
    this.views().showDone ? 0 : this.filtered().filter((n) => n.state === 'done').length,
  );
  /** F-164-T94: the steps to verify Hide to verify takes out of what the area pick and the search leave. */
  protected readonly hiddenVerify = computed(() =>
    this.hideVerify()
      ? (this.areas().length || this.found()
          ? this.graph().nodes.filter((n) => !this.hidden(n))
          : this.graph().nodes
        ).filter(toVerify).length
      : 0,
  );
  protected readonly shown = computed(() =>
    this.views().showDone ? this.filtered() : this.filtered().filter((n) => n.state !== 'done'),
  );
  /** F-205-T01: the areas folded in the Graph and the List, for this visit; each starts open. */
  private readonly foldedAreas = signal<ReadonlySet<string>>(new Set());
  protected readonly folds = computed(() => {
    const kind = this.layoutChoice().kind;
    const folded = kind === 'tree' || kind === 'list' ? this.foldedAreas() : new Set<string>();
    return foldAreas(this.shown(), this.edges(), folded, (ref) => this.areaTitle(ref));
  });
  /** F-164-T22: the category words, and the categories of the steps on screen in the set's order, for the legend. */
  protected readonly catWords = computed(() => stepCategoryWords(this.t()));
  protected readonly catLegend = computed(() => {
    if (this.layoutChoice().kind === 'treemap') return [];
    const on = new Set(this.shown().map((n) => n.category));
    return STEP_CATEGORIES.filter((c) => on.has(c));
  });
  /** F-164-T49: open steps and hours in the graph, in what the filters and the area pick leave, and selected. */
  protected readonly counts = computed(() =>
    workshopCounts(this.graph().nodes, this.shown(), this.selectedId() ? [this.selectedId()] : null),
  );
  protected countText(template: string, c: Count): string {
    const n = (x: number) => x.toLocaleString(this.language.lang() === 'it' ? 'it-IT' : 'en-US');
    const main = template.replace('{n}', n(c.steps)).replace('{h}', n(c.hours));
    // F-164-T94: with Hide to verify on, the steps to verify are counted and said to be hidden.
    const verify = this.hideVerify() ? this.t().wgCountVerifyHidden : this.t().wgCountVerify;
    return c.verify ? `${main} · ${verify.replace('{n}', n(c.verify))}` : main;
  }
  /** F-164: the focused or hovered step whose lineage is highlighted (the rest dims). */
  protected readonly focusedId = signal('');
  /** B-298: leaving a card keeps its highlight 150 ms, so moving to the next card never flashes the normal state. */
  protected readonly hover = hoverHold((id) => this.focusedId.set(id));
  /** F-164-T32: what hover and focus highlight, remembered on this device. */
  protected readonly highlightModes = ['chain', 'area', 'record'] as const;
  protected readonly highlight = signal<HighlightMode>(readHighlight());
  /** F-164-T46: the hovered or focused step, else the clicked one while its panel is open (kept focus, as bricks'
   * bx-work-graph `focus` does since bricks:F-017-T09). */
  private readonly litId = computed(() => this.focusedId() || this.selectedId());
  private readonly roles = computed(() =>
    this.litId() ? highlightRoles(this.graph().nodes, this.litId(), this.highlight()) : null,
  );
  /** F-164-T19: each drawn line's part in the highlight while a step is focused (none: the line dims). */
  private readonly lineRoles = computed(() => {
    const roles = this.roles();
    return roles ? this.drawn().map((e) => lineRole(e, roles, this.litId())) : null;
  });
  protected readonly highlightCount = computed(() => {
    const r = this.lineRoles();
    if (!r) return null;
    const n = (k: string) => r.filter((x) => x === k).length;
    const same = n('same') ? ` · ${n('same')} same` : '';
    return `${n('needs')} needs · ${n('waits')} waits · ${n('order')} order${same}`;
  });
  /** F-164-T29: Tree, Kanban or Treemap and Kanban's rows and columns, remembered on this device. F-164-T54: Kanban
   * was Matrix; its stored kind stays 'matrix', so a remembered choice is kept. */
  /** F-164-T70: one view picker: Graph (the situation tree), Tree (the text tree), Kanban, Treemap and List. */
  protected readonly viewPicks = [
    { id: 'graph', icon: 'graph', testid: 'wg-view-graph', label: () => this.t().wgViewGraph },
    { id: 'tree', icon: 'tree', testid: 'wg-view-tree', label: () => this.t().wgViewTree },
    { id: 'matrix', icon: 'kanban', testid: 'wg-layout-matrix', label: () => this.t().wgLayoutKanban },
    { id: 'treemap', icon: 'treemap', testid: 'wg-layout-treemap', label: () => this.t().wgLayoutTreemap },
    { id: 'list', icon: 'list', testid: 'wg-layout-list', label: () => this.t().wgLayoutList },
    { id: 'timeline', icon: 'timeline', testid: 'wg-view-timeline', label: () => this.t().wgViewTimeline },
    { id: 'river', icon: 'flow-lines', testid: 'wg-view-river', label: () => this.t().wgViewRiver },
    { id: 'backlog', icon: 'record', testid: 'wg-view-backlog', label: () => this.t().wgViewBacklog },
  ] as const;
  protected viewOn(id: (typeof this.viewPicks)[number]['id']): boolean {
    if (id === 'tree') return this.mode() === 'tree';
    if (id === 'timeline' || id === 'river' || id === 'backlog') return this.mode() === id;
    return this.mode() === 'graph' && this.layoutChoice().kind === (id === 'graph' ? 'tree' : id);
  }
  /** F-191-T13: the river, scrolled to its Landing zone (the agenda's train line). */
  protected readonly riverAtLanding = signal(false);
  showLanding(): void {
    this.riverAtLanding.set(true);
    this.pickView('river');
  }
  protected pickView(id: (typeof this.viewPicks)[number]['id']): void {
    this.graphMode.set(id === 'tree' || id === 'timeline' || id === 'river' || id === 'backlog' ? id : 'graph');
    if (id !== 'graph') this.zoom.set(1); // F-205-T03: the zoom is the Graph's; Kanban and List lay out at normal size
    this.viewChange.emit(this.graphMode());
    if (id !== 'tree' && id !== 'timeline' && id !== 'river' && id !== 'backlog')
      this.setLayout({ kind: id === 'graph' ? 'tree' : id });
  }
  /** F-164-T70: lines belong to the card views; elsewhere their buttons stay, disabled. */
  protected readonly linesUsed = computed(() => this.mode() === 'graph' && this.layoutChoice().kind !== 'treemap');
  /** F-205-T03 (owner 2026-12-11): zoom is the Graph's only; the other views show no zoom control. */
  protected readonly zoomUsed = computed(() => this.mode() === 'graph' && this.layoutChoice().kind === 'tree');
  protected readonly layoutChoice = signal<LayoutChoice>(readLayoutChoice());
  protected readonly layout = computed(() => {
    const c = this.layoutChoice();
    const { nodes, edges } = this.folds();
    const order = nodes.map((n) => n.id);
    if (c.kind === 'list')
      return layoutList(
        nodes,
        edges,
        order,
        Math.max(280, this.wrapWidth() - 12),
        this.listControls(),
        this.listCoarse() ? ROW_BAND_COARSE : this.moveUsed() && this.narrow() ? ROW_BAND_NARROW : 0,
      );
    if (c.kind === 'matrix')
      return layoutMatrix(
        nodes,
        edges,
        order,
        c.rows,
        c.cols,
        new Set(this.running()),
        // the wrap's padding and border, and room for a vertical scroll bar that may appear once the cards are in
        (this.wrapWidth() - 28) / this.zoom(),
        { cols: new Set(this.folded().cols), rows: new Set(this.folded().rows) },
        this.queues(),
      );
    if (c.kind === 'treemap')
      return layoutTreemap(
        nodes,
        Math.max(280, this.wrapWidth() - 12),
        this.treemapHeight(),
        this.treemapPath(),
        c.size,
        c.group,
      );
    return layoutSituationTree(nodes, edges, order, this.narrow() ? 1 : this.columns());
  });
  /** F-164-T28: which kinds of line are drawn, and the stage zoom (the canvas wrap scrolls to pan). */
  protected readonly lines = signal(readLines());
  protected readonly riverLines = signal(readRiverLines());
  /** F-164-T59: hide the steps that only wait for verification; shown by default, remembered on this device. */
  protected readonly hideVerify = signal(readHideVerify());
  /** F-164-T06: the matrix columns and lanes folded into recaps. */
  protected readonly folded = signal(readFolded());
  protected isFolded(h: { kind: string; key: string }): boolean {
    const f = this.folded();
    return h.kind === 'col' ? f.cols.includes(h.key) : h.kind === 'row' && f.rows.includes(h.key);
  }
  protected foldIcon(h: {
    kind: string;
    key: string;
  }): 'chevron-left' | 'chevron-right' | 'chevron-up' | 'chevron-down' {
    if (h.kind === 'col') return this.isFolded(h) ? 'chevron-right' : 'chevron-left';
    return this.isFolded(h) ? 'chevron-down' : 'chevron-up';
  }
  protected toggleFold(h: { kind: string; key: string }): void {
    const side = h.kind === 'col' ? 'cols' : 'rows';
    const f = this.folded();
    this.keepFolded({
      ...f,
      [side]: f[side].includes(h.key) ? f[side].filter((k) => k !== h.key) : [...f[side], h.key],
    });
  }
  private keepFolded(f: { cols: string[]; rows: string[] }): void {
    this.folded.set(f);
    keepLocal(FOLD_KEY, JSON.stringify(this.folded()));
  }
  /** A recap opens what it folds: its lane when the lane is folded, else its column. */
  protected unfold(r: LayoutRecap): void {
    this.toggleFold(this.folded().rows.includes(r.row) ? { kind: 'row', key: r.row } : { kind: 'col', key: r.col });
  }
  protected foldRecapText(r: LayoutRecap): string {
    const t = this.t();
    const parts = [t.wgRecapSteps.replace('{n}', '' + r.steps)];
    if (r.agentHours) parts.push(`${r.agentHours} ${t.wgHours}`);
    if (r.ownerHours) parts.push(t.wgRecapOwner.replace('{h}', '' + r.ownerHours));
    if (r.ownerChecks) parts.push(t.wgRecapChecks.replace('{n}', '' + r.ownerChecks));
    return parts.join(' · ');
  }
  /** F-164-T60: the categories hidden from the graph (toggle chips, any number; none on shows every category). */
  protected readonly hiddenCats = signal(readCategories());
  /** The categories of the graph's steps, in the set's order: one chip each. */
  protected readonly catPresent = computed(() => {
    const on = new Set(this.graph().nodes.map((n) => n.category));
    return STEP_CATEGORIES.filter((c) => on.has(c));
  });
  protected readonly ownerHidden = computed(() => OWNER_STEP_CATEGORIES.every((c) => this.hiddenCats().includes(c)));
  /** The lines between shown steps; a line through steps a category hides joins their neighbours, dashed. */
  private readonly edges = computed(() => {
    const cats = this.hiddenCats();
    const hidden = new Set(
      this.graph()
        .nodes.filter((n) => n.category && cats.includes(n.category))
        .map((n) => n.id),
    );
    return bridgeHidden(this.graph().edges, hidden);
  });
  protected toggleCategory(c: StepCategory): void {
    this.saveCategories(
      this.hiddenCats().includes(c) ? this.hiddenCats().filter((x) => x !== c) : [...this.hiddenCats(), c],
    );
  }
  protected toggleOwnerSteps(): void {
    const rest = this.hiddenCats().filter((c) => !OWNER_CATEGORIES.has(c));
    this.saveCategories(this.ownerHidden() ? rest : [...rest, ...OWNER_STEP_CATEGORIES]);
  }
  private saveCategories(cats: StepCategory[]): void {
    this.hiddenCats.set(cats);
    keepLocal(CATEGORIES_KEY, JSON.stringify(cats));
  }
  protected toggleHideVerify(): void {
    this.hideVerify.update((v) => !v);
    keepLocal(VERIFY_KEY, JSON.stringify(this.hideVerify()));
  }
  /** F-164-T59: done but not finished, in words: implemented and waiting for verification, or in an open PR. */
  protected waitingWords(n: WorkGraphNode): string {
    if (n.state === 'done') return '';
    const pr = n.prs.find((x) => x.state === 'open');
    if (pr) return this.t().wgInPr.replace('{n}', String(pr.number));
    return toVerify(n) ? '✓ ' + this.t().wgVerify : '';
  }
  protected readonly drawn = computed(() => this.layout().edges.filter((e) => this.lines()[e.kind]));
  protected readonly lineCount = computed(() => {
    const d = this.drawn();
    const deps = d.filter((e) => e.kind === 'dependency').length;
    return `${deps} dependency · ${d.length - deps} flow`;
  });
  protected readonly zoom = signal(1);
  /** B-213: each area ID in its own colour, by its first place in the solution area order. */
  private readonly areaColours = computed(() => areaTokens(this.graph().nodes));
  protected readonly selectedNode = computed(() => this.graph().nodes.find((n) => n.id === this.selectedId()) ?? null);
  private readonly river = viewChild(RiverView);
  protected readonly riverStep = computed(() => !!this.selectedNode() && !!this.river()?.wide());
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** F-164-T07: the matrix or the critical-path tree; the tree is the default on the phone. */
  /** F-164-T52: the Workshop's switch is Graph · Tree; the owner's to-do is the Your turn tab (`todo`). */
  protected readonly graphMode = signal<'graph' | 'tree' | 'timeline' | 'river' | 'backlog'>(
    this.narrow() ? 'tree' : 'graph',
  );
  protected readonly mode = computed(() => (this.todo() ? 'list' : this.graphMode()));
  /**
   * F-164-T23: the List view (it replaced the Your turn tab): every open step marked for the owner, in queue order,
   * within the picked area and the kind filter.
   */
  protected readonly listKind = signal('');
  protected readonly turnNowOpen = signal(sectionOpen('turnNow'));
  protected setTurnNowOpen(open: boolean): void {
    this.turnNowOpen.set(open);
    setSectionOpen('turnNow', open);
  }
  private readonly openOwnerSteps = computed(() => {
    const pos = new Map(this.order().map((id, i) => [id, i]));
    return this.graph()
      .nodes.filter((n) => n.ownerKind && n.state !== 'done' && !this.hidden(n))
      .sort((a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity) || a.id.localeCompare(b.id));
  });
  protected readonly listKinds = computed(() => [...new Set(this.openOwnerSteps().map((n) => n.ownerKind!))].sort());
  /** F-164-T75: the owner's open steps as Now, Waiting and Blocked, within the picked area and the kind filter. */
  protected areaName(n: WorkGraphNode): string {
    return this.areaList().find((a) => a.repo === n.repo && a.id === n.area)?.title ?? n.area ?? '';
  }
  protected readonly turn = computed(() => {
    const kind = this.listKind();
    const sessions = this.turnSessions();
    // F-170-T10: Not scheduled is a filter too: the owner's steps whose session is only proposed.
    const keep = (n: WorkGraphNode) =>
      !this.hidden(n) && (!kind || (kind === 'not-scheduled' ? !sessions.get(n.id)?.kept : n.ownerKind === kind));
    const d = this.clock();
    const today = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const t = yourTurn(this.graph().nodes, this.order(), today);
    return { now: t.now.filter(keep), waiting: t.waiting.filter((w) => keep(w.node)), blocked: t.blocked.filter(keep) };
  });
  /** F-185-T19: the steps a queue skipped twice in a row (GET /api/live-index/queue-batches), read for Your turn. */
  private readonly skippedEntries = signal<readonly SkippedTwiceEntry[]>([]);
  protected readonly turnSkipped = computed(() =>
    skippedTwice(this.graph().nodes, this.skippedEntries(), this.order()).filter((s) => !this.hidden(s.node)),
  );
  private async readSkippedTwice(): Promise<void> {
    try {
      const r = (await this.session.request('live-index/queue-batches')) as { skippedTwice?: SkippedTwiceEntry[] };
      this.skippedEntries.set(r.skippedTwice ?? []);
    } catch {
      /* Not read: Your turn shows no skipped steps. */
    }
  }
  /** F-207-T01: each owner step's text to paste (its acceptance's code spans), from the agenda's to-dos; only those with some. */
  protected readonly turnPaste = signal(new Map<string, readonly string[]>());
  private async readTurnPaste(): Promise<void> {
    try {
      const r = (await this.session.request('agenda')) as { agenda?: { todo?: { id: string; paste: string[] }[] } };
      this.turnPaste.set(new Map((r.agenda?.todo ?? []).filter((s) => s.paste.length).map((s) => [s.id, s.paste])));
    } catch {
      /* Not read: the Your turn rows show no text to paste. */
    }
  }
  /**
   * F-164-T82: Waiting and Blocked drawn by bricks' bx-work-graph when their steps wait on unfinished steps: the steps
   * waited on outside the group first, dimmed, then the group's; a line per dependency. No lines: the grid stays.
   */
  protected readonly turnGraphs = computed(() => {
    const t = this.turn();
    const all = this.graph().nodes;
    const draw = (group: readonly WorkGraphNode[]) => {
      const l = turnLines(group, all);
      return {
        edges: l.edges,
        nodes: l.cards.map((n, i): BxCard => ({
          id: n.id,
          label: n.title,
          // B-296-T01: what the Steps tab's cards carry, for bricks and its text list.
          project: repoMark(this.graph().repos, n.repo).name,
          projectIcon: this.graph().repos.find((r) => r.id === n.repo)?.emoji ?? undefined,
          area: this.areaName(n),
          kind: n.ownerKind ?? undefined,
          subtitle: this.turnWhy(n),
          rank: i + 1,
          remainingHours: n.ownerKind ? n.ownerHours : n.remainingHours,
          actualHours: null,
          slack: n.slack,
          state: n.state,
          critical: n.onCriticalPath,
        })),
        dim: Object.fromEntries([...l.context].map((id) => [id, 'dim'])) as Record<string, WorkGraphHighlight>,
      };
    };
    return { waiting: draw(t.waiting.map((w) => w.node)), blocked: draw(t.blocked) };
  });
  /**
   * F-170-T17: each owner's step's session, from the same forecast and saved settings as the Timeline's calendar:
   * keeping or moving one in either place shows in the other at once.
   */
  private readonly forecastStore = inject(ForecastStore);
  protected readonly forecastNow = Date.now();
  protected readonly lateNotes = inject(LateNotes);
  protected readonly turnSessions = computed(() => {
    const { speed, settings } = this.forecastStore.plan(this.graph().nodes, this.forecastNow);
    return ownerSessions(forecast(this.filtered(), settings, speed, this.forecastNow), settings.confirmed);
  });
  /** F-164-T13: the forecast of the whole graph, for the selection's finish date (read only with a selection). */
  protected readonly runForecast = computed(() => {
    const { speed, settings } = this.forecastStore.plan(this.graph().nodes, this.forecastNow);
    return (nodes: readonly WorkGraphNode[]) => forecast(nodes, settings, speed, this.forecastNow);
  });
  private readonly allForecast = computed(() => this.runForecast()(this.graph().nodes));
  /** F-170-T10: the hours of the owner's open steps with no kept session, for the Not scheduled filter. */
  protected readonly unscheduledHours = computed(() => {
    const sessions = this.turnSessions();
    const hours = this.openOwnerSteps()
      .filter((n) => sessions.has(n.id) && !sessions.get(n.id)!.kept)
      .reduce((sum, n) => sum + (n.ownerHours ?? 0), 0);
    return Math.round(hours * 10) / 10;
  });
  protected readonly sessionTime = `${String(SESSION_HOUR).padStart(2, '0')}:00`;
  protected keepSession(id: string, day: string): void {
    this.forecastStore.confirm([id], day);
  }
  protected pickSession(id: string, e: Event): void {
    const day = (e.target as HTMLInputElement).value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    // F-186-T02: moving the only step out of an evening leaves it empty; no other session is proposed there.
    const sessions = this.turnSessions();
    const from = sessions.get(id)?.day;
    const alone = !!from && [...sessions.values()].filter((s) => s.day === from).length === 1;
    this.forecastStore.confirm([id], day, alone ? from : undefined);
  }
  /** The steps the Your turn graphs draw, by id. */
  protected readonly turnCards = computed(() => new Map(this.graph().nodes.map((n) => [n.id, n])));
  /** A Your turn card's last line: its kind and area, then why it waits (or that it is waited on). */
  protected turnWhy(n: WorkGraphNode): string {
    const why = !n.ownerKind
      ? ''
      : n.state === 'blocked'
        ? n.block
          ? this.blockWords(n.block)
          : ''
        : this.waitWhy(
            n,
            n.dependsOn.filter((id) => (this.turnCards().get(id) ?? this.metDone().get(id))?.state !== 'done'),
          );
    return [n.ownerKind ? this.kindWord(n.ownerKind) : '', this.areaName(n), why].filter(Boolean).join(' · ');
  }
  /** Bricks' work graph words in the page's language. */
  protected readonly bxLabels = computed((): Partial<WorkGraphLabels> => ({
    graph: this.t().wgBxGraph,
    textList: this.t().wgBxTextList,
    view: this.t().wgBxView,
    lineFrom: this.t().wgBxLineFrom,
    lineTo: this.t().wgBxLineTo,
    dependsOn: this.t().wgBxDependsOn,
    unlocks: this.t().wgBxUnlocks,
    critical: this.t().wgBxCritical,
    slack: this.t().wgBxSlack,
    hours: this.t().wgHours,
    cycle: this.t().wgBxCycle,
    done: this.t().wgBxDone,
    available: this.t().wgBxAvailable,
    locked: this.t().wgBxLocked,
    blocked: this.t().wgBxBlocked,
    needs: this.t().wgBxNeeds,
    waits: this.t().wgBxWaits,
  }));
  /** Opens a step's panel; Escape returns focus to what had it (Your turn cards, F-164-T65 the side column's lanes). */
  openKeepingFocus(id: string): void {
    this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.selectNode(id);
  }
  /** F-164-T79: a waiting step's calendar wait, then what else it waits on: "from 15 Dec · after Beta F-010-T01". */
  protected waitWhy(n: WorkGraphNode, ids: readonly string[]): string {
    const dated = depDay(n, isoDay(Date.now()));
    const from = dated?.kind === 'until' ? this.t().wgTurnFrom.replace('{date}', this.day(dated.day).short) : '';
    return [from, this.waitsText(ids)].filter(Boolean).join(' · ');
  }
  /** F-164-T75: what a waiting step waits on: "after Beta F-010-T01". */
  protected waitsText(ids: readonly string[]): string {
    const names = ids.map((id) => {
      const [repo, step] = id.split(':');
      return `${repoMark(this.graph().repos, repo ?? '').name} ${step ?? id}`;
    });
    return names.length ? this.t().wgTurnAfter.replace('{steps}', names.join(', ')) : '';
  }
  protected readonly todoCount = computed(() => {
    const steps = this.turn().now;
    const hours = Math.round(steps.reduce((a, n) => a + (n.ownerHours ?? 0), 0) * 100) / 100;
    return this.t().wgTodoCount.replace('{n}', String(steps.length)).replace('{h}', String(hours));
  });
  /** F-164-T23: the selected owner step's procedure (its task's ownerLink), read through the live index. */
  protected readonly ownerLink = signal('');
  protected readonly rankOf = computed(() => new Map(this.order().map((id, i) => [id, i + 1])));
  protected readonly areaPos = computed(() => areaPositions(this.order(), this.graph().nodes, this.areas()));
  /** F-164-T39: outside the picked areas or the search, a step does not show. */
  protected hidden(n: WorkGraphNode): boolean {
    const found = this.foundSet();
    const areas = this.areas();
    return (areas.length > 0 && !areas.includes(`${n.repo}:${n.area}`)) || (!!found && !matchesFound(n, found));
  }
  /** F-164-T39: outside the area under the pointer or focus, a card recedes. */
  protected outside(n: WorkGraphNode): boolean {
    return this.hoverArea().length > 0 && !this.hoverArea().includes(`${n.repo}:${n.area}`);
  }
  /** F-169-T05: the refs the search found, or null when nothing is searched. */
  private readonly foundSet = computed(() => {
    const f = this.found();
    return f ? new Set(f) : null;
  });
  /** F-169-T05: a card title in parts, the query's words marked; one plain part when nothing is searched. */
  protected titleParts(title: string): { text: string; mark: boolean }[] {
    const q = this.query();
    return q && this.found() && !isIdQuery(q) ? searchMarks(title, q) : [{ text: title, mark: false }];
  }
  /** F-197-T01: the rows the owner opened; the Tree lists what the filters leave (the toolbar's Goal filter included). */
  private readonly treeToggled = signal<ReadonlySet<string>>(new Set());
  /** F-205-T02: how many of the Tree's rows are drawn; more as the reader nears the last. */
  protected readonly treeRows = signal(PAGE);
  protected readonly treeDrawn = computed(() => this.tree().slice(0, this.treeRows()));
  protected readonly tree = computed(() =>
    treeRows(this.filtered(), this.rankOf(), this.treeToggled(), this.layoutChoice().group),
  );

  private readonly edgesCanvas = viewChild<ElementRef<HTMLCanvasElement>>('edges');
  private readonly wrap = viewChild<ElementRef<HTMLElement>>('wrap');
  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');
  /** B-217: the part of the stage the line canvas covers (what can be seen plus a margin), never the whole stage. */
  protected readonly seen = signal<Seen>({ x: 0, y: 0, width: 0, height: 0 });
  /** F-205-T02: a step drawn wherever it is: the one to bring into view, or the focused or selected one. */
  private readonly revealed = signal<{ id: string; focus: boolean } | null>(null);
  /** The card that has the focus, or had it last: drawn wherever it is, or the focus would fall to the page. */
  protected readonly focusedCard = signal('');
  private readonly kept = computed(() => [this.revealed()?.id ?? '', this.focusedCard(), this.selectedId()]);
  private place: Place | null = null;
  /** The selected step when this view does not hold it: a done one while they are hidden, a filtered or a folded one. */
  protected readonly notShown = computed(() => {
    const id = this.selectedId();
    const cards = this.mode() === 'tree' || this.mode() === 'graph';
    return id && cards && !this.inView(id) ? (this.graph().nodes.find((n) => n.id === id)?.stepId ?? '') : '';
  });
  private readonly inView = (id: string): boolean =>
    this.mode() === 'tree'
      ? this.tree().some((r) => r.key === id)
      : this.mode() === 'graph' && this.layout().nodes.some((p) => p.node.id === id);
  /** Brings a step's card into view (a link, a search, an opened area), with its group open in the Tree. */
  protected reveal(id: string, focus = false): void {
    const node = this.graph().nodes.find((n) => n.id === id);
    if (!node) return this.revealed.set(this.folds().heads.has(id) ? { id, focus } : null);
    this.foldedAreas.update((f) => (f.has(areaRef(node)) ? new Set([...f].filter((x) => x !== areaRef(node))) : f));
    if (this.mode() === 'tree') {
      const path = treePath(openTree(this.filtered(), this.rankOf(), this.layoutChoice().group), id);
      if (path) {
        this.treeToggled.update((s) => new Set([...s, ...path.keys]));
        this.treeRows.update((n) => Math.max(n, path.at + PAGE));
      }
    }
    this.revealed.set({ id, focus });
  }
  /** B-238: canvas pixels per CSS pixel, so lines stay sharp and whole on a high-density screen. */
  protected readonly pixelRatio = signal(1);
  /** F-164-T28, F-164-T67: as many cards side by side as the canvas has room for (220 px each, 28 px apart). */
  /** F-164-T17: cards per row from the canvas width at the current zoom; one on the phone. */
  private readonly columns = computed(() => columnsFor(this.wrapWidth(), this.zoom()));
  private readonly wrapWidth = signal(1200);
  /** F-164-T87: the treemap takes the height the filling view leaves under its controls (fixed on the phone). */
  private readonly wrapRoom = signal(0);
  private readonly treemapHeight = computed(() =>
    this.narrow() ? 640 : this.fill() && this.wrapRoom() ? Math.max(240, this.wrapRoom()) : 560,
  );
  private readonly viewBox = viewChild<ElementRef<HTMLElement>>('view');
  /** F-164-T30: on the phone, the view's height when it fills the window: from its top to the window's bottom, at
   * least 320 px (F-164-T68: a wide screen gives it the height by layout). */
  protected readonly viewMax = signal(600);
  private readonly theme = inject(ThemeService);

  constructor() {
    // F-250-T01: the selected step is what the chat with Misato is about.
    const chat = inject(MisatoChat);
    effect(() => {
      chat.item.set(this.selectedId());
    });
    // F-205-T02 (owner 2026-12-27): the graph opens at the start of the order; the place kept before goes.
    forgetWindow();
    void this.viewsStore.read();
    void this.readNotes();
    // F-185-T19: Your turn reads the steps skipped twice when it shows.
    effect(() => {
      if (this.todo())
        untracked(() => {
          void this.readSkippedTwice();
          void this.readTurnPaste();
        });
    });
    // Lines go on a canvas: one element under every card, so no line ever sits partly under a card's text.
    afterRenderEffect(() => {
      this.drawn();
      this.seen();
      const ratio = this.pixelRatio();
      const roles = this.lineRoles();
      this.theme.tokens();
      const canvas = this.edgesCanvas()?.nativeElement;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;
      drawLines(canvas, ctx, this.drawn(), roles, this.seen(), ratio, this.layoutChoice().kind === 'list');
    });
    const destroy = inject(DestroyRef);
    const tick = setInterval(() => this.clock.set(new Date()), 60_000);
    destroy.onDestroy(() => {
      clearInterval(tick);
      this.stopRunnerPoll();
    });
    // B-217: the canvas follows what can be seen: after a render (layout, zoom) and, once a frame, on any scroll.
    const measureSeen = (fresh = false) => {
      const stage = this.stage()?.nativeElement;
      if (!stage) return;
      const clips = [this.wrap(), this.fill() ? this.viewBox() : undefined]
        .filter((r) => !!r)
        .map((r) => r.nativeElement.getBoundingClientRect());
      const box = stage.getBoundingClientRect();
      const at = { stage, box, clips, zoom: this.zoom(), kind: this.layoutChoice().kind };
      const was = fresh ? this.place : null;
      this.place = placeNow(at, this.layout().nodes, untracked(this.selectedId));
      // The open sheet can also wrap the toolbar, which leaves the view less height.
      if (was?.whole && was.nodes !== this.place.nodes)
        this.revealed.set({ id: untracked(this.selectedId), focus: false });
      if (was && putBack(at, was, this.place)) return measureSeen();
      const next = seenWindow(
        box,
        [...clips, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }],
        this.zoom(),
        this.layout(),
        fresh ? { x: 0, y: 0, width: 0, height: 0 } : untracked(this.seen),
      );
      this.pixelRatio.set(Math.max(1, Math.round(devicePixelRatio || 1)));
      const now = untracked(this.seen);
      if (next.x !== now.x || next.y !== now.y || next.width !== now.width || next.height !== now.height)
        this.seen.set(next);
    };
    afterRenderEffect(() => {
      this.layout();
      this.zoom();
      measureSeen(true);
    });
    afterRenderEffect(() => {
      const to = this.revealed();
      this.cards();
      this.treeDrawn();
      const card =
        to &&
        this.host.nativeElement.querySelector<HTMLElement>(
          `.wg-view :is([data-node-id="${CSS.escape(to.id)}"], [data-area-head="${CSS.escape(to.id)}"])`,
        );
      // One that this view does not hold is let go, so nothing jumps to it later; `notShown` says so.
      if (to && !card && !this.inView(to.id)) this.revealed.set(null);
      if (!to || !card) return;
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      untracked(() => measureSeen()); // before the open sheet makes the graph narrower, so the card stays on screen
      if (to.focus) card.focus();
      this.revealed.set(null);
    });
    onScrollFrame(destroy, () => measureSeen());
    // F-164-T30: while the task panel is open the page knows it, so on the phone everything under it is hidden.
    // F-164-T41: a positions draft saved earlier is read back, so the numbers follow it.
    void this.positionsDraft.restore();
    // F-164-T57: the Misato chat talks about the selected step, so using it keeps the selection. F-221-T04: so does
    // the question before a queue's Stop, whose answer shows on the panel.
    const keeps = (ev: Event) =>
      ev
        .composedPath()
        .some((el) => el instanceof Element && ['nerv-workshop-chat', 'nerv-queue-stop'].includes(el.localName));
    const onDocClick = (ev: MouseEvent) => {
      if (!this.selectedId() || this.ignoreOutsideClick) return;
      // The whole Bricks sheet counts as the panel, its resize edge too; beside the River its column and cards do.
      const panel = this.panel()?.nativeElement.closest('dialog');
      if (this.riverStep() && this.river()?.inColumn(ev)) return;
      if (panel && ev.composedPath().includes(panel)) return;
      if (keeps(ev)) return;
      this.closePanel();
    };
    const onDocKeydown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.selectedId() && !keeps(ev) && !(this.riverStep() && ev.defaultPrevented)) {
        ev.preventDefault();
        this.closePanel();
      }
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKeydown);
    effect(() =>
      document.documentElement.classList.toggle('wg-sheet-open', !!this.selectedNode() && !this.riverStep()),
    );
    // Owner 2026-12-16 ("room"): the open sheet never covers the Workshop; the page sits beside it (web/src/styles.css).
    // Bricks keeps the sheet's width inside bx-dialog, so it is measured here.
    effect((cleanup) => sheetRoom(this.panel()?.nativeElement.closest('dialog'), cleanup));
    destroy.onDestroy(() => {
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeydown);
      document.documentElement.classList.remove('wg-sheet-open');
      if (this.copyTimer) clearTimeout(this.copyTimer);
    });
    effect((cleanup) => {
      const el = this.wrap()?.nativeElement;
      if (!el || typeof ResizeObserver !== 'function') return;
      const view = this.viewBox()?.nativeElement;
      const measure = () => {
        this.wrapWidth.set(el.clientWidth);
        // the wrap's border and padding (10 px) and the view's bottom edge
        if (view)
          this.wrapRoom.set(Math.floor(view.getBoundingClientRect().bottom - el.getBoundingClientRect().top - 12));
      };
      const watch = new ResizeObserver(measure);
      watch.observe(el);
      if (view) watch.observe(view);
      cleanup(() => watch.disconnect());
    });
    effect((cleanup) => {
      const el = this.viewBox()?.nativeElement;
      if (!el || !this.fill() || typeof ResizeObserver !== 'function') return;
      const measure = () =>
        this.viewMax.set(Math.max(320, Math.floor(innerHeight - (el.getBoundingClientRect().top + scrollY) - 16)));
      const watch = new ResizeObserver(measure);
      watch.observe(document.body);
      // B-361: the lines above the view (its toolbar, which the River leaves out) move its top while the page keeps
      // its height: the view's own parent changes then.
      if (el.parentElement) watch.observe(el.parentElement);
      addEventListener('resize', measure);
      measure();
      cleanup(() => {
        watch.disconnect();
        removeEventListener('resize', measure);
      });
    });
    if (typeof matchMedia !== 'function') return;
    const media = matchMedia('(max-width: 640px)');
    const onChange = () => this.narrow.set(media.matches);
    media.addEventListener('change', onChange);
    const touch = matchMedia('(pointer: coarse)');
    const onTouch = () => this.coarse.set(touch.matches);
    touch.addEventListener('change', onTouch);
    destroy.onDestroy(() => {
      media.removeEventListener('change', onChange);
      touch.removeEventListener('change', onTouch);
    });
  }

  private readonly session = inject(Session);
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  /** The card that opened the panel, focused again when it closes. */
  private opener: HTMLElement | null = null;
  protected readonly docFile = signal('');
  protected readonly docRepo = signal('');
  protected readonly doc = signal<{
    state: 'loading' | 'ready' | 'missing';
    html: string;
    reason: string;
    truncated: boolean;
  }>({
    state: 'loading',
    html: '',
    reason: '',
    truncated: false,
  });
  /** The open document on GitHub: the step's source link with the document's path in place of the step file. */
  protected readonly docUrl = computed(() => this.githubFile(this.docFile()));

  /** True in the focused step's lineage, false outside it, null when no step is focused. */
  protected inLineage(id: string): boolean | null {
    const roles = this.roles();
    return roles ? roles.has(id) : null;
  }

  /** F-164-T19: "needs" for a step the focused one needs, "waits" for one waiting on it, else ''. */
  protected roleOf(id: string): string {
    const role = this.roles()?.get(id);
    return role === 'needs' || role === 'waits' ? role : '';
  }

  protected toggleTree(key: string): void {
    this.treeToggled.update((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  /** F-197-T01: a group row's name: the project's, the area's title, or the record's ID and title. */
  protected groupName(r: Extract<TreeRow<WorkGraphNode>, { kind: 'group' }>): string {
    const [, repo = '', area = ''] = r.key.split(':');
    if (r.level === 'macro') return this.macroName(r.name);
    if (r.level === 'project') return repoMark(this.graph().repos, r.name).name;
    if (r.level === 'area') return this.areaList().find((a) => a.repo === repo && a.id === area)?.title ?? r.name;
    const title = this.graph().records.find((x) => x.repo === repo && x.recordId === r.name)?.title;
    return title ? `${r.name} · ${title}` : r.name;
  }

  /** F-197-T01: a group's open steps and hours left; a group with none open, its done steps. */
  protected groupText(r: Extract<TreeRow<WorkGraphNode>, { kind: 'group' }>): string {
    const t = this.t();
    return r.open
      ? t.wgTreeOpen.replace('{open}', String(r.open)).replace('{hours}', String(r.hours))
      : '✓ ' + t.wgTreeDone.replace('{count}', String(r.done));
  }

  protected titleOf(id: string): string {
    return this.shortTitle(this.fullTitleOf(id));
  }

  protected fullTitleOf(id: string): string {
    return (this.graph().nodes.find((n) => n.id === id) ?? this.metDone().get(id))?.title ?? '';
  }

  /** F-205-T02: which steps are drawn and how many are folded; the Kanban's do not stand in order, so how many. */
  protected readonly windowText = computed(() => {
    const kind = this.layoutChoice().kind;
    if (this.mode() === 'tree') return treeLine(this.t(), this.treeDrawn(), this.tree(), this.filtered().length);
    if (kind === 'treemap') return '';
    const part = drawnSteps(this.page(), this.layout().nodes, this.folds().heads);
    return stepsLine(this.t(), part, this.shown().length, kind !== 'matrix');
  });
  /** F-205-T01: a folded area's open steps and hours left. */
  protected stepsText(steps: readonly WorkGraphNode[]): string {
    return stepsLeft(steps, this.t().wgTreeOpen);
  }

  /** F-169-T02: the owner's notes on steps, by step id. */
  protected readonly notes = signal<ReadonlyMap<string, string>>(new Map());
  private setNotes(list: unknown): void {
    const notes = (list as { notes?: { ref: string; text: string }[] }).notes ?? [];
    this.notes.set(new Map(notes.map((n) => [n.ref, n.text])));
  }
  private async readNotes(): Promise<void> {
    try {
      this.setNotes(await this.session.request('live-index/notes'));
    } catch {
      /* No notes shown when the service cannot answer. */
    }
  }
  protected async saveNote(ref: string, text: string): Promise<void> {
    try {
      await this.session.request('live-index/notes', { method: 'PUT', body: JSON.stringify({ ref, text }) });
      await this.readNotes();
    } catch {
      /* Not saved: the panel keeps showing what the service holds. */
    }
  }
  protected async removeNote(ref: string): Promise<void> {
    try {
      this.setNotes(
        await this.session.request(`live-index/notes?${new URLSearchParams({ ref }).toString()}`, { method: 'DELETE' }),
      );
    } catch {
      /* Not removed: the next read shows what the service holds. */
    }
  }

  /** F-169-T06: Explain's answer for the open step, marked as model text, or why there is none. */
  protected readonly explainText = signal('');
  protected readonly explainState = signal('');
  protected async explain(ref: string): Promise<void> {
    const t = this.t();
    this.explainText.set('');
    this.explainState.set(t.wgExplaining);
    try {
      const r = (await this.session.request('live-index/explain', {
        method: 'POST',
        body: JSON.stringify({ ref, language: this.language.lang() }),
      })) as { state: 'ready'; text: string } | { state: 'failed'; reason: string };
      if (this.selectedId() !== ref) return;
      this.explainState.set(r.state === 'ready' ? '' : r.reason);
      this.explainText.set(r.state === 'ready' ? r.text : '');
    } catch (e) {
      if (this.selectedId() === ref) this.explainState.set(e instanceof Error ? e.message : t.wgExplainFailed);
    }
  }

  /** F-169-T04: sending every note into its step's record: one PR per repository, behind the owner's Orange card. */
  protected readonly noteCommit = signal('');
  protected async commitNotes(): Promise<void> {
    // F-196-T02: the notes PR waits for a fresh index, never queued; the notes stay saved in NERV.
    if (this.prWaits()) return;
    const t = this.t();
    this.noteCommit.set(t.wgNotesSending);
    try {
      const { notes } = (await this.session.request('live-index/notes')) as {
        notes: { ref: string; text: string; updated: string }[];
      };
      const request = { notes };
      const proposal = (await this.session.request('live-index/notes/propose', {
        method: 'POST',
        body: JSON.stringify(request),
      })) as { ok: true; title: string } | { ok: false; message: string };
      if (!proposal.ok) return void this.noteCommit.set(`${t.wgNotesFailed} ${proposal.message}`);
      const act = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({
          request: proposal.title,
          tool: 'solution.notes_pr',
          args: request,
          stage: 'production',
        }),
      })) as { outcome: string; reason?: string };
      this.noteCommit.set(
        act.outcome === 'approval'
          ? t.wgNotesWaiting
          : act.outcome === 'grant'
            ? t.wgNotesSent
            : `${t.wgNotesFailed} ${act.reason ?? ''}`,
      );
      await this.readNotes();
    } catch (e) {
      this.noteCommit.set(`${t.wgNotesFailed} ${e instanceof Error ? e.message : ''}`);
    }
  }

  /**
   * F-185-T03: a runner for steps goes to their task files through one PR per repository, behind the owner's card
   * (solution.runner_pr); nothing changes here until the index shows the merged runner.
   */
  protected readonly runnerState = signal('');
  /** Posts the owner's card; true when it waits on the owner. A refusal or failure is said in the status line. */
  private async setRunner(refs: readonly string[], runner: string | null, evidence?: string): Promise<boolean> {
    if (this.prWaits()) {
      this.runnerState.set(this.prWaits());
      return false;
    }
    const t = this.t();
    const repos = [...new Set(refs.map((r) => r.split(':')[0]))];
    const n = refs.length;
    try {
      const act = (await this.session.request('actions', {
        method: 'POST',
        body: JSON.stringify({
          request: `Runner for ${n} step${n === 1 ? '' : 's'} in ${repos.join(' and ')}: ${runner ?? 'no runner'} (${repos.length} PR${repos.length === 1 ? '' : 's'})${evidence ? `. ${evidence}` : ''}`,
          tool: 'solution.runner_pr',
          args: { runners: refs.map((ref) => ({ ref, runner, ...(evidence ? { evidence } : {}) })) },
          stage: 'production',
        }),
      })) as { outcome: string; reason?: string; sortieId?: string; actionId?: string; approvalId?: string };
      if (act.outcome !== 'approval') {
        this.runnerState.set(`${t.wgRunnerFailed} ${act.reason ?? ''}`);
        return false;
      }
      this.runnerState.set(`${t.wgRunnerWaiting}${evidence ? ` ${evidence}` : ''}`);
      if (act.sortieId && act.actionId) this.watchRunnerCard(refs, act.sortieId, act.actionId, act.approvalId ?? null);
      return true;
    } catch (e) {
      this.runnerState.set(`${t.wgRunnerFailed} ${e instanceof Error ? e.message : ''}`);
      return false;
    }
  }

  /**
   * F-185-T28: the menu's Suggest runner item. The suggestion is read when the menu opens (it writes nothing, from the
   * cached Gauntlet evidence), so the item shows a loader, then the runner with its coding cases, or is disabled with
   * its reason; one click posts the owner's card and the item turns into a check that opens it.
   */
  protected readonly suggestion = signal<SuggestState>({ state: 'loading' });
  private suggestFor = '';
  private async fetchSuggestion(refs: readonly string[]): Promise<void> {
    const key = refs.join(',');
    this.suggestFor = key;
    // A card already posted for these steps stays a check that opens it until the owner decides.
    if (refs.every((r) => this.runnerPending().has(r))) return void this.suggestion.set({ state: 'posted' });
    this.suggestion.set({ state: 'loading' });
    let next: SuggestState;
    try {
      const answer = (await this.session.request('live-index/runners/suggest', {
        method: 'POST',
        body: JSON.stringify({ refs }),
      })) as SuggestAnswer;
      next = suggestStateOf(answer, (ref) => this.nodeById().get(ref)?.runner ?? null);
    } catch (e) {
      next = { state: 'error', message: e instanceof Error ? e.message : String(e) };
    }
    // B-548: bx-menu places itself again when its items change; closing and reopening it here lost a key pressed meanwhile.
    if (this.suggestFor === key) this.suggestion.set(next);
  }
  private async postSuggestion(): Promise<void> {
    const s = this.suggestion();
    if (s.state !== 'ready') return;
    const key = this.suggestFor;
    this.suggestion.set({ state: 'posting' });
    setTimeout(() => this.menuOpen.set(true));
    const posted = await this.setRunner(s.refs, s.runner, s.evidence);
    if (this.suggestFor !== key) return;
    this.suggestion.set(posted ? { state: 'posted' } : { state: 'error', message: this.runnerState() });
  }

  /** F-185-T28: the steps whose runner card waits on the owner; their cards say so until it is decided. */
  protected readonly runnerPending = signal<ReadonlySet<string>>(new Set());
  private runnerCards: {
    refs: readonly string[];
    sortieId: string;
    actionId: string;
    approvalId: string | null;
    after: number;
  }[] = [];
  private runnerPoll: ReturnType<typeof setInterval> | null = null;
  private watchRunnerCard(
    refs: readonly string[],
    sortieId: string,
    actionId: string,
    approvalId: string | null,
  ): void {
    this.runnerCards.push({ refs, sortieId, actionId, approvalId, after: 0 });
    this.runnerPending.update((p) => new Set([...p, ...refs]));
    this.runnerPoll ??= setInterval(() => void this.pollRunnerCards(), 5000);
  }
  private async pollRunnerCards(): Promise<void> {
    for (const c of [...this.runnerCards]) {
      try {
        const events = (await this.session.request(`sorties/${c.sortieId}/events?after=${c.after}`)) as {
          sequence: number;
          kind: string;
          actionId: string | null;
          payload: unknown;
        }[];
        if (events.length) c.after = Math.max(...events.map((e) => e.sequence));
        if (reorderOutcome(events, c.actionId, c.approvalId).state !== 'waiting')
          this.runnerCards = this.runnerCards.filter((x) => x !== c);
      } catch {
        /* A failed poll keeps waiting; the next one retries. */
      }
    }
    this.runnerPending.set(new Set(this.runnerCards.flatMap((c) => c.refs)));
    if (!this.runnerCards.length) this.stopRunnerPoll();
  }
  private stopRunnerPoll(): void {
    if (this.runnerPoll !== null) clearInterval(this.runnerPoll);
    this.runnerPoll = null;
  }
  private readonly router = inject(Router);

  /** Applied here at once and saved as a change, so two quick clicks never overwrite each other. */
  private readonly timeline = viewChild(TimelineView);
  private readonly backlog = viewChild(BacklogView);
  /** F-205-T01: the Treemap is one map of every step, with no groups to fold. */
  protected readonly noGroups = computed(() => this.mode() === 'graph' && this.layoutChoice().kind === 'treemap');
  protected foldWords(label: string): string {
    return this.noGroups() ? `${label}: ${this.t().wgNoGroups}` : label;
  }
  /** F-205-T01: Collapse all and Expand all fold and open the groups of the view on screen, never its results. */
  protected foldAll(fold: boolean): void {
    const mode = this.mode();
    if (mode === 'timeline') {
      this.timeline()?.foldAll(fold);
      void this.setViews({ expanded: !fold });
    } else if (mode === 'backlog') this.backlog()?.foldAll(fold);
    else if (mode === 'tree') {
      const rows = fold ? [] : openTree(this.filtered(), this.rankOf(), this.layoutChoice().group);
      this.treeToggled.set(new Set(rows.filter((r) => r.kind !== 'node').map((r) => r.key)));
    } else if (this.layoutChoice().kind === 'matrix') {
      const rows = this.layout().heads.filter((h) => h.kind === 'row');
      this.keepFolded({ cols: fold ? this.folded().cols : [], rows: fold ? rows.map((h) => h.key) : [] });
    } else this.foldedAreas.set(new Set(fold ? this.shown().map(areaRef) : []));
  }
  protected setViews(change: Partial<WorkshopViews>): Promise<void> {
    return this.viewsStore.set(change);
  }

  protected openNode(id: string, ev: Event): void {
    if (this.longPressed) {
      this.longPressed = false; // the click that ends a long press opened the menu, not the panel
      return;
    }
    // A treemap tile's button is inside bx-step-card, whose own element takes no focus.
    const at = ev.currentTarget as HTMLElement | null;
    this.opener = at?.querySelector('button') ?? at;
    // F-275-T01: a second click ends the pick; the second half of a double click does not.
    if (id !== this.selectedId()) this.selectNode(id);
    else if ((ev as MouseEvent).detail < 2) this.closePanel();
  }

  /** F-164-T66: lights a step's card and lineage from outside the graph, as hovering it does ('' ends it). */
  light(id: string): void {
    if (id) this.hover.show(id);
    else this.hover.clear();
  }

  /** F-189-T01: the steps this panel showed, for Back and Forward; a closed panel starts a new history. */
  protected readonly history = signal<PanelHistory>(EMPTY_HISTORY);
  protected goBack(): void {
    this.travel(back(this.history()));
  }
  protected goForward(): void {
    this.travel(forward(this.history()));
  }
  private travel(next: PanelHistory): void {
    if (next === this.history() || !next.current) return;
    if (this.selectNode(next.current, true)) this.history.set(next);
  }

  /** Opens a step's panel; F-164-T31: the runway panel opens a block's step here too. */
  selectNode(id: string, fromHistory = false): boolean {
    const node = this.graph().nodes.find((n) => n.id === id);
    if (!node) return false;
    if (!fromHistory) this.history.update((h) => visit(h, id));
    this.ignoreOutsideClick = true;
    setTimeout(() => (this.ignoreOutsideClick = false), 0);
    this.selectedId.set(id);
    if (this.chainOf()) this.chainOf.set(id);
    this.reveal(id);
    this.ownerLink.set('');
    this.explainText.set('');
    this.explainState.set('');
    this.recapNext.set(null);
    this.acceptance.set([]);
    this.stepPaste.set([]);
    this.stepOptions.set([]);
    this.recordProblem.set(null);
    this.proposals.set([]);
    this.featureMock.set(null);
    void this.readStepFields(id);
    void this.readProposals(id);
    void this.readMock(id, node.repo, node.parent);
    this.nodeSelect.emit(id);
    const { repo, file } = recordDocOf(node);
    void this.loadDoc(repo, file, `${repo}:${file.slice(file.lastIndexOf('/') + 1, -3)}`);
    setTimeout(() => !this.riverStep() && this.panel()?.nativeElement.focus());
    return true;
  }

  /** F-164-T10: the selected step's own fields from its JSON: an owner step's procedure link, its acceptance list. */
  private async readStepFields(id: string): Promise<void> {
    try {
      const r = (await this.session.request(`live-index/record?${new URLSearchParams({ ref: id }).toString()}`)) as {
        state: string;
        ownerLink?: string | null;
        acceptance?: string[];
        paste?: string[];
        options?: string[];
      };
      if (this.selectedId() !== id || r.state !== 'ready') return;
      if (r.ownerLink) this.ownerLink.set(r.ownerLink);
      this.acceptance.set(Array.isArray(r.acceptance) ? r.acceptance : []);
      this.stepPaste.set(Array.isArray(r.paste) ? r.paste : []);
      this.stepOptions.set(Array.isArray(r.options) ? r.options : []);
    } catch {
      /* No step fields: the panel shows the record alone. */
    }
  }
  /** F-181-T34: the selected step's feature's approved mock beside its latest side-by-side screenshot, if it has one. */
  protected readonly featureMock = signal<Extract<FeatureMockView, { state: 'ready' }> | null>(null);
  private async readMock(id: string, repo: string, record: string | null): Promise<void> {
    if (!record) return;
    try {
      const r = (await this.session.request(
        `live-index/mock?${new URLSearchParams({ repo, record }).toString()}`,
      )) as FeatureMockView;
      if (this.selectedId() === id && r.state === 'ready') this.featureMock.set(r);
    } catch {
      /* No mock: the panel shows the step alone. */
    }
  }
  /** F-164-T10: the selected step's acceptance list, a checklist ticked once the step is done. */
  protected readonly acceptance = signal<string[]>([]);
  /** F-208-T01: an owner step's text to paste and its decision options; its record's problem in one sentence. */
  protected readonly stepPaste = signal<string[]>([]);
  protected readonly stepOptions = signal<string[]>([]);
  protected readonly recordProblem = signal<string | null>(null);
  /** F-164-T11: the selected step's open proposals, each with Inspect more; read only, Accept and Decline are F-220-T01. */
  protected readonly proposals = signal<ProposalView[]>([]);
  private async readProposals(id: string): Promise<void> {
    try {
      const r = (await this.session.request(
        `live-index/proposals?${new URLSearchParams({ ref: id }).toString()}`,
      )) as LiveIndexProposalsView;
      if (this.selectedId() === id && r.state === 'ready') this.proposals.set(r.proposals);
    } catch {
      /* No proposals: the panel shows the step alone. */
    }
  }
  protected readonly proposalDocTarget = proposalDocTarget;
  /** F-164-T10: a PR's page, from the step's GitHub source. */
  protected prUrl(node: WorkGraphNode, pr: number): string | null {
    return pullUrl(node.source.url, pr);
  }
  protected prStateWord(state: string | null): string {
    const t = this.t();
    return state === 'open' ? t.wgPrOpen : state === 'merged' ? t.wgPrMerged : state === 'closed' ? t.wgPrClosed : '';
  }

  /** A file of the selected step's repository on GitHub, at the commit its source was read from. */
  protected githubFile(file: string): string | null {
    const sel = this.selectedNode();
    if (!sel?.source.url || !sel.source.file || !file) return null;
    const at = sel.source.url.lastIndexOf(sel.source.file);
    return at < 0 ? null : sel.source.url.slice(0, at) + file;
  }

  protected openOwnerLink(repo: string, file: string): void {
    void this.loadDoc(repo, file);
  }

  protected onListKind(ev: Event): void {
    this.listKind.set((ev.target as HTMLSelectElement).value);
  }

  /** F-178-T10: an owner step's face (🧑‍🔧 to do, 🤔 to decide), beside its words. */
  protected readonly ownerFace = ownerFace;
  protected kindWord(kind: string): string {
    const t = this.t();
    return kind === 'decision' ? t.liDecision : kind === 'both' ? t.liBoth : t.liProcedure;
  }

  private ignoreOutsideClick = false;
  /** A step named in the panel as its project's icon and name and its ID (🚦 Alpha:F-001-T01), never the slug. */
  protected refLabel(id: string): string {
    return refLabel(this.graph().repos, id);
  }

  protected readonly copiedId = signal<string | null>(null);
  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  protected copyId(id: string): void {
    void navigator.clipboard?.writeText(id)?.catch(() => undefined);
    this.copiedId.set(id);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => {
      this.copyTimer = null;
      if (this.copiedId() === id) this.copiedId.set(null);
    }, 1800);
  }

  protected refocus(id: string): void {
    focusDrawn(this.host.nativeElement, `.wg-node[data-node-id="${CSS.escape(id)}"]`, this.injector);
  }

  protected closePanel(): void {
    this.copiedId.set(null);
    if (this.copyTimer) {
      clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
    this.selectedId.set('');
    this.history.set(EMPTY_HISTORY);
    this.opener?.focus({ preventScroll: this.mode() === 'river' });
    this.opener = null;
  }

  /**
   * F-164-T14: the step's record (`ref`) is read through the live index's record_document, for any repository; a
   * document it links to is read from the configured checkout.
   */
  private async loadDoc(repo: string, file: string, ref?: string): Promise<void> {
    this.docRepo.set(repo);
    this.docFile.set(file);
    this.doc.set({ state: 'loading', html: '', reason: '', truncated: false });
    try {
      const path = ref
        ? `live-index/record?${new URLSearchParams({ ref }).toString()}`
        : `live-index/doc?${new URLSearchParams({ repo, file }).toString()}`;
      const r = (await this.session.request(path)) as
        | {
            state: 'ready';
            html: string;
            truncated?: boolean;
            nextAction?: { day: string | null; text: string } | null;
            problem?: string | null;
          }
        | { state: 'missing'; reason: string };
      if (this.docFile() !== file) return;
      if (ref) this.recapNext.set(r.state === 'ready' ? (r.nextAction ?? null) : null);
      if (ref) this.recordProblem.set(r.state === 'ready' ? (r.problem ?? null) : null);
      this.doc.set(
        r.state === 'ready'
          ? { state: 'ready', html: r.html, reason: '', truncated: r.truncated === true }
          : { state: 'missing', html: '', reason: r.reason, truncated: false },
      );
    } catch (e) {
      if (this.docFile() === file)
        this.doc.set({ state: 'missing', html: '', reason: e instanceof Error ? e.message : '', truncated: false });
    }
  }

  /** A link in the rendered document: another document of the same repository opens here, anything else outside. */
  protected onDocClick(ev: MouseEvent, from = this.docFile()): void {
    const a = (ev.target as Element | null)?.closest('a');
    const href = a?.getAttribute('href');
    if (!a || !href) return;
    ev.preventDefault();
    const inside = resolveDocLink(from, href);
    if (inside) void this.loadDoc(this.docRepo(), inside);
    else if (/^(https?:|mailto:)/.test(href)) window.open(href, '_blank', 'noopener');
  }

  /**
   * F-164-T28: keys move along the lines: Down to the first step waiting on this one, Up to its first prerequisite
   * (each falls back to the next or previous in the queue), Right and Left to the next and previous in the queue.
   */
  protected onNodeKey(ev: KeyboardEvent, id: string): void {
    const node = this.graph().nodes.find((n) => n.id === id);
    if (node && this.menuKey(ev, node)) return;
    if (ev.key === 'Escape') {
      this.hover.clear();
      return;
    }
    const edges = this.layout().edges;
    const flow = (forward: boolean) =>
      edges.find((e) => e.kind === 'flow' && (forward ? e.from === id : e.to === id))?.[forward ? 'to' : 'from'];
    const dep = (down: boolean) =>
      edges.find((e) => e.kind === 'dependency' && (down ? e.from === id : e.to === id))?.[down ? 'to' : 'from'];
    const nextId =
      ev.key === 'ArrowDown'
        ? (dep(true) ?? flow(true))
        : ev.key === 'ArrowUp'
          ? (dep(false) ?? flow(false))
          : ev.key === 'ArrowRight'
            ? flow(true)
            : ev.key === 'ArrowLeft'
              ? flow(false)
              : undefined;
    if (ev.key.startsWith('Arrow')) ev.preventDefault();
    if (!nextId) return;
    this.reveal(nextId, true);
  }

  /** Cards sit 40 px apart in queue order: a title is cut to the card (its sides keep room for controls) so its text never runs under the next card. */
  protected shortTitle(title: string): string {
    return title.length > 20 ? title.slice(0, 19).trimEnd() + '…' : title;
  }

  /** F-181-T29: the River's dependency lines switch, in the River's toolbar since F-181-T35. */
  protected keepRiverLines(on: boolean): void {
    this.riverLines.set(on);
    try {
      localStorage.setItem(RIVER_LINES_KEY, String(on));
    } catch {
      /* private mode: kept for this page only */
    }
  }
  protected toggleLines(kind: 'dependency' | 'flow'): void {
    this.lines.update((l) => ({ ...l, [kind]: !l[kind] }));
    try {
      localStorage.setItem(LINES_KEY, JSON.stringify(this.lines()));
    } catch {
      /* private mode: kept for this page only */
    }
  }

  /**
   * F-205-T03: the Graph's zoom keeps the point at (x, y) of the canvas wrap where it is (the middle without a point):
   * the wrap scrolls sideways and the filling view up and down.
   */
  private zoomTo(next: number, x?: number, y?: number): void {
    const z = this.zoom();
    // Three decimals, so a − then a + come back to exactly the size they left (B-251).
    const to = Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next)) * 1000) / 1000;
    const wrap = this.wrap()?.nativeElement;
    const stage = this.stage()?.nativeElement;
    this.zoom.set(to);
    if (!wrap || !stage || to === z) return;
    const box = wrap.getBoundingClientRect();
    const at = stage.getBoundingClientRect();
    const cx = (box.left + (x ?? box.width / 2) - at.left) / z;
    const cy = (box.top + (y ?? box.height / 2) - at.top) / z;
    requestAnimationFrame(() => {
      wrap.scrollLeft += cx * (to - z);
      if (this.fill()) this.viewBox()?.nativeElement.scrollBy(0, cy * (to - z));
    });
  }
  /** F-205-T03: Ctrl-scroll and a trackpad pinch (a wheel with Ctrl) zoom the Graph around the pointer. */
  protected onWheel(e: WheelEvent): void {
    if (!e.ctrlKey || !this.zoomUsed()) return;
    e.preventDefault();
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    this.zoomTo(
      this.zoom() * Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) / 100),
      e.clientX - box.left,
      e.clientY - box.top,
    );
  }
  /** F-205-T03: + and − zoom the Graph, 0 brings it back to normal size, while the Graph has focus. */
  protected onZoomKey(e: KeyboardEvent): void {
    if (!this.zoomUsed() || e.ctrlKey || e.metaKey || e.altKey) return;
    const next = { '+': this.zoom() * ZOOM_STEP, '=': this.zoom() * ZOOM_STEP, '-': this.zoom() / ZOOM_STEP, '0': 1 }[
      e.key
    ];
    if (next === undefined) return;
    e.preventDefault();
    this.zoomTo(next);
  }
  /**
   * F-205-T03: Fit, the whole Graph in view. The cards per row follow the zoom, so the zoom that fits is found in a
   * few rounds: each round sizes the layout the last zoom gives into the room the view has.
   */
  protected fitZoom(): void {
    const wrap = this.wrap()?.nativeElement;
    if (!wrap) return;
    const view = this.fill() ? this.viewBox()?.nativeElement : undefined;
    const top = wrap.getBoundingClientRect().top;
    const width = wrap.clientWidth - 28;
    const height = view
      ? view.clientHeight - (top - view.getBoundingClientRect().top + view.scrollTop) - 12
      : innerHeight - 24;
    let z = this.zoom();
    let best = ZOOM_MIN;
    for (let i = 0; i < 8; i++) {
      this.zoom.set(z);
      const l = this.layout();
      if (l.width * z <= width && l.height * z <= height) best = Math.max(best, z);
      z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.min(width / l.width, height / l.height)));
    }
    this.zoom.set(best);
    wrap.scrollLeft = 0;
    view?.scrollTo({ top: Math.max(0, top - view.getBoundingClientRect().top + view.scrollTop - 8) });
  }

  protected areaColour(n: WorkGraphNode): string {
    const area = n.areas[0];
    return area ? `var(${this.areaColours().get(area) ?? '--border'})` : 'var(--border)';
  }

  protected readonly repoMark = repoMark;

  protected hasNode(id: string): boolean {
    return this.graph().nodes.some((n) => n.id === id);
  }

  protected blockWords(b: StepBlock): string {
    return blockText(this.t(), b);
  }

  /** F-170-T23: "starts ≈ 14 Dec" on the card, from the Timeline's forecast (the old wait words when not forecast). */
  protected startsShort(n: WorkGraphNode): string {
    const when = this.startAt(n);
    const s = startsAfter(n);
    const t = this.t();
    if (!when)
      return !s ? '' : s.now ? t.wgStartsNow : t.wgStartsAfter.replace('{h}', (s.atLeast ? '≥' : '') + s.hours);
    return when.short;
  }
  /** F-170-T23: "after 6 h of prerequisites" beside the forecast start on the card; empty without one or with none. */
  protected prereqShort(n: WorkGraphNode): string {
    const s = startsAfter(n);
    if (!this.startAt(n) || !s || s.now || s.hours <= 0) return '';
    return this.t().wgAfterPrereq.replace('{h}', (s.atLeast ? '≥' : '') + s.hours);
  }

  /** F-164-T77: "can wait 10 h" or "critical path" on the card, and in a sentence for screen readers and the panel. */
  protected slackShort(n: WorkGraphNode): string {
    const s = slackOf(n);
    const t = this.t();
    return !s ? '' : s.critical ? t.wgSlackCritical : t.wgSlackWait.replace('{h}', String(s.hours));
  }
  protected slackLong(n: WorkGraphNode): string {
    const s = slackOf(n);
    const t = this.t();
    return !s ? '' : s.critical ? t.wgSlackCriticalLong : t.wgSlackWaitLong.replace('{h}', String(s.hours));
  }

  /** F-164-T37, F-170-T23: when each open step can start, from the Timeline's forecast (its queue and the order). */
  private readonly startOf = computed(() => {
    const nodes = this.graph().nodes;
    const now = Date.now();
    const { speed, settings } = this.forecastStore.plan(nodes, now);
    const f = forecast(nodes, settings, speed, now);
    return { now, queues: settings.queues, forecast: f, starts: new Map(f.items.map((i) => [i.id, i.start])) };
  });
  /** F-170-T29: the Ready steps sure to start (next in a queue free now, today's hours cover them): "starts now". */
  private readonly sure = computed(() => {
    const { now, queues, forecast: f } = this.startOf();
    const running = new Set([...this.working().keys()].filter((id) => this.cardWorking(id)));
    return sureToStart(f, queues, running, now);
  });
  /** F-170-T23, F-170-T22: the queue count behind the forecast start is a plan until the real queues drive it. */
  protected readonly startsPlan = computed(() => this.t().wgStartsPlan.replace('{n}', String(this.startOf().queues)));
  /** B-315: each card's forecast start in words, worked out once per forecast, language and running steps: a card asks
   * for it several times on every redraw, and a hover redraws every card. */
  private readonly startWords = computed(() => {
    this.language.lang();
    this.startOf();
    this.working();
    this.sure();
    return new Map<string, StartWords | null>();
  });
  /** F-170-T23: the forecast start in words (running for a step an agent works on); null when done, to verify or not forecast. */
  protected startAt(n: WorkGraphNode): StartWords | null {
    const words = this.startWords();
    let at = words.get(n.id);
    if (at === undefined) words.set(n.id, (at = this.startIn(n)));
    return at;
  }
  private startIn(n: WorkGraphNode): StartWords | null {
    const lang = this.language.lang();
    const { now, starts } = this.startOf();
    if (this.cardWorking(n.id))
      return { ...startWhen(now, now, lang, { running: true }), iso: new Date(now).toISOString() };
    const at = starts.get(n.id);
    const s = startsAfter(n);
    if (!s || at === undefined) return null;
    // F-170-T29 (owner 2026-12-10): a Ready step sure to start reads "starts now"; F-164-T59, "ready in that case": one
    // that may wait for long reads "ready", its forecast start kept in the tooltip and the screen-reader line.
    if (s.now && this.sure().has(n.id)) return { ...startWhen(now, now, lang), iso: new Date(now).toISOString() };
    if (s.now)
      return {
        short: this.t().wgStartsNow,
        full: at <= now ? this.t().wgStartsNowLong : startWhen(at, now, lang).full,
        iso: new Date(at).toISOString(),
      };
    return { ...startWhen(at, now, lang), iso: new Date(at).toISOString() };
  }
  /** F-170-T23: "Starts after 6 h of unfinished work", the chain of prerequisites in a sentence; empty when none. */
  protected prerequisites(n: WorkGraphNode): string {
    const s = startsAfter(n);
    const t = this.t();
    if (!s || s.now || s.hours <= 0) return '';
    return (s.atLeast ? t.wgStartsAfterAtLeastLong : t.wgStartsAfterLong).replace('{h}', String(s.hours));
  }
  /** F-164-T37: the card's tooltip ends with the forecast start, date and time. */
  protected startTip(n: WorkGraphNode): string {
    const when = this.startAt(n);
    return when ? ' · ' + when.full : '';
  }

  /** F-164-T35, F-170-T23: the same in a sentence, for the screen-reader line: the forecast start, then the prerequisites. */
  protected startsLong(n: WorkGraphNode): string {
    const when = this.startAt(n);
    const s = startsAfter(n);
    const t = this.t();
    if (!when) return !s ? '' : s.now ? t.wgStartsNowLong : this.prerequisites(n);
    return [when.full, this.prerequisites(n)].filter(Boolean).join(' · ');
  }

  protected setLayout(change: Partial<LayoutChoice>): void {
    const next = { ...this.layoutChoice(), ...change };
    this.layoutChoice.set(next);
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
    } catch {
      /* Private mode: the choice lasts this page. */
    }
  }

  protected setHighlight(mode: HighlightMode): void {
    this.highlight.set(mode);
    try {
      localStorage.setItem(HIGHLIGHT_KEY, mode);
    } catch {
      /* Private mode: the choice lasts this page. */
    }
  }

  protected onTreemapSize(ev: Event): void {
    const value = (ev.target as HTMLSelectElement).value;
    if (value === 'hours' || value === 'steps') this.setLayout({ size: value });
  }

  protected onTreemapColour(ev: Event): void {
    const value = (ev.target as HTMLSelectElement).value;
    if (value === 'project' || value === 'area' || value === 'category') this.setLayout({ colour: value });
  }

  /**
   * F-164-T74, F-164-T84: a treemap box's fill. The top level is always its project's colour; inside a project, by
   * Area (the default) each box takes its area's colour from the Areas panel, by Project its project's.
   */
  protected treemapColour(box: LayoutHead | WorkGraphNode): string | null {
    const c = this.treemapColourOf(box);
    return c && this.treemapToken(c.by, c.key);
  }

  private treemapColourOf(box: LayoutHead | WorkGraphNode): { by: TreemapColour; key: string } | null {
    const by = this.layoutChoice().colour;
    // F-164-T80: by Category a project box takes its steps' most common category too.
    if (!('id' in box) && box.kind === 'project' && by !== 'category') return { by: 'project', key: box.key };
    const key = treemapColourKey(by, box, this.treemapPath(), this.shown());
    return key === null ? null : { by, key };
  }

  private readonly projectColours = computed(() => projectTokens(this.graph().repos));

  private treemapToken(by: TreemapColour, key: string): string | null {
    const token =
      by === 'category'
        ? stepCategoryToken(key as StepCategory)
        : by === 'area'
          ? this.areaColours().get(key)
          : this.projectColours().get(key);
    return token ? `var(${token})` : null;
  }

  /** F-164-T74: each colour on the treemap now, with what it stands for. */
  protected readonly treemapLegend = computed(() => {
    if (this.layoutChoice().kind !== 'treemap') return [];
    const l = this.layout();
    const seen = new Map<string, { by: TreemapColour; key: string }>();
    for (const box of [...l.heads, ...l.nodes.map((p) => p.node)]) {
      const c = this.treemapColourOf(box);
      if (c) seen.set(`${c.by}:${c.key}`, c);
    }
    return [...seen].flatMap(([id, c]) => {
      const colour = this.treemapToken(c.by, c.key);
      if (!colour) return [];
      const head = { kind: 'project' as const, key: c.key, x: 0, y: 0, width: 0, height: 0 };
      if (c.by === 'category') return [{ key: id, colour, name: this.catWords()[c.key as StepCategory], icon: c.key }];
      const name = c.by === 'area' ? c.key : [this.headMark(head), this.headText(head)].filter(Boolean).join(' ');
      return [{ key: id, colour, name, icon: '' }];
    });
  });

  /** F-178-T15: the treemap's steps are bx-step-card tiles; every other layout draws the cards. */
  protected readonly treemapTiles = computed(() => (this.layoutChoice().kind === 'treemap' ? this.layout().nodes : []));
  /** F-205-T02: the cards around what is on screen, 50 at a time. */
  protected readonly page = computed(() =>
    drawnCards(this.layout().nodes, this.seen(), this.layoutChoice().kind !== 'matrix', this.kept()),
  );
  protected readonly cards = computed(() => (this.layoutChoice().kind === 'treemap' ? [] : this.page().cards));

  protected tileItem(n: WorkGraphNode): StepCardItem {
    const repo = repoMark(this.graph().repos, n.repo);
    const queue = this.queues().get(n.id);
    const working = this.cardWorking(n.id);
    const about = this.working().get(n.id);
    const list = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');
    const runner = list(n.runner, this.runnerPending().has(n.id) && this.t().wgRunnerPendingOk);
    return {
      id: n.stepId,
      title: n.title,
      state: n.state,
      critical: n.onCriticalPath,
      projectLabel: repo.name,
      projectMark: repo.mark,
      ...(n.category ? { categoryIcon: n.category, categoryLabel: this.catWords()[n.category] } : {}),
      level: tierLevel(n.tier, this.language.lang()),
      // The edge takes the tile's own colour, set on it as a custom property.
      areaStyle: { area: n.area, colorSlot: 'series-blue', pattern: 'solid', colorToken: '--wg-tm-colour' },
      meta: list(this.nodeHours(n), this.slackShort(n), this.macroShort(n)),
      ...(queue === undefined ? {} : { queue: this.queueWord(queue) }),
      ...(runner ? { runner } : {}),
      ...(working ? { working: this.workingShort(working) } : {}),
      ...(this.notes().has(n.id) ? { note: this.t().wgNoted } : {}),
      tooltip: list(
        n.id,
        n.title,
        this.stateWord(n.state),
        this.macroFull(n),
        about && this.workingFull(about),
        this.recapText(n) + this.startTip(n),
      ),
    };
  }

  /** The focused step's lineage, and what recedes: outside it, or outside the area under the pointer. */
  protected tileHighlight(n: WorkGraphNode): 'lineage' | 'dim' | null {
    if (this.inLineage(n.id) === false || this.outside(n)) return 'dim';
    return this.inLineage(n.id) ? 'lineage' : null;
  }

  protected onMatrix(which: 'rows' | 'cols', ev: Event): void {
    const value = (ev.target as HTMLSelectElement).value;
    if (
      which === 'rows' &&
      (value === 'area' || value === 'project' || value === 'queue' || value === 'lane' || value === 'macro')
    )
      this.setLayout({ rows: value });
    if (which === 'cols' && (value === 'state' || value === 'kanban')) this.setLayout({ cols: value });
  }

  /** A treemap group shows its name only where the layout left it a label strip. */
  /** F-164-T55: a treemap box shows its name only when it fits; its title and label name it on hover and focus. */
  protected headFits(h: LayoutHead): boolean {
    return h.width >= this.headText(h).length * 7 + 24 && h.height >= 22;
  }

  /** F-164-T55: the treemap level open, by its keys: a project, an area, a record. */
  protected readonly treemapPath = signal<string[]>([]);

  protected crumbText(level: number, key: string): string {
    const kinds = ['project', 'area', 'record'] as const;
    const kind = this.layoutChoice().group === 'macro' ? (['macro', ...kinds] as const)[level]! : kinds[level]!;
    return this.headText({ kind, key, x: 0, y: 0, width: 0, height: 0 });
  }

  /** A project heading's icon, beside its name; none when the project has no icon. */
  protected headMark(h: LayoutHead): string {
    if (h.kind !== 'project' && !(h.kind === 'row' && this.layoutChoice().rows === 'project')) return '';
    const r = repoMark(this.graph().repos, h.key);
    return r.mark === r.name ? '' : r.mark;
  }

  protected headText(h: LayoutHead): string {
    const t = this.t();
    const kanban: Record<string, string> = {
      planned: t.wgKanbanPlanned,
      progress: t.wgKanbanProgress,
      pr: t.wgKanbanPr,
      verify: t.wgKanbanVerify,
      done: t.wgKanbanDone,
    };
    if (h.kind === 'col') return kanban[h.key] ?? this.stateWord(h.key as WorkGraphNodeState);
    // F-185-T06: a queue row in words; a lane row by the lane's name, as the Lane filter shows it.
    const rows = this.layoutChoice().rows;
    if (h.kind === 'row' && rows === 'queue') return h.key === 'none' ? t.wgQueueNone : this.queueWord(Number(h.key));
    if (h.kind === 'row' && rows === 'lane') return h.key;
    // F-198-T03: a macro-area row or box by its full name.
    if (h.kind === 'macro' || (h.kind === 'row' && rows === 'macro')) return this.macroName(h.key);
    if (h.kind === 'project' || (h.kind === 'row' && !h.key.includes(':')))
      return repoMark(this.graph().repos, h.key).name;
    return h.kind === 'row' ? h.key : h.key.slice(h.key.indexOf(':') + 1);
  }

  /** F-198-T01: a step's macro-area, short on its tag and in full as the tag's tooltip and in its name. */
  private readonly macroWords = computed(() => macroAreaWords(this.t()));
  protected macroShort(n: WorkGraphNode): string {
    return n.macroArea ? (this.macroWords()[n.macroArea as MacroAreaKey]?.short ?? '') : '';
  }
  protected macroFull(n: WorkGraphNode): string {
    return n.macroArea ? (this.macroWords()[n.macroArea as MacroAreaKey]?.full ?? '') : '';
  }
  /** F-198-T03: a macro-area group's name ("unmapped" for the steps with none). */
  protected macroName(key: string): string {
    return this.macroWords()[key as MacroAreaKey]?.full ?? key;
  }

  /** F-198-T03: the Treemap and the Tree start from projects or macro-areas; the Treemap reopens at its top. */
  protected onGroup(ev: Event): void {
    const value = (ev.target as HTMLSelectElement).value;
    if (value !== 'project' && value !== 'macro') return;
    this.treemapPath.set([]);
    this.setLayout({ group: value });
  }

  /** F-185-T06: a queue's name, "Q-01". */
  protected queueWord(q: number): string {
    return this.t().rvQueue.replace('{n}', queueName(q));
  }

  /** F-185-T18: "waits on X, parked" when an open prerequisite of the step is parked, else ''. */
  protected parkedWait(n: WorkGraphNode): string {
    if (n.state === 'done') return '';
    const on = parkedPrerequisite(n, this.nodeById(), new Set(this.positionsDraft.positions().parked ?? []));
    return on ? this.t().wgWaitsOnParked.replace('{on}', this.refLabel(on)) : '';
  }

  /** F-164-T61: where a step named in the panel stands, in words; its icon comes from the stylesheet. */
  protected depOf(id: string): DepStatus {
    return depStatus(this.graph().nodes.find((n) => n.id === id) ?? this.metDone().get(id));
  }

  protected depWord(id: string): string {
    const t = this.t();
    const node = this.graph().nodes.find((n) => n.id === id) ?? this.metDone().get(id);
    const until = this.waitsUntil(node);
    if (until) return until;
    const dated = depDay(node, isoDay(Date.now()));
    const word = {
      done: t.wgDepDone,
      verify: t.wgVerify,
      owner: t.wgDepOwner,
      ready: t.wgDepReady,
      waiting: t.wgDepWaiting,
      blocked: t.wgDepBlocked,
      unknown: t.wgDepUnknown,
    }[this.depOf(id)];
    return dated ? `${word} ${this.day(dated.day).short}` : word;
  }

  /** F-164-T71: "Waits until 15 Dec" for an open step whose calendar wait is ahead; null otherwise. */
  protected waitsUntil(node: Parameters<typeof depDay>[0]): string | null {
    const dated = depDay(node, isoDay(Date.now()));
    return dated?.kind === 'until' ? `${this.t().wgWaitsUntil} ${this.day(dated.day).short}` : null;
  }

  /** F-169-T13: the record's latest next action, read with the panel's record. */
  protected readonly recapNext = signal<{ day: string | null; text: string } | null>(null);
  protected readonly recapWords = computed((): RecapWords => {
    const t = this.t();
    return {
      state: {
        done: t.wgStateDone,
        verify: t.wgVerify,
        available: t.wgStateAvailable,
        waiting: t.wgRecapWaiting,
        blocked: t.wgStateBlocked,
      },
      status: {
        done: t.wgDepDone,
        verify: t.wgVerify,
        owner: t.wgDepOwner,
        ready: t.wgDepReady,
        waiting: t.wgDepWaiting,
        blocked: t.wgDepBlocked,
        unknown: t.wgDepUnknown,
      },
      waitingOn: t.wgRecapWaitingOn,
      block: (b) => blockText(t, b),
    };
  });
  private readonly nodeById = computed(() => new Map(this.graph().nodes.map((n) => [n.id, n])));
  /** F-214-T02: done prerequisites known from the open part's met edges before the done part arrives. */
  protected readonly metDone = computed(() => metPrerequisites(this.graph()));
  /** F-169-T13: the step's state, what it waits on and the block its chain reaches. */
  protected recapOf(n: WorkGraphNode): StepRecap {
    const byId = this.nodeById();
    const met = this.metDone();
    return stepRecap(n, (id) => byId.get(id) ?? met.get(id));
  }
  /** F-169-T13: the recap in one line, the card's hover title. */
  protected recapText(n: WorkGraphNode): string {
    return recapLine(this.recapOf(n), this.recapWords(), (id) => this.refLabel(id));
  }
  /**
   * F-169-T13: the recap after a List row's title, only when the step waits on something and it fits on that line; a
   * row in an open PR keeps saying that instead.
   */
  protected rowRecap(n: WorkGraphNode, width: number): string {
    const r = this.recapOf(n);
    if ((!r.waits.length && !r.block) || this.waitingWords(n)) return '';
    const text = this.recapText(n);
    return (n.title.length + text.length + 3) * TITLE_CHAR_W <= width - 24 ? text : '';
  }
  /** F-166-T15: a date as NERV writes it. */
  protected day(value: string): FormattedDate {
    return formatDate(value, this.language.lang());
  }

  /** B-223: a step that only waits to be verified says so in the task panel, never Available. */
  protected isToVerify(n: WorkGraphNode): boolean {
    return toVerify(n);
  }
  protected stateWord(state: WorkGraphNodeState): string {
    return stepStateWord(state, stepStateWords(this.t(), this.skin() === 'eva-skill-tree'));
  }

  /** The hours a card shows: actual when done, else what remains ("?" without an estimate). */
  protected nodeHours(n: WorkGraphNode): string {
    const waiting = this.waitingWords(n);
    if (waiting) return waiting;
    const tr = this.t();
    return n.state === 'done'
      ? n.actualHours !== null
        ? `${n.actualHours}${tr.wgHours}`
        : this.stateWord('done')
      : n.estimateMissing
        ? '?'
        : `${n.remainingHours ?? 0}${tr.wgHours}`;
  }
}
