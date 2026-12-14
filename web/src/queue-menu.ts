import { Component, computed, inject, output, signal } from '@angular/core';
import { BxMenu, type MenuItem, type MenuPoint } from '@voidbrain/bricks/components';
import { Language } from './language.ts';

/** What a queue head's ⋯ menu can do. */
export type QueueAction = 'ask' | 'remove';

/**
 * F-181-T39: a River queue head's ⋯ (the approved mock), a 🧱 Bricks bx-menu at the button. A queue running now offers
 * Stack or Unstack (the head's Stack) and Ask Misato (the Run block's link); a queue set for later offers Remove. The
 * River does the action.
 */
@Component({
  selector: 'nerv-queue-menu',
  imports: [BxMenu],
  template: `
    <bx-menu
      data-testid="rv-queue-menu"
      [items]="items()"
      [point]="point()"
      [label]="queue()"
      [(open)]="open"
      (chosen)="pick($event)"
    />
  `,
  styles: `
    :host,
    bx-menu {
      display: contents;
    }
  `,
})
export class QueueMenu {
  readonly chosen = output<{ queue: string; action: QueueAction }>();

  protected readonly t = inject(Language).t;
  protected readonly open = signal(false);
  protected readonly point = signal<MenuPoint | null>(null);
  protected readonly queue = signal('');
  private readonly kind = signal<'later' | 'running'>('running');

  protected readonly items = computed<MenuItem[]>(() => {
    const t = this.t();
    const kind = this.kind();
    if (kind === 'later') return [{ value: 'remove', label: t.rvRemoveQueue }];
    // F-181-T45 (owner 2026-12-14, "remove col stack"): each band stacks on its own; the queue keeps Ask Misato.
    return [{ value: 'ask', label: t.rvAskMisato }];
  });

  protected pick(value: string): void {
    if (value === 'ask' || value === 'remove') this.chosen.emit({ queue: this.queue(), action: value });
  }

  /** Opens the menu of `queue` at a point in the viewport. */
  openAt(queue: string, kind: 'later' | 'running', x: number, y: number): void {
    this.queue.set(queue);
    this.kind.set(kind);
    this.point.set({ x, y });
    this.open.set(true);
  }
}
