import { afterNextRender, Component, computed, inject, Injector, linkedSignal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { BxToggle, BxToolbarOverflow } from '@voidbrain/bricks/components';
import { clockLine, localTimeZone } from '../../src/header-chrome.ts';
import { dayLabel } from '../../src/dates.ts';
import { stateLine } from '../../src/home-view.ts';
import { BaseSwitcher } from './base-switcher.ts';
import { DisplayControls } from './display-controls.ts';
import { HomeChat } from './home-chat.ts';
import { HomeNeeds } from './home-needs.ts';
import { InboxPanel } from './inbox-panel.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { PairCode } from './pair-code.ts';
import { pageFeed } from './page-feed.ts';
import { PushSwitch } from './push-switch.ts';
import { RemindersPanel } from './reminders-panel.ts';
import { Session } from './session.ts';
import { SignIn } from './sign-in.ts';
import { UpdatePrompt } from './update-prompt';

/**
 * F-130-T33: Home, the page NERV opens on (`/`), as the approved drawing docs/design/F-130: the state in one line, what
 * needs the owner, the chat with Misato, the coming reminders and the messages, under the Dashboard's header. It signs
 * in through the shared Session and reads the shared LiveFeed, so it updates by itself.
 */
@Component({
  selector: 'nerv-home',
  imports: [
    BaseSwitcher,
    BxToggle,
    BxToolbarOverflow,
    DisplayControls,
    HomeChat,
    HomeNeeds,
    InboxPanel,
    PairCode,
    RemindersPanel,
    RouterLink,
    SignIn,
    UpdatePrompt,
  ],
  template: `
    <header class="head">
      <a class="brand" routerLink="/">NERV <span>{{ t().hmBrand }}</span></a>
      <p class="feed" role="status">{{ page.label() }}</p>
      <nerv-base-switcher />
      <nav [attr.aria-label]="t().dashViews">
        <a routerLink="/full">{{ t().dashBrand }}</a>
        <a routerLink="/workshop">{{ t().wsBrand }}</a>
        <a routerLink="/coding">{{ t().codingBrand }}</a>
        <a routerLink="/apps">{{ t().appsBrand }}</a>
        <a routerLink="/gauntlet">{{ t().gaTitle }}</a>
      </nav>
      <bx-toolbar-overflow class="display" [label]="t().displayLabel"><nerv-display-controls /></bx-toolbar-overflow>
      <p class="clock" [title]="clock().full"><b>{{ clock().time }}</b> {{ clock().day }}</p>
    </header>
    <main>
      <nerv-update-prompt [t]="t()" />
      <h1 class="bx-sr-only">NERV {{ t().hmBrand }}</h1>
      <nerv-pair-code />
      @if (!session.token()) {
        <nerv-sign-in />
      } @else {
        @if (page.problem(); as text) {
          <p role="alert" class="bad">{{ text }}</p>
        }
        <section class="state" [attr.aria-label]="t().hmState">
          <p>
            @let s = state();
            <b [attr.data-tone]="s.tone">{{ s.mark }} {{ s.title }}</b>&ngsp;<span class="muted">{{ s.detail }}</span>&ngsp;<a routerLink="/full" fragment="health">{{ t().healthLabel }}</a>
          </p>
          @if (push.available) {
            <span>
              <bx-toggle class="push-toggle" [(checked)]="pushShown" [disabled]="push.busy()" (checkedChange)="flipPush()">{{ t().hmPush }}</bx-toggle>
              <span role="status" class="bad">{{ push.failed() ? t().pushError : !push.declined() ? '' : push.permission() === 'denied' ? t().puBlocked : t().puDeclined }}</span>
            </span>
          }
        </section>
        <div class="cols">
          <div class="side">
            <nerv-home-needs [now]="page.now()" />
            <nerv-reminders />
            <nerv-inbox />
          </div>
          <nerv-home-chat />
        </div>
      }
    </main>
  `,
  styles: `
    /* Bricks' parts on the workspace tokens: Bricks declares its own on :root, so they are mapped where they are used. */
    :host {
      display: flex;
      flex-direction: column;
      min-height: 100vh;
      min-height: 100dvh;
      box-sizing: border-box;
      padding: 16px;
      background: var(--bg);
      color: var(--text);
      font-family: system-ui, sans-serif;
      font-size: 14px;
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-on-accent: var(--brand-fg);
      --bx-surface: var(--panel);
      --bx-surface-raised: var(--panel2);
      --bx-focus: var(--accent);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-on-status: var(--brand-fg);
      --bx-message-muted: var(--muted);
      --bx-card-bg: var(--panel);
      --bx-card-fg: var(--text);
      --bx-card-border: var(--border);
      --bx-card-title: var(--title);
      --bx-card-header-fg: var(--muted);
      --bx-control-bg: var(--panel2);
      --bx-control-fg: var(--text);
      --bx-control-border: var(--border);
      --bx-list-row-bg: var(--panel2);
      --bx-list-row-border: var(--border);
      --bx-list-row-detail: var(--muted);
      --bx-listbox-bg: var(--panel);
      --bx-listbox-border: var(--border);
      --bx-listbox-active: var(--accent);
    }
    p {
      margin: 0;
      color: inherit;
      font-size: 14px;
      line-height: 1.5;
    }
    .muted {
      color: var(--muted);
      font-size: 13px;
    }
    .bad {
      color: var(--danger);
    }
    .head {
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
    .head p {
      font-size: 13px;
    }
    .brand {
      font-weight: 700;
      letter-spacing: 0.1em;
      color: inherit;
      text-decoration: none;
    }
    .brand span {
      font-weight: 400;
    }
    nav {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      margin: 0;
    }
    nav a {
      color: inherit;
    }
    /* The Display menu: its button on the header's colours, its popover on the panel's. */
    .display {
      --bx-control-bg: transparent;
      --bx-control-fg: var(--hdr-fg);
      --bx-control-border: currentColor;
      --nerv-display-fg: var(--text);
    }
    .clock b {
      font-variant-numeric: tabular-nums;
    }
    main {
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 16px;
      min-height: 0;
      padding: 0;
      max-width: none;
    }
    /* With nothing to say the update prompt takes no line; its status stays there for a screen reader. */
    nerv-update-prompt:not(:has(.open)) {
      height: 0;
      margin-bottom: -16px;
      overflow: hidden;
    }
    .state {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 24px;
      align-items: center;
      justify-content: space-between;
      padding: 9px 16px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--panel);
    }
    .state a {
      color: var(--accent);
    }
    [data-tone='ok'] {
      color: var(--ok);
    }
    [data-tone='warn'] {
      color: var(--warn);
    }
    [data-tone='danger'] {
      color: var(--danger);
    }
    .cols {
      flex: 1;
      display: grid;
      grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
      gap: 16px;
      min-height: 0;
    }
    .side {
      display: flex;
      flex-direction: column;
      gap: 16px;
      min-width: 0;
    }
    a:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    @media (max-width: 700px) {
      :host {
        padding: 10px;
      }
      .head {
        justify-content: flex-start;
      }
      .head .clock {
        margin-inline-start: auto;
      }
      .head nav {
        order: 5;
        flex-basis: 100%;
        justify-content: space-between;
      }
      .cols {
        display: flex;
        flex-direction: column;
      }
      .side {
        display: contents;
      }
      nerv-home-needs {
        order: 1;
      }
      nerv-home-chat {
        order: 2;
      }
      nerv-reminders {
        order: 3;
      }
      nerv-inbox {
        order: 4;
      }
    }
  `,
})
export class HomePage {
  protected readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  private readonly injector = inject(Injector);
  protected readonly push = inject(PushSwitch);
  /** The switch as drawn: it moves on the tap, and goes back when notifications did not change (F-130-T43). */
  protected readonly pushShown = linkedSignal(() => this.push.on());
  protected readonly page = pageFeed();
  private readonly timeZone = localTimeZone();
  protected readonly state = computed(() => stateLine(this.feed.health(), this.feed.degraded(), this.lang.lang()));
  protected readonly clock = computed(() => {
    const now = this.page.now();
    const { time, full } = clockLine(now, this.lang.lang(), this.timeZone);
    const pad = (n: number) => String(n).padStart(2, '0');
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    return { time: time.slice(0, 5), day: dayLabel(today, this.lang.lang()), full };
  });

  protected async flipPush(): Promise<void> {
    await this.push.toggle();
    // After a render: a refusal can come so fast that the switch would not see its value go and come back.
    afterNextRender(() => this.pushShown.set(this.push.on()), { injector: this.injector });
  }
}
