import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Language } from '../language.ts';

/** The links to NERV's other pages, in the header of the Dashboard, the Workshop, Coding, the Gauntlet and the apps. */
@Component({
  selector: 'nav[nervPageLinks]',
  host: { '[attr.aria-label]': 't().dashViews' },
  imports: [RouterLink],
  template: `
    @if (workshop() || coding() || gauntlet() || apps()) {
      <a routerLink="/full" class="ws-back" data-testid="ws-back" [title]="t().wsBack">{{ t().wsDashboard }}</a>
    }
    @if (!workshop()) {
      <!-- Owner 2026-12-14: "Workshop link yes". -->
      <a routerLink="/workshop" data-testid="nav-workshop">{{ t().wsBrand }}</a>
    }
    @if (!coding()) {
      <a routerLink="/coding" data-testid="nav-coding">{{ t().codingBrand }}</a>
    }
    @if (!workshop()) {
      <a routerLink="/print" data-testid="nav-print">{{ print() }}</a>
    }
    @if (!apps()) {
      <a routerLink="/apps" data-testid="nav-apps">{{ t().appsBrand }}</a>
    }
    @if (!gauntlet()) {
      <a routerLink="/gauntlet" data-testid="ga-link">{{ t().gaTitle }}</a>
    }
    <a routerLink="/">{{ t().hmBrand }}</a>
    <a href="/dashboard/">{{ t().oldDashboard }}</a>
  `,
  styles: `
    /* The global nav rule puts 65 px above every nav; the header's sits on its line. */
    :host {
      display: flex;
      gap: 12px;
      margin: 0;
    }
    a {
      color: inherit;
    }
    .ws-back::before {
      content: '← ' / '';
    }
    a:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
  `,
})
export class PageLinks {
  readonly workshop = input(false);
  readonly coding = input(false);
  readonly gauntlet = input(false);
  readonly apps = input(false);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly print = computed(() => (this.lang.lang() === 'it' ? 'Stampa' : 'Print'));
}
