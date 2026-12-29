import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { BxAppHeader, BxButton, BxIconButton, BxSpinner, BxToolbarOverflow } from '@voidbrain/bricks/components';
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
import { EvaLinks, pageLinks, pageName, type NervPage } from './page-links.ts';

/**
 * F-245-T06: the header of every NERV page: the name, the connection, the rings, the queues' buttons and agents, the
 * links to the other pages, the Display menu, the clock and the build. Only the Workshop's has more (its snapshot) and
 * less (one line). Under Eva the Dashboard's is the old page's (eva-dashboard.css).
 */
@Component({
  selector: 'nerv-page-header',
  host: { '[class.eva]': 'evaOld()' },
  imports: [
    BaseSwitcher,
    BxAppHeader,
    BxButton,
    BxIconButton,
    BxSpinner,
    BxToolbarOverflow,
    DisplayControls,
    LanguageControl,
    EvaLinks,
    NgTemplateOutlet,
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
        <ng-container [ngTemplateOutlet]="agents" />
        <nerv-base-switcher />
        <nerv-eva-links />
        <nerv-language-control />
      </div>
      <header class="dash-head">
        <a class="dash-brand" routerLink="/"
          ><span><span lang="ja" aria-hidden="true">特務機関</span>NERV</span> <span>AGENCY</span></a
        >
        <p class="dash-title" lang="en">
          <b>TACTICAL COMMAND <span lang="ja" aria-hidden="true">// 中央作戦司令部</span></b>
          <small>SEELE SCROLLS ENFORCED // CENTRAL DOGMA LEDGER · LILITH MEMORY</small>
        </p>
        <div class="theme" role="group" [attr.aria-label]="t().themeLabel">
          <nerv-display-controls [language]="false" />
        </div>
        <ng-container [ngTemplateOutlet]="time" />
      </header>
    } @else {
      <bx-app-header
        data-testid="page-header"
        [brand]="{ id: 'brand', label: 'NERV ' + name(), href: '/' }"
        [links]="links()"
        [current]="at()"
        [label]="t().dashViews"
        (linkSelect)="go($event.href)"
      >
        <p bxAppHeaderStatus class="feed" role="status">{{ page.label() }}</p>
        @if (at() === 'workshop' && session.token()) {
            <!-- The Workshop's snapshot age, index screen and Refresh. -->
            <div bxAppHeaderStatus class="ws-status bx-cluster bx-gap-2">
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
              <bx-icon-button
                icon="refresh"
                size="sm"
                data-testid="ws-refresh"
                [label]="status.again() ? t().wsRefreshAgain : t().refresh"
                [attr.data-again]="status.again() ? '' : null"
                (pressed)="status.refresh()"
              />
              <span class="bx-sr-only" role="status" data-testid="ws-again">{{ status.again() ? t().wsRefreshAgain : '' }}</span>
            </div>
        }
        <div bxAppHeaderStatus class="bx-cluster bx-gap-2"><ng-container [ngTemplateOutlet]="agents" /></div>
        <nerv-base-switcher />
        <!-- Owner 2026-12-15, "fold into one Display menu"; on every page since 2026-12-29. -->
        <bx-toolbar-overflow class="ws-display" data-testid="ws-display" [label]="t().displayLabel">
          <nerv-display-controls />
        </bx-toolbar-overflow>
        <ng-container [ngTemplateOutlet]="time" />
      </bx-app-header>
    }
    <ng-template #agents>
      @if (session.token()) {
        <nerv-usage-rings />
        <nerv-pause-all />
        <nerv-running-agents />
      }
    </ng-template>
    <ng-template #time>
      <div class="clock bx-cluster bx-gap-2" data-testid="dash-clock">
        <b>{{ clock().time }}</b>
        @if (build(); as b) {
          <bx-button size="sm" variant="ghost" data-testid="dash-build" [title]="b.title" [ariaLabel]="b.label" (pressed)="copyBuild(b.copy)">{{
            copied() || b.text
          }}</bx-button>
        }
        <span [title]="clock().full">{{ clock().day }}</span>
      </div>
    </ng-template>
  `,
  styles: `
    :host {
      display: block;
      /* Above the Coding page's fixed window area (5), below chat and side dialogs (20). */
      position: relative;
      z-index: 10;
      margin-bottom: 16px;
      font-size: 13px;
    }
    /* Under Eva its two lines are the page's own (eva-dashboard.css). */
    :host(.eva) {
      display: contents;
    }
    bx-app-header {
      --bx-app-header-bg: var(--hdr-bg);
      --bx-app-header-fg: var(--hdr-fg);
      --bx-app-header-link: var(--hdr-fg);
      --bx-app-header-brand-size: 1rem;
      --bx-app-header-padding: 8px 12px;
      --bx-control-bg: transparent;
      --bx-control-fg: var(--hdr-fg);
      --bar-fg: var(--hdr-fg);
    }
    p {
      margin: 0;
      color: inherit;
      font-size: inherit;
    }
    .ws-status a {
      color: inherit;
    }
    .clock b {
      font-variant-numeric: tabular-nums;
    }
    /* The Display menu's popover stands over the page, in the panel's colours. */
    .ws-display {
      --nerv-display-fg: var(--text);
    }
    .dash-head,
    .eva-live,
    .theme {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 16px;
      align-items: center;
    }
    .dash-head {
      position: relative;
      z-index: 10;
      justify-content: space-between;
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
  protected readonly links = computed(() => pageLinks(this.lang));
  private readonly router = inject(Router);
  private readonly timeZone = localTimeZone();
  protected readonly clock = computed(() => clockLine(this.page.now(), this.lang.lang(), this.timeZone));
  protected readonly build = computed(() => buildButton(this.feed.build(), this.lang.lang()));
  protected readonly copied = signal('');

  /** The old dashboard is outside the app; every other page is a route. */
  protected go(href: string): void {
    if (href === '/dashboard/') location.assign(href);
    else void this.router.navigateByUrl(href);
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
