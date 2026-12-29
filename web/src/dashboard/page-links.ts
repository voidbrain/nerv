import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { AppHeaderLink } from '@voidbrain/bricks/components';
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

/** The links of every page's header, always in this order; the old dashboard is a page of its own, outside the app. */
export function pageLinks(lang: Language): readonly (AppHeaderLink & { readonly id: NervPage | 'old' })[] {
  const at = {
    home: '/',
    dashboard: '/full',
    workshop: '/workshop',
    coding: '/coding',
    print: '/print',
    apps: '/apps',
    gauntlet: '/gauntlet',
  } as const;
  return [
    ...(Object.keys(at) as NervPage[]).map((id) => ({ id, label: pageName(id, lang), href: at[id] })),
    { id: 'old', label: lang.t().oldDashboard, href: '/dashboard/' },
  ];
}

/** The same links in the old page's line, for the Dashboard under Eva (eva-dashboard.css). */
@Component({
  selector: 'nerv-eva-links',
  host: { class: 'bx-cluster bx-gap-3', role: 'navigation', '[attr.aria-label]': 't().dashViews' },
  imports: [RouterLink],
  template: `
    @for (link of links(); track link.id) {
      @if (link.id === 'old') {
        <a [href]="link.href">{{ link.label }}</a>
      } @else if (link.id !== 'dashboard') {
        <a [routerLink]="link.href">{{ link.label }}</a>
      }
    }
  `,
})
export class EvaLinks {
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly links = computed(() => pageLinks(this.lang));
}
