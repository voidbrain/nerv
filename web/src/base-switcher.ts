import { Component, computed, inject, signal } from '@angular/core';
import { BxMenu, type MenuItem } from '@voidbrain/bricks/components';
import { BaseSwitch, type ListedBase } from './base-switch.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/**
 * F-163-T01: the base switcher in the page header: a Bricks bx-menu of the enrolled bases. Choosing one that is on opens
 * its own address and its own pairing; this base, one that is off and one with no https address are listed, not
 * choosable. Each with the version it runs (F-163-T02), written as the header writes its own. Not shown while this base knows no other.
 */
@Component({
  selector: 'nerv-base-switcher',
  imports: [BxMenu],
  template: `
    @if (session.token() && bases.listed().length > 1) {
      <!-- bx-menu says on its anchor that it is a menu button and whether it is open, unless the button does. -->
      <button #trigger type="button" class="switch" data-testid="base-switcher" (click)="show()">
        {{ t().baseSwitcher }}
      </button>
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
    /* bx-menu reads the Bricks tokens: map them to the workspace's. */
    :host {
      font-size: 13px;
      letter-spacing: normal;
      --bx-text: var(--text);
      --bx-text-muted: var(--muted);
      --bx-border: var(--border);
      --bx-accent: var(--accent);
      --bx-surface-raised: var(--panel2);
      --bx-listbox-bg: var(--panel2);
      --bx-listbox-border: var(--border);
      --bx-listbox-active: var(--accent);
      --bx-focus: var(--accent);
    }
    /* Looks as the header's other small buttons (the shell's chrome-btn). */
    .switch {
      min-height: 24px;
      padding: var(--bx-space-1) var(--bx-space-2);
      border: 1px solid currentColor;
      border-radius: var(--bx-radius);
      background: transparent;
      color: inherit;
      font-size: 12px;
    }
  `,
})
export class BaseSwitcher {
  protected readonly t = inject(Language).t;
  protected readonly session = inject(Session);
  protected readonly bases = inject(BaseSwitch);
  protected readonly open = signal(false);
  protected readonly items = computed<MenuItem[]>(() =>
    this.bases.listed().map((b) => ({ value: b.baseId, label: this.label(b), disabled: b.state !== 'on' })),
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
    const t = this.t();
    const note = { here: t.baseHere, on: '', off: t.baseOff, 'no-address': t.baseNoAddress }[b.state];
    return note ? `${name} (${note})` : name;
  }
}
