import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BxSpinner, BxToolbarOverflow } from '@voidbrain/bricks/components';
import { buildButton, clockLine, copyWord, localTimeZone } from '../../../src/header-chrome.ts';
import type { liveLine } from '../../../src/live-line.ts';
import { BaseSwitcher } from '../base-switcher.ts';
import { DisplayControls } from '../display-controls.ts';
import { Language } from '../language.ts';
import { LanguageControl } from '../language-control.ts';
import { LiveFeed } from '../live-feed.ts';
import { pageFeed } from '../page-feed.ts';
import { PauseAll } from '../pause-all.ts';
import { RunningAgents } from '../running-agents.ts';
import { Session } from '../session.ts';
import { ThemeService } from '../theme.ts';
import { UsageRings } from '../usage-rings.ts';
import { WorkshopStatus } from '../workshop-status.ts';
import { PageLinks, pageName, type NervPage } from './page-links.ts';

/**
 * F-245-T04: the header of every NERV page: the name, the connection, the rings, the queues' buttons and agents, the
 * links to the other pages, the Display menu, the clock and the build. Only the Workshop's has more (its snapshot) and
 * less (one line). Under Eva the Dashboard's is the old page's (eva-dashboard.css).
 */
@Component({
  selector: 'nerv-page-header',
  imports: [
    BaseSwitcher,
    BxSpinner,
    BxToolbarOverflow,
    DisplayControls,
    LanguageControl,
    NgTemplateOutlet,
    PageLinks,
    PauseAll,
    RouterLink,
    RunningAgents,
    UsageRings,
  ],
  template: `
    @if (evaOld()) {
      <!-- The old page's LIVE line, over its header: what the old header did not have stands here, so it keeps one line. -->
      <div class="eva-live">
        <p class="feed" role="status" [class.bx-sr-only]="live()">{{ page.label() }}</p>
        @if (live(); as line) {
          <!-- Not a live region: its time changes with every read. -->
          <p class="live"><b>{{ line.head }}</b>&ngsp;<span>— {{ line.text }}</span></p>
        }
        <ng-container [ngTemplateOutlet]="links" />
        <nerv-language-control />
      </div>
    }
    <header class="dash-head" [class.ws]="at() === 'workshop'">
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
          >NERV <span>{{ name() }}</span></a
        >
        <p class="feed" role="status">{{ page.label() }}</p>
      }
      @if (at() === 'workshop' && session.token()) {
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
          <span class="bx-sr-only" role="status" data-testid="ws-again">{{ status.again() ? t().wsRefreshAgain : '' }}</span>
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
        @if (at() !== 'workshop') {
          <!-- The Workshop's header keeps one line (owner 2026-12-15); its Dashboard link leads here. -->
          <nerv-base-switcher />
        }
        <nav nervPageLinks [at]="at()"></nav>
      </ng-template>
      @if (evaOld()) {
        <!-- As the old page's: its pickers stand in the header. -->
        <div class="theme" role="group" [attr.aria-label]="t().themeLabel">
          <nerv-display-controls [language]="false" />
        </div>
      } @else {
        <!-- Owner 2026-12-15, "fold into one Display menu"; on every page since 2026-12-29. -->
        <bx-toolbar-overflow class="ws-display" data-testid="ws-display" [label]="t().displayLabel">
          <nerv-display-controls />
        </bx-toolbar-overflow>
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
  `,
  styles: `
    :host {
      display: contents;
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
    /* The glyph is drawn, not read: the button is named in words. */
    .ws-refresh::before {
      content: '↻' / '';
    }
    .dash-head.ws {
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
    @media (max-width: 700px) {
      .dash-head {
        justify-content: flex-start;
      }
      .dash-head nav {
        order: 5;
        flex-basis: 100%;
      }
    }
    a:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
  `,
})
export class PageHeader {
  /** The page it stands on. */
  readonly at = input.required<NervPage>();
  /** What the old page's LIVE line says, on the Dashboard under Eva. */
  readonly live = input<ReturnType<typeof liveLine> | null>(null);
  protected readonly session = inject(Session);
  protected readonly status = inject(WorkshopStatus);
  private readonly theme = inject(ThemeService);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly page = pageFeed(() => !!this.status.stale());
  protected readonly name = computed(() => pageName(this.at(), this.lang));
  protected readonly evaOld = computed(() => this.at() === 'dashboard' && this.theme.choice().theme === 'eva');
  private readonly timeZone = localTimeZone();
  protected readonly clock = computed(() => clockLine(this.page.now(), this.lang.lang(), this.timeZone));
  protected readonly build = computed(() => buildButton(this.feed.build(), this.lang.lang()));
  protected readonly copied = signal('');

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
