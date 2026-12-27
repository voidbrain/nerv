import {
  afterRenderEffect,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Language } from '../language.ts';
import { LanguageControl } from '../language-control.ts';
import { DisplayControls } from '../display-controls.ts';
import { LiveFeed } from '../live-feed.ts';
import { LiveIndexCard } from '../live-index-card.ts';
import { AgendaCard } from '../agenda-card.ts';
import { AppsPage } from '../apps-page.ts';
import { CodingJobsCard } from '../coding-jobs-card.ts';
import { ComparePanel } from '../compare-panel.ts';
import { JobPage } from '../job-page.ts';
import { JobsList } from '../jobs-list.ts';
import { TerminalsPanel } from '../terminals-panel.ts';
import { ModelsPanel } from '../models-panel.ts';
import { Modules, ModulesPanel } from '../modules-panel.ts';
import { Session } from '../session.ts';
import { SignIn } from '../sign-in.ts';
import { ThemeService } from '../theme.ts';
import { WorkshopStatus } from '../workshop-status.ts';
import { pageFeed } from '../page-feed.ts';
import { UsageRings } from '../usage-rings.ts';
import { PauseAll } from '../pause-all.ts';
import { RunningAgents } from '../running-agents.ts';
import { BxSpinner, BxStat, BxToolbarOverflow } from '@voidbrain/bricks/components';
import { Panel } from '../ui.ts';
import { UpdatePrompt } from '../update-prompt';
import { CommsPanel } from '../comms-panel.ts';
import { MisatoChat } from '../misato-chat.ts';
import { WorkshopChat } from '../workshop-chat.ts';
import { AwayPanel } from '../away-panel.ts';
import { HealthPanel } from '../health-panel.ts';
import { NeedsPanel } from '../needs-panel.ts';
import { SortiesPanel } from '../sorties-panel.ts';
import { GauntletPanel } from '../gauntlet-panel.ts';
import { SortieFlow } from '../sortie-flow.ts';
import { SortieDetail } from '../sortie-detail.ts';
import { ComingUp } from '../coming-up-panel.ts';
import { BatteriesPanel } from '../batteries-panel.ts';
import { ModelUsage, UsagePanel } from '../usage-panel.ts';
import { usageTile } from '../../../src/coming-up-view.ts';
import { liveLine } from '../../../src/live-line.ts';
import { nextPick, sameValue, shortId, type SortiePick } from '../../../src/dashboard-view.ts';
import { glanceTiles, type GlanceTile } from '../../../src/needs-view.ts';
import { SettingsPanel } from '../settings-panel.ts';
import { SshHostsPanel } from '../ssh-hosts-panel.ts';
import { PushPanel } from '../push-panel.ts';
import { SkillsPanel } from '../skills-panel.ts';
import { PilotsPanel } from '../pilots-panel.ts';
import { ToolsPanel } from '../tools-panel.ts';
import { LilithPanel } from '../lilith-panel.ts';
import { BasesPanel } from '../bases-panel.ts';
import { EvaCagesPanel } from '../eva-cages-panel.ts';
import { BaseSwitcher } from '../base-switcher.ts';
import { CrtOverlay } from '../crt-overlay.ts';
import { EvaColumns } from './eva-columns.ts';
import { buildButton, clockLine, copyWord, localTimeZone } from '../../../src/header-chrome.ts';

/**
 * Sections still on the old page, in the order the F-130 steps move them (F-130-T02 Health to F-130-T11 Bases; F-130-T15
 * inventory). B-158: the owner sees the section names only; step IDs stay here, in a comment (B-102).
 */

const TILE_LABEL: Record<GlanceTile['key'], 'needsYou' | 'glAway' | 'glNext' | 'healthLabel' | 'glBudget'> = {
  needs: 'needsYou',
  away: 'glAway',
  next: 'glNext',
  health: 'healthLabel',
  budget: 'glBudget',
};

/** Whether the window has room for the old page's three columns (its own width for them), kept current. */
function wideScreen() {
  const query = matchMedia('(min-width: 1201px)');
  const wide = signal(query.matches);
  const change = () => wide.set(query.matches);
  query.addEventListener('change', change);
  inject(DestroyRef).onDestroy(() => query.removeEventListener('change', change));
  return wide.asReadonly();
}

/**
 * F-130-T01: the full dashboard's shell in the workspace, the second layout beside Home (route `/`).
 * It signs in through the shared Session and reads the shared LiveFeed; sections move in one step each and render
 * their lists with `@for … track` over keyed signals, so an unchanged poll leaves their DOM in place.
 */
@Component({
  selector: 'nerv-dashboard',
  imports: [
    BxSpinner,
    BxToolbarOverflow,
    NgTemplateOutlet,
    LanguageControl,
    DisplayControls,
    RouterLink,
    SignIn,
    Panel,
    BxStat,
    LiveIndexCard,
    AgendaCard,
    AppsPage,
    CodingJobsCard,
    ComparePanel,
    JobPage,
    JobsList,
    TerminalsPanel,
    CommsPanel,
    WorkshopChat,
    AwayPanel,
    HealthPanel,
    NeedsPanel,
    SortiesPanel,
    GauntletPanel,
    SortieFlow,
    SortieDetail,
    ComingUp,
    BatteriesPanel,
    UsagePanel,
    SettingsPanel,
    PushPanel,
    SshHostsPanel,
    SkillsPanel,
    PilotsPanel,
    ToolsPanel,
    CrtOverlay,
    EvaColumns,
    ModelsPanel,
    ModulesPanel,
    LilithPanel,
    BasesPanel,
    EvaCagesPanel,
    BaseSwitcher,
    UpdatePrompt,
    UsageRings,
    PauseAll,
    RunningAgents,
  ],
  host: {
    class: 'dash',
    '[class.ws]': 'workshop',
    '[class.fits]': 'fits()',
    '[attr.data-theme]': 'theme.choice().theme',
    '[attr.data-accent]': 'theme.choice().accent',
    '[class.eva-old]': 'evaOld()',
    '[attr.data-bx-theme]': "evaOld() ? 'eva' : null",
    '[attr.data-bx-mode]': 'evaOld() ? theme.mode() : null',
    '[attr.data-bx-accent]': 'evaOld() ? theme.choice().accent : null',
    '[attr.data-crt]': "theme.crt() && theme.choice().theme === 'eva' ? theme.mode() : null",
  },
  template: `
    @if (evaOld()) {
      <!-- The old page's LIVE line, over its header: what the old header did not have stands here, so it keeps one line. -->
      <div class="eva-live">
        <p class="feed" role="status" [class.sr-only]="live()">{{ feedLabel() }}</p>
        @if (live(); as line) {
          <!-- Not a live region: its time changes with every read. -->
          <p class="live"><b>{{ line.head }}</b>&ngsp;<span>— {{ line.text }}</span></p>
        }
        <ng-container [ngTemplateOutlet]="links" />
        <nerv-language-control />
      </div>
    }
    <header class="dash-head">
      @if (evaOld()) {
        <a class="dash-brand" routerLink="/"
          ><span><span lang="ja" aria-hidden="true">特務機関</span>NERV</span> <span>AGENCY</span></a
        >
        <p class="dash-title" lang="en">
          <b>TACTICAL COMMAND <span lang="ja" aria-hidden="true">// 中央作戦司令部</span></b>
          <small>SEELE SCROLLS ENFORCED // CENTRAL DOGMA LEDGER · LILITH MEMORY</small>
        </p>
      } @else {
        <a class="dash-brand" routerLink="/"
          >NERV <span>{{ workshop ? t().wsBrand : coding ? t().codingBrand : apps ? t().appsBrand : t().dashBrand }}</span></a
        >
        <p class="feed" role="status">{{ feedLabel() }}</p>
      }
      @if (workshop && session.token()) {
        <!-- The Workshop's snapshot age, index screen and Refresh on the header line. -->
        <p class="feed ws-status">
          @if (status.screen(); as screen) {
            <span data-testid="ws-age">{{
              status.age() === null ? t().liNoSnapshot : t().wsAge + ': ' + status.age() + ' ' + t().liMinutes
            }}</span>
            @if (status.refreshing()) {
              <bx-spinner class="ws-spinner" [label]="t().wsRefreshing" />
            }
            ·
            <a [href]="screen" target="_blank" rel="noopener" data-testid="ws-screen" [title]="t().liScreen">{{
              t().wsScreen
            }}</a>
          }
          <button
            type="button"
            class="ws-refresh"
            data-testid="ws-refresh"
            [attr.aria-label]="t().refresh"
            [title]="status.again() ? t().wsRefreshAgain : t().refresh"
            [attr.data-again]="status.again() ? '' : null"
            (click)="status.refresh()"
          >
          </button>
          <span class="sr-only" role="status" data-testid="ws-again">{{ status.again() ? t().wsRefreshAgain : '' }}</span>
        </p>
      }
      @if (!evaOld()) {
        <ng-container [ngTemplateOutlet]="links" />
      }
      <ng-template #links>
        @if (session.token()) {
          <nerv-usage-rings />
          <nerv-pause-all />
          <nerv-running-agents />
        }
        @if (!workshop) {
          <!-- The Workshop's header keeps one line (owner 2026-12-15); its Dashboard link leads here. -->
          <nerv-base-switcher />
        }
        <nav [attr.aria-label]="t().dashViews">
          @if (workshop || coding || gauntlet || apps) {
            <a routerLink="/full" class="ws-back" data-testid="ws-back" [title]="t().wsBack">{{ t().wsDashboard }}</a>
          }
          @if (!workshop) {
            <!-- Owner 2026-12-14: "Workshop link yes". -->
            <a routerLink="/workshop" data-testid="nav-workshop">{{ t().wsBrand }}</a>
          }
          @if (!coding) {
            <a routerLink="/coding" data-testid="nav-coding">{{ t().codingBrand }}</a>
          }
          @if (!apps) {
            <a routerLink="/apps" data-testid="nav-apps">{{ t().appsBrand }}</a>
          }
          @if (!gauntlet) {
            <a routerLink="/gauntlet" data-testid="ga-link">{{ t().gaTitle }}</a>
          }
          <a routerLink="/">{{ t().hmBrand }}</a>
          <a href="/dashboard/">{{ t().oldDashboard }}</a>
        </nav>
      </ng-template>
      <!-- Owner 2026-12-15, "fold into one Display menu": on the Workshop the language, theme, mode and
           colour controls sit in one Display menu (Bricks bx-toolbar-overflow), so the header keeps one line. -->
      @if (workshop) {
        <bx-toolbar-overflow class="ws-display" data-testid="ws-display" [label]="t().displayLabel">
          <nerv-display-controls [language]="!evaOld()" />
        </bx-toolbar-overflow>
      } @else {
        <div class="theme" role="group" [attr.aria-label]="t().themeLabel">
          <nerv-display-controls [language]="!evaOld()" />
        </div>
      }
      <p class="clock" data-testid="dash-clock">
        <b>{{ clock().time }}</b>
        @if (build(); as b) {
          <button
            type="button"
            class="chrome-btn"
            data-testid="dash-build"
            [title]="b.title"
            [attr.aria-label]="b.label"
            (click)="copyBuild(b.copy)"
          >
            {{ copied() || b.text }}
          </button>
        }
        <span [title]="clock().full">{{ clock().day }}</span>
      </p>
    </header>
    <nerv-crt-overlay />
    <main [attr.tabindex]="fits() && coding ? 0 : null">
      <nerv-update-prompt [t]="t()" />
      <h1 class="sr-only">{{ workshop ? t().wsTitle : coding ? t().codingTitle : gauntlet ? t().gaTitle : apps ? t().appsBrand : t().dashTitle }}</h1>
      @if (!session.token()) {
        <nerv-sign-in />
      } @else if (gauntlet) {
        <nerv-gauntlet-panel />
      } @else if (apps) {
        <nerv-apps-page />
      } @else if (workshop) {
        @if (problemText(); as text) {
          <p role="alert" class="problem">{{ text }}</p>
        }
        @if (modules.shown('coordinator')) {
          <nerv-live-index-card page [openStep]="openStep" [openLanding]="openLanding" />
        } @else {
          <p class="meta">{{ t().wsOff }}</p>
        }
      } @else if (coding) {
        @if (problemText(); as text) {
          <p role="alert" class="problem">{{ text }}</p>
        }
        <!-- A page of its own for each job: a link from one to another starts anew. -->
        @for (id of codingJobs(); track id) {
          <nerv-job-page [jobId]="id" />
        } @empty {
          @if (codingList) {
            <nerv-jobs-list />
          } @else {
            <div class="coding">
              @defer (on immediate) {
                <nerv-terminals-panel />
              }
              <nerv-coding-jobs-card />
            </div>
            <nerv-compare-panel />
          }
        }
      } @else {
        @if (problemText(); as text) {
          <p role="alert" class="problem">{{ text }}</p>
        }
        <section class="glance" [attr.aria-label]="t().glance">
          @for (tile of tiles(); track tile.key) {
            @if (tile.target) {
              <a class="glance-tile" routerLink="/full" [fragment]="tile.target" [attr.data-tone]="tile.tone" [attr.data-tile]="tile.key" (click)="reach(tile.target)">
                <bx-stat [label]="tileLabel(tile.key)" [value]="tile.value" [detail]="tile.detail" />
              </a>
            } @else {
              <div class="glance-tile" [attr.data-tone]="tile.tone" [attr.data-tile]="tile.key">
                <bx-stat [label]="tileLabel(tile.key)" [value]="tile.value" [detail]="tile.detail" />
              </div>
            }
          }
        </section>
        <!-- Simple's order; under Eva the old page's three columns (eva-columns.ts). -->
        <div [nervEvaColumns]="evaOld()" [attr.role]="panels()" [attr.aria-label]="panels() && t().dashTitle" [attr.tabindex]="panels() && 0">
          <div class="col col-left" [attr.role]="columns()" [attr.aria-label]="columns() && t().colRequests" [attr.tabindex]="columns() && 0">
            <div class="cols">
              <nerv-sorties-panel #sortiesPanel [selected]="picked()" (selectedChange)="choose($event)" />
              <nerv-needs-panel [now]="page.now()" />
            </div>
          </div>
          <div class="col col-middle" [attr.role]="columns()" [attr.aria-label]="columns() && t().colWork" [attr.tabindex]="columns() && 0">
            <nerv-sortie-flow [sortie]="picked()" [quiet]="pick().by !== 'owner'" />
            <nerv-sortie-detail [sortie]="picked()" />
            <div class="later">
              <nerv-coming-up />
              @if (modules.shown('fpvbuddy')) {
                <nerv-batteries-panel />
              }
              <!-- The card exists only while its module is on, so off also stops its polling. -->
              @if (modules.shown('coordinator')) {
                <nerv-agenda-card />
              }
            </div>
            @if (modules.shown('coordinator')) {
              <nerv-live-index-card />
            }
            <nerv-running-agents lines />
            <nerv-comms-panel [sortie]="picked()" [find]="sortiesPanel.q()" />
          </div>
          <div class="col col-right" [attr.role]="columns()" [attr.aria-label]="columns() && t().colStatus" [attr.tabindex]="columns() && 0">
            <nerv-away-panel [selected]="picked()" (selectedChange)="choose($event)" />
            <nerv-health-panel />
            <nerv-settings-panel />
            <nerv-push-panel />
            <nerv-ssh-hosts-panel />
            <nerv-models-panel />
            <nerv-usage-panel />
            <nerv-modules-panel />
            <nerv-pilots-panel />
            <nerv-tools-panel />
            <nerv-skills-panel />
            <nerv-lilith-panel [find]="sortiesPanel.q()" />
            <div class="bases">
              <nerv-bases-panel />
            </div>
            <nerv-eva-cages-panel />
          </div>
        </div>
      }
    </main>
    <!-- After the page: a side panel shares the chat's layer, and the later one is on top. -->
    @if (session.token()) {
      <nerv-workshop-chat />
    }
  `,
  styles: `
    :host {
      display: block;
      min-height: 100vh;
      background: var(--bg);
      color: var(--text);
      font-family: system-ui, sans-serif;
      padding: 16px;
    }
    /* On a wide screen the Workshop page is the window's height and never scrolls; its card takes the
       height the header leaves, and its panels scroll inside themselves. The phone keeps one scrolling column.
       Positioned, so visually hidden text out of view in a panel is clipped here instead of stretching the page. */
    @media (min-width: 641px) {
      :host(.ws) {
        position: relative;
        box-sizing: border-box;
        height: 100vh;
        height: 100dvh;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      :host(.ws) main {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }
      :host(.ws) nerv-live-index-card {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }
    }
    /* On a wide screen the Dashboard under Simple and Coding are the window's height too: under the bar the
       Dashboard's panels, below the glance strip, and Coding's page scroll inside. Positioned as the Workshop's. */
    :host(.fits) {
      position: relative;
      box-sizing: border-box;
      height: 100vh;
      height: 100dvh;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    :host(.fits) main {
      flex: 1 1 auto;
      min-height: 0;
      align-content: start;
      overflow-y: auto;
    }
    :host(.fits) main:has(> .board) {
      display: flex;
      flex-direction: column;
      overflow: visible;
    }
    /* Positioned, so that text for screen readers only, which is absolute, scrolls with it and never stretches the frame. */
    :host(.fits) :is(main, .board) {
      position: relative;
    }
    :host(.fits) .board {
      flex: 1 1 0;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      align-content: start;
      gap: 16px;
      /* The round chat button stands over the end. */
      padding-bottom: 80px;
      overflow-y: auto;
    }
    :host(.fits) :is(main, .board):focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
    /* Bricks' stat at the old nerv-stat's sizes. */
    bx-stat {
      --bx-stat-padding: 10px 12px;
      --bx-stat-radius: 6px;
      --bx-line-height-tight: normal;
    }
    .dash-head {
      /* Above the Coding page's fixed window area (5), below chat and side dialogs (20). */
      position: relative;
      z-index: 10;
      display: flex;
      flex-wrap: wrap;
      gap: 8px 16px;
      align-items: center;
      justify-content: space-between;
      padding: 8px 12px;
      margin-bottom: 16px;
      background: var(--hdr-bg);
      color: var(--hdr-fg);
      border-radius: 6px;
      font-size: 13px;
      letter-spacing: normal;
    }
    .dash-head p,
    .dash-head label {
      color: var(--hdr-fg);
    }
    /* The queues' buttons and the agents strip, in the bar's own colour: Eva's bar is a filled band. */
    .dash-head :is(nerv-pause-all, nerv-running-agents) {
      --bar-fg: var(--hdr-fg);
    }
    .dash-brand {
      font-weight: 700;
      letter-spacing: 0.1em;
      color: inherit;
      text-decoration: none;
    }
    .dash-brand span {
      font-weight: 400;
    }
    .feed {
      margin: 0;
      font-size: 13px;
    }
    /* The global nav rule puts 65 px above every nav; the header's sits on its line. */
    nav {
      display: flex;
      gap: 12px;
      margin: 0;
    }
    nav a {
      color: inherit;
    }
    /* The Workshop's snapshot line and its Refresh icon button sit on the header line. */
    .ws-status {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .ws-status a {
      color: inherit;
    }
    .ws-refresh {
      padding: 2px 8px;
      border: 1px solid currentColor;
      border-radius: 4px;
      background: transparent;
      color: inherit;
      font-size: 14px;
      line-height: 1.2;
      cursor: pointer;
    }
    .ws-refresh[data-again] {
      background: var(--accent);
      border-color: var(--accent);
      color: var(--brand-fg);
    }
    /* The glyphs are drawn, not read: the button and the link are named in words. */
    .ws-refresh::before {
      content: '↻' / '';
    }
    .ws-back::before {
      content: '← ' / '';
    }
    :host(.ws) .dash-head {
      gap: 8px 12px;
      margin-bottom: 8px;
    }
    .chrome-btn {
      min-height: 24px;
      padding: 2px 8px;
      border: 1px solid currentColor;
      border-radius: 4px;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    .chrome-btn[aria-pressed='true'] {
      background: var(--accent);
      border-color: var(--accent);
      color: var(--brand-fg);
    }
    .clock {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin: 0;
      font-size: 12px;
    }
    .clock b {
      font-variant-numeric: tabular-nums;
    }
    /* The Workshop's Display menu: its button on the header colours, its popover on the panel's. */
    .ws-display {
      --nerv-display-fg: var(--text);
    }
    .theme {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    a:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    main {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 16px;
      padding: 0;
      max-width: none;
    }
    /* The terminals come first on a phone; where there is room they take the wide column at the right. */
    .coding {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 16px;
      align-items: start;
    }
    @media (min-width: 1100px) {
      .coding:has(> nerv-terminals-panel[data-on]) {
        grid-template-columns: minmax(0, 28fr) minmax(0, 72fr);
      }
      .coding > nerv-terminals-panel[data-on] {
        grid-column: 2;
        grid-row: 1;
      }
      .coding:has(> nerv-terminals-panel[data-on]) > nerv-coding-jobs-card {
        grid-column: 1;
        grid-row: 1;
      }
    }
    .glance {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 8px;
    }
    /* A tile's tone colours its edge, as the old strip's alert and attn (live.js renderQuestions). */
    .glance-tile {
      display: block;
      color: inherit;
      text-decoration: none;
    }
    .glance-tile[data-tone='alert'] bx-stat {
    }
    .glance-tile[data-tone='attn'] bx-stat {
    }
    .board,
    .col,
    .later,
    .bases {
      display: contents;
    }
    .cols {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
      gap: 16px;
    }
    .meta {
      color: var(--muted);
      font-size: 12px;
    }
    .problem {
      margin: 0;
      color: var(--danger);
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  `,
})
export class DashboardShell {
  /** F-164-T30: /workshop shows only the Workshop, in this same shell (sign-in, language, theme). */
  private readonly route = inject(ActivatedRoute);
  protected readonly workshop = this.route.snapshot.data['workshop'] === true;
  /** F-202-T01: /gauntlet shows only the Gauntlet results, in this same shell. */
  protected readonly gauntlet = this.route.snapshot.data['gauntlet'] === true;
  /** F-265-T05: /apps shows only the registered apps, in this same shell. */
  protected readonly apps = this.route.snapshot.data['apps'] === true;
  /** F-174-T11: /coding shows only the coding jobs and their job view, in this same shell. */
  protected readonly coding = this.route.snapshot.data['coding'] === true;
  /** F-216-T09: /coding/jobs lists every coding job. */
  protected readonly codingList = this.route.snapshot.data['codingList'] === true;
  /** B-405: under Eva the full dashboard looks as the old one did (eva-dashboard.css); the other pages keep their look. */
  protected readonly evaOld = computed(
    () => this.theme.choice().theme === 'eva' && !this.workshop && !this.gauntlet && !this.coding && !this.apps,
  );
  /** B-405-T02: on a wide screen each of Eva's columns scrolls by itself, so it is a named area the keyboard reaches. */
  private readonly wide = wideScreen();
  protected readonly columns = computed(() => (this.evaOld() && this.wide() ? 'region' : null));
  /** F-130-T22: Simple's Dashboard and Coding are the window's height on a wide screen; what is longer scrolls inside. */
  protected readonly fits = computed(
    () => this.wide() && !this.evaOld() && !this.workshop && !this.gauntlet && !this.apps,
  );
  /** Simple's panels scroll as one named area, which the keyboard reaches. */
  protected readonly panels = computed(() => (this.fits() ? 'region' : null));
  /** F-216-T10: /coding/jobs/<id> shows that job alone, and follows the address. */
  private readonly params = toSignal(this.route.paramMap, { requireSync: true });
  protected readonly codingJobs = computed(() => this.params().getAll('job'));
  /** F-171-T02: a step the agenda links to (`/workshop?step=…`) opens in the task panel. */
  protected readonly openStep = this.route.snapshot.queryParamMap.get('step') ?? '';
  /** F-191-T13: the agenda's train line (`/workshop?river=landing`) opens the river at its Landing zone. */
  protected readonly openLanding = this.route.snapshot.queryParamMap.get('river') === 'landing';
  protected readonly session = inject(Session);
  protected readonly feed = inject(LiveFeed);
  protected readonly modules = inject(Modules);
  protected readonly theme = inject(ThemeService);
  protected readonly status = inject(WorkshopStatus);
  protected readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly page = pageFeed(() => !!this.status.stale());
  private readonly timeZone = localTimeZone();
  protected readonly clock = computed(() => clockLine(this.page.now(), this.lang.lang(), this.timeZone));
  protected readonly build = computed(() => buildButton(this.feed.build(), this.lang.lang()));
  protected readonly copied = signal('');
  /** Under Eva Health keeps the old page's name for it. */
  protected tileLabel(key: GlanceTile['key']): string {
    return this.t()[key === 'health' && this.evaOld() ? 'glStuck' : TILE_LABEL[key]];
  }
  private readonly usage = inject(ModelUsage);
  /** F-130-T06: the sortie whose plan the detail shows. */
  protected readonly pick = signal<SortiePick>({ id: null, by: 'page' }, { equal: sameValue });
  protected readonly picked = computed(() => this.pick().id);
  /** F-130-T49: the sorties there were when a request went out, until its own is there. */
  private before: ReadonlySet<string> | undefined;
  /** F-130-T05: the at-a-glance strip, as the old page's (live.js renderQuestions). */
  protected readonly tiles = computed((): GlanceTile[] => {
    const h = this.feed.history();
    const language = this.lang.lang() === 'it' ? 'it' : 'en';
    const budget = usageTile(this.usage.page(), this.usage.failed(), language);
    return [
      ...glanceTiles(
        {
          approvals: this.feed.approvals(),
          sorties: this.feed.sorties(),
          delivered: h?.delivered ?? 0,
          reminders: h?.reminders ?? [],
          health: this.feed.health(),
          degraded: this.feed.degraded(),
          since: Date.parse(this.feed.since),
          now: Date.now(),
        },
        language,
      ),
      { key: 'budget', ...budget, tone: this.usage.failed() ? 'attn' : 'calm', target: 'usage' },
    ];
  });
  protected readonly feedLabel = this.page.label;
  private readonly basesPanel = viewChild(BasesPanel);
  /** B-405-T03: what the old page's LIVE line says, once the page has read. */
  protected readonly live = computed(() => {
    const read = this.feed.readAt();
    const problem = this.feed.problem();
    if (!this.session.token() || (read === null && !problem)) return null;
    return liveLine(
      { bases: this.basesPanel()?.list(), recent: this.feed.sorties().length, read, problem },
      this.lang.lang(),
    );
  });
  protected readonly problemText = this.page.problem;

  constructor() {
    // F-250-T01: the chat's About line says the page and what is selected on it: here a sortie; the Workshop's step and
    // the Coding page's job set it themselves.
    const chat = inject(MisatoChat);
    chat.item.set('');
    effect(() => {
      const t = this.t();
      chat.page.set(
        this.workshop
          ? t.wsBrand
          : this.coding
            ? t.codingBrand
            : this.gauntlet
              ? t.gaTitle
              : this.apps
                ? t.appsBrand
                : t.dashBrand,
      );
      // Only what the owner picked: a message must not be about a sortie that the page shows by itself.
      const sortie = this.pick().by === 'owner' && this.picked();
      if (sortie) chat.item.set(shortId(sortie));
      else if (!this.workshop && !this.coding) chat.item.set('');
    });
    const sent = chat.sent();
    effect(() => {
      if (chat.sent() > sent) this.before = new Set(untracked(this.feed.sorties).map((s) => s.realId));
    });
    effect(() => {
      const pick = untracked(this.pick);
      const next = nextPick(pick, this.feed.sorties(), this.before);
      if (next !== pick && next.by === 'sent') this.before = undefined;
      this.pick.set(next);
    });
    effect(() => {
      const signedIn = !!this.session.token();
      // F-164-T30: the dashboard reads the modules through its Modules panel; the Workshop page reads them here.
      if (signedIn && this.workshop) untracked(() => void this.modules.load());
    });
    // A link to a panel (/full#needs) opened from elsewhere: once the panels stand in their places.
    const target = this.route.snapshot.fragment;
    if (target && this.wide()) {
      const first = afterRenderEffect(() => {
        if (!this.session.token()) return;
        this.reach(target);
        first.destroy();
      });
    }
  }

  /** The owner picks a sortie, or lets it go with a second click. */
  protected choose(id: string | null): void {
    this.pick.set({ id, by: 'owner' });
  }

  /** The router scrolls the page to a link's panel, not the part of it that scrolls. */
  protected reach(id: string): void {
    if (this.wide()) document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }

  protected async copyBuild(commit: string): Promise<void> {
    if (!commit) return;
    const ok = await navigator.clipboard.writeText(commit).then(
      () => true,
      () => false,
    );
    this.copied.set(copyWord(ok, this.lang.lang()));
    setTimeout(() => this.copied.set(''), 1200);
  }
}
