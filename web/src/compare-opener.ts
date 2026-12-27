import { Injectable, signal } from '@angular/core';

/** What scrolls on the Coding page: its own part on a wide screen (F-130-T22), else the page. */
export const codingScroll = (): Element =>
  document.querySelector('nerv-dashboard.fits > main') ?? document.scrollingElement!;

/** F-174-T33: between the Compare button in the row of the launch buttons and its window below the page's columns. */
@Injectable({ providedIn: 'root' })
export class CompareOpener {
  readonly open = signal(false);
  /** F-174-T92: the folder it starts with, as the terminals name it; empty when none was used. */
  start: () => string = () => '';
  /** The button, which gets the focus back when the window closes. */
  button: HTMLElement | undefined;
  /** How far down the page was when the button was pressed. */
  from = 0;
}
