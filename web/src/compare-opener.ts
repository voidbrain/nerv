import { Injectable, signal } from '@angular/core';

/** F-174-T33: between the Compare button in the row of the launch buttons and its window below the page's columns. */
@Injectable({ providedIn: 'root' })
export class CompareOpener {
  readonly open = signal(false);
  /** The button, which gets the focus back when the window closes. */
  button: HTMLElement | undefined;
  /** How far down the page was when the button was pressed. */
  from = 0;
}
