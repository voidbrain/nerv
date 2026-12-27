import { Component, computed, inject, input, output } from '@angular/core';
import {
  failureLinkLabel,
  linkedSegments,
  type FailureLinkTarget,
  type FailurePlace,
  type LinkedSegment,
} from '../../src/failure-places.ts';
import { Language } from './language.ts';

export interface FailurePlaceOpen {
  place: FailurePlace;
  target: Exclude<FailureLinkTarget, { kind: 'github' }>;
}

/** F-216-T15: renders output text with keyboard-reachable links for resolved failure places. */
@Component({
  selector: 'nerv-linked-text',
  template: `@for (s of segments(); track $index) {@if (s.kind === 'link') {@if (s.target.kind === 'github') {<a class="place" [href]="s.href" target="_blank" rel="noopener noreferrer" [attr.aria-label]="label(s)" data-testid="place-link" data-kind="github">{{ s.text }}</a>} @else {<a class="place" [href]="s.href" (click)="activate($event, s)" [attr.aria-label]="label(s)" data-testid="place-link" [attr.data-kind]="s.target.kind">{{ s.text }}</a>}} @else {{{ s.text }}}}`,
  styles: `
    :host {
      display: contents;
    }
    .place {
      color: var(--accent);
      text-decoration: underline;
      text-underline-offset: 2px;
      border-radius: 2px;
    }
    .place:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
  `,
})
export class LinkedText {
  readonly text = input.required<string>();
  readonly places = input<Readonly<Record<string, FailureLinkTarget>> | null>(null);
  readonly open = output<FailurePlaceOpen>();

  private readonly t = inject(Language).t;
  protected readonly segments = computed(() => linkedSegments(this.text(), this.places()));

  protected label(segment: Extract<LinkedSegment, { kind: 'link' }>): string {
    // The words on the page come first, so that the link can be named by voice as it is read.
    return `${segment.text}: ${failureLinkLabel(segment.target, segment.place, this.t())}`;
  }

  protected activate(event: MouseEvent, segment: Extract<LinkedSegment, { kind: 'link' }>): void {
    event.preventDefault();
    if (segment.target.kind !== 'github') this.open.emit({ place: segment.place, target: segment.target });
  }
}
