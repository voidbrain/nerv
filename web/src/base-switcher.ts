import { Component, computed, inject, signal } from '@angular/core';
import { BxButton, BxMenu, type MenuItem } from '@voidbrain/bricks/components';
import { BaseSwitch, type ListedBase } from './base-switch.ts';
import { baseNote } from './base-words.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';
import { ThemeService } from './theme.ts';

/**
 * F-163-T01: the base switcher in the page header: a Bricks bx-menu of the enrolled bases. Choosing one that is on opens
 * its own address and its own pairing; this base, one that is off and one with no https address are listed, not
 * choosable, the last with its reason (B-644). Each with the version it runs (F-163-T02), written as the header writes its own, and its colour before its
 * name (F-163-T07). Not shown while this base knows no other.
 */
@Component({
  selector: 'nerv-base-switcher',
  imports: [BxButton, BxMenu],
  template: `
    @if (session.token() && bases.listed().length > 1) {
      <!-- bx-menu says on the button in its anchor that it is a menu button and whether it is open. -->
      <span #trigger data-testid="base-switcher">
        <bx-button size="sm" variant="ghost" (pressed)="show()">{{ t().baseSwitcher }}</bx-button>
      </span>
      <bx-menu
        [items]="items()"
        [anchor]="trigger"
        [label]="t().baseSwitcher"
        [(open)]="open"
        (chosen)="bases.choose($event)"
      />
    }
  `,
  styles: `
    :host {
      font-size: 13px;
      letter-spacing: normal;
    }
  `,
})
export class BaseSwitcher {
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly session = inject(Session);
  protected readonly bases = inject(BaseSwitch);
  private readonly theme = inject(ThemeService);
  protected readonly open = signal(false);
  protected readonly items = computed<MenuItem[]>(() =>
    this.bases.listed().map((b) => ({
      value: b.baseId,
      label: this.label(b),
      disabled: b.state !== 'on',
      mark: this.theme.colourOf(b.accent),
    })),
  );

  /** Opens the menu, and reads again which bases are on. */
  protected show(): void {
    this.open.set(true);
    this.session
      .request('bases')
      .then((list) => this.bases.remember(list))
      .catch(() => undefined); // the last list stays
  }

  private label(b: ListedBase): string {
    const name = [b.baseId, b.name, b.version && `v${b.version}`].filter(Boolean).join(' · ');
    const note = baseNote(b, this.lang.lang() === 'it' ? 'it' : 'en');
    return note ? `${name} (${note})` : name;
  }
}
