import { Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Language } from '../language.ts';

/** The pages with NERV's header. */
export type NervPage = 'home' | 'dashboard' | 'workshop' | 'coding' | 'print' | 'apps' | 'gauntlet';

/** A page's name, as its header and the links to it say it. */
export function pageName(page: NervPage, lang: Language): string {
  const t = lang.t();
  return {
    home: t.hmBrand,
    dashboard: t.dashBrand,
    workshop: t.wsBrand,
    coding: t.codingBrand,
    print: lang.lang() === 'it' ? 'Stampa' : 'Print',
    apps: t.appsBrand,
    gauntlet: t.gaTitle,
  }[page];
}

/** The links to NERV's other pages, in the header of each. */
@Component({
  selector: 'nav[nervPageLinks]',
  host: { '[attr.aria-label]': 't().dashViews' },
  imports: [RouterLink],
  template: `
    @if (at() !== 'home') {
      <a routerLink="/">{{ name('home') }}</a>
    }
    @if (at() !== 'dashboard') {
      <a routerLink="/full" data-testid="ws-back" [title]="t().wsBack">{{ name('dashboard') }}</a>
    }
    @if (at() !== 'workshop') {
      <!-- Owner 2026-12-14: "Workshop link yes". -->
      <a routerLink="/workshop" data-testid="nav-workshop">{{ name('workshop') }}</a>
    }
    @if (at() !== 'coding') {
      <a routerLink="/coding" data-testid="nav-coding">{{ name('coding') }}</a>
    }
    @if (at() !== 'print') {
      <a routerLink="/print" data-testid="nav-print">{{ name('print') }}</a>
    }
    @if (at() !== 'apps') {
      <a routerLink="/apps" data-testid="nav-apps">{{ name('apps') }}</a>
    }
    @if (at() !== 'gauntlet') {
      <a routerLink="/gauntlet" data-testid="ga-link">{{ name('gauntlet') }}</a>
    }
    <a href="/dashboard/">{{ t().oldDashboard }}</a>
  `,
  styles: `
    /* The global nav rule puts 65 px above every nav; the header's sits on its line. */
    :host {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
      margin: 0;
    }
    a {
      color: inherit;
    }
    a:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
  `,
})
export class PageLinks {
  readonly at = input.required<NervPage>();
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly name = (page: NervPage) => pageName(page, this.lang);
}
