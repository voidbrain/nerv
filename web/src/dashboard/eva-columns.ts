import { afterRenderEffect, booleanAttribute, Directive, ElementRef, inject, input } from '@angular/core';

/**
 * B-405-T02: the full dashboard's panels in the old page's three columns, under Eva only. The template has Simple's
 * order; under Eva the few panels the old page has elsewhere are moved, and moved back, as they are: nothing is built
 * again, so typed text and open parts stay, and the page's code keeps the order that is seen.
 */
@Directive({ selector: '[nervEvaColumns]', host: { class: 'board' } })
export class EvaColumns {
  readonly nervEvaColumns = input.required({ transform: booleanAttribute });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    afterRenderEffect(() => this.arrange(this.nervEvaColumns()));
  }

  private arrange(eva: boolean): void {
    const part = (name: string) => this.host.querySelector<HTMLElement>(name)!;
    const needs = part('nerv-needs-panel'),
      sorties = part('nerv-sorties-panel'),
      later = part('.later'),
      detail = part('nerv-sortie-detail'),
      comms = part('nerv-comms-panel'),
      bases = part('.bases');
    if (eva) {
      move(needs, sorties.parentElement!, sorties);
      move(later, part('.col-left'), null);
      move(comms, detail.parentElement!, detail.nextSibling);
      move(bases, bases.parentElement!, part('nerv-pilots-panel'));
    } else {
      move(needs, sorties.parentElement!, null);
      move(later, detail.parentElement!, detail.nextSibling);
      move(comms, detail.parentElement!, null);
      move(bases, bases.parentElement!, part('.moving-here'));
    }
  }
}

/** Puts `el` before `next` (null: last) in `parent`; `moveBefore`, where the browser has it, also keeps scroll and focus. */
function move(el: HTMLElement, parent: HTMLElement, next: Node | null): void {
  if (el === next || (el.parentElement === parent && el.nextSibling === next)) return;
  if ('moveBefore' in parent) (parent as { moveBefore(el: Node, next: Node | null): void }).moveBefore(el, next);
  else parent.insertBefore(el, next);
}
