import { Component, inject, InjectionToken, isDevMode, type ApplicationConfig } from '@angular/core';
import {
  NavigationStart,
  provideRouter,
  Router,
  RouterOutlet,
  withInMemoryScrolling,
  withRouterConfig,
  type Routes,
} from '@angular/router';
import { SwUpdate, provideServiceWorker } from '@angular/service-worker';
import { BaseOffer } from './base-offer.ts';
import { BaseSwitch } from './base-switch.ts';
import { isInstalled } from './device-pairing.ts';
import { HeldKey } from './held-key.ts';
import { LiveFeed } from './live-feed.ts';
import { browserViews } from './offline-store.ts';
import { OfflineMark } from './offline-mark.ts';
import { parseOwnWindowId } from './own-window.ts';
import { OwnWindowHost } from './own-window-host.ts';
import { ServiceWaiting } from './service-waiting.ts';
import { Session } from './session.ts';
import { DASHBOARD_STREAMS, inFreePlace } from './stream-slots.ts';
import { ThemeService } from './theme.ts';
import { GitSettingsLine } from './git-settings-line.ts';
import { asksForUnsavedText } from './unsaved-text.ts';
import { UpdateBannerLine } from './update-banner.ts';
import { UpdateWatch, writingIn } from './update-watch.ts';

/** The `#code=…` login code main.ts took from the address before Angular started, or null. */
export const LOGIN_CODE = new InjectionToken<string | null>('nerv.login-code');

/**
 * F-130-T01: two layouts in one workspace. `/` is Home (F-130-T33); `/full` is the full Dashboard, loaded on first
 * visit. `/dashboard/` stays the old page until F-130-T13.
 */
export const routes: Routes = [
  {
    // F-130-T33: Home, the page NERV opens on, in a part of its own, so the first load stays small.
    path: '',
    pathMatch: 'full',
    loadComponent: () => import('./home-page.ts').then((m) => m.HomePage),
    title: 'NERV · Home',
  },
  {
    path: 'full',
    loadComponent: () => import('./dashboard/shell.ts').then((m) => m.DashboardShell),
    title: 'NERV · Dashboard',
  },
  {
    // F-164-T30: the Workshop, the one planning page, in the same signed-in shell.
    path: 'workshop',
    loadComponent: () => import('./dashboard/shell.ts').then((m) => m.DashboardShell),
    data: { workshop: true },
    title: 'NERV · Workshop',
  },
  {
    // F-202-T01: the Gauntlet page: packs, evaluated models and results, in the same signed-in shell.
    path: 'gauntlet',
    loadComponent: () => import('./dashboard/shell.ts').then((m) => m.DashboardShell),
    data: { gauntlet: true },
    title: 'NERV · Gauntlet',
  },
  {
    // F-174-T45: one Coding page window in its own browser window (/coding?window=<id>), full size.
    path: 'coding',
    canMatch: [
      () => parseOwnWindowId(inject(Router).currentNavigation()?.extractedUrl.queryParamMap.get('window')) !== null,
    ],
    loadComponent: () => import('./own-window-page.ts').then((m) => m.OwnWindowPage),
    canDeactivate: [asksForUnsavedText],
    title: 'NERV · Coding',
  },
  {
    // F-174-T11: the Coding page, the coding jobs and their job view, in the same signed-in shell.
    path: 'coding',
    loadComponent: () => import('./dashboard/shell.ts').then((m) => m.DashboardShell),
    data: { coding: true },
    canDeactivate: [asksForUnsavedText],
    title: 'NERV · Coding',
  },
  {
    // F-216-T09: every coding job in a list, in the same shell.
    path: 'coding/jobs',
    loadComponent: () => import('./dashboard/shell.ts').then((m) => m.DashboardShell),
    data: { coding: true, codingList: true },
    title: 'NERV · Coding',
  },
  {
    // F-216-T10: one coding job on a page of its own, in the same shell.
    path: 'coding/jobs/:job',
    loadComponent: () => import('./dashboard/shell.ts').then((m) => m.DashboardShell),
    data: { coding: true },
    title: 'NERV · Coding',
  },
  {
    // F-265-T05: the Apps page: each registered app with its state, Open and Stop, in the same signed-in shell.
    path: 'apps',
    loadComponent: () => import('./dashboard/shell.ts').then((m) => m.DashboardShell),
    data: { apps: true },
    title: 'NERV · Apps',
  },
  {
    // F-265-T05: the tab that waits until an app answers. It needs no sign-in: the Apps page tells it what to do.
    path: 'apps/open',
    loadComponent: () => import('./app-opening.ts').then((m) => m.AppOpening),
    title: 'NERV · Apps',
  },
  {
    // F-121-T13: drop a model, see it and ask for its print.
    path: 'print',
    loadComponent: () => import('./print-page.ts').then((m) => m.PrintPage),
    title: 'NERV · Print',
  },
  { path: '**', redirectTo: '' },
];

@Component({
  selector: 'nerv-app',
  imports: [RouterOutlet, BaseOffer, GitSettingsLine, OfflineMark, ServiceWaiting, UpdateBannerLine],
  // F-163-T01: deferred, so the base offer, the waiting line (B-436-T06), the update banner (F-267-T03), the question about Git settings (F-239-T02) and their Bricks parts stay out of the initial bundle.
  template:
    '@defer (on immediate) {<nerv-update-banner /><nerv-base-offer /><nerv-service-waiting /><nerv-offline-mark /><nerv-git-settings />}<router-outlet />',
})
export class App {
  constructor() {
    // B-588: the chosen theme goes on the document root, for every page and for the lines above it.
    inject(ThemeService);
    // B-607: a key held down is one press, on every page.
    inject(HeldKey);
    // F-174-T45: keeps sign-out and Coding standalone windows in sync across same-origin windows.
    inject(OwnWindowHost);
    const session = inject(Session);
    const router = inject(Router);
    // B-436-T06: another page: what the one before was waiting for is no longer said.
    const page = (url: string) => url.split(/[?#]/)[0];
    router.events.subscribe((e) => {
      if (e instanceof NavigationStart && page(e.url) !== page(router.url)) session.leavePage();
    });
    void session.start(inject(LOGIN_CODE));
  }
}

function browserStorage(kind: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    return window[kind];
  } catch {
    return undefined;
  }
}

export function appConfig(code: string | null): ApplicationConfig {
  return {
    providers: [
      provideRouter(
        routes,
        withInMemoryScrolling({ anchorScrolling: 'enabled' }),
        // F-174-T96: a Back that a page refuses goes forward again, instead of writing that page over the earlier one.
        withRouterConfig({ canceledNavigationResolution: 'computed' }),
      ),
      // F-004-T01: the production build registers the service worker (offline shell, update prompt); `ng serve` does not.
      // F-004-T09: workspace-sw.js runs ngsw-worker.js and posts a tapped reminder push's receipt.
      provideServiceWorker('workspace-sw.js', { enabled: !isDevMode() }),
      { provide: LOGIN_CODE, useValue: code },
      {
        provide: Session,
        useFactory: () => {
          const keys = inject(HeldKey);
          const session = new Session({
            views: browserViews(window.indexedDB),
            pressed: () => keys.pressing(),
            fetch: (input, init) => fetch(input, init),
            appStorage: () => browserStorage('localStorage'),
            tabStorage: () => browserStorage('sessionStorage'),
            installed: isInstalled(window),
            userAgent: navigator.userAgent,
            shown: () =>
              new Promise<void>((done) => {
                if (!document.hidden) return done();
                const look = () => {
                  if (document.hidden) return;
                  document.removeEventListener('visibilitychange', look);
                  done();
                };
                document.addEventListener('visibilitychange', look);
              }),
          });
          // F-254-T02: a view shown from the phone's copy is asked for again at once when the browser is online again or the app comes to the front.
          window.addEventListener('online', () => void session.recheck());
          document.addEventListener('visibilitychange', () => {
            if (!document.hidden) void session.recheck();
          });
          return session;
        },
      },
      {
        provide: UpdateWatch,
        useFactory: () => {
          const worker = inject(SwUpdate);
          const session = inject(Session);
          const typed = writingIn(document);
          return new UpdateWatch(session, {
            storage: () => browserStorage('localStorage'),
            tab: () => browserStorage('sessionStorage'),
            now: () => Date.now(),
            writing: () => typed() || session.sending(),
            // At most 10 s: a worker that never answers must not hold the page.
            prepare: async () => {
              if (!worker.isEnabled) return;
              const ready = worker.checkForUpdate().then((found) => found && worker.activateUpdate());
              await Promise.race([ready, new Promise((done) => setTimeout(done, 10_000))]);
            },
            reload: () => window.location.reload(),
          });
        },
      },
      {
        // F-163-T01: the base switcher: the cached base list, the up check, the owner's tap.
        provide: BaseSwitch,
        useFactory: () =>
          new BaseSwitch({
            fetch: (input, init) => fetch(input, init),
            storage: () => browserStorage('localStorage'),
            navigate: (url) => window.location.assign(url),
            page: () => window.location.pathname,
            protocol: window.location.protocol,
          }),
      },
      {
        provide: LiveFeed,
        useFactory: () =>
          new LiveFeed(
            inject(Session),
            (input, init) => fetch(input, init),
            { set: (run, ms) => setTimeout(run, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
            // F-130-T05: "while you were away" counts from the last visit, as the old dashboard does.
            lastVisit(),
            (read) => inFreePlace(DASHBOARD_STREAMS, read),
          ),
      },
    ],
  };
}

/**
 * The last visit: the mark the old dashboard's Seen button saves on this device (the debrief moves in F-130-T08), else
 * 12 hours ago, as live.js reads it.
 */
function lastVisit(): string {
  const saved = Number(browserStorage('localStorage')?.getItem('nerv.dashboard.lastVisit'));
  return new Date(Number.isFinite(saved) && saved > 0 ? saved : Date.now() - 12 * 3_600_000).toISOString();
}
