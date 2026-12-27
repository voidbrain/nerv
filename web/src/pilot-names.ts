import { Component, computed, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { BxButton } from '@voidbrain/bricks/components';
import { namePatch, pilotsWords, type PilotRow } from '../../src/pilots-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';

/**
 * F-130-T31: a specialist's call name and second name, edited on its card as on the old dashboard (PATCH
 * /api/pilots/<id>, only what changed). What is typed stays while the roster is read again.
 */
@Component({
  selector: 'nerv-pilot-names',
  imports: [BxButton],
  template: `
    @if (open()) {
      <form (submit)="$event.preventDefault(); void save()">
        <label
          >{{ w().callName
          }}<input #first type="text" maxlength="40" [value]="name()" (input)="name.set(first.value)" [disabled]="busy()"
        /></label>
        <label
          >{{ w().secondName
          }}<input #second type="text" maxlength="40" [value]="secondName()" (input)="secondName.set(second.value)" [disabled]="busy()"
        /></label>
        <p class="acts">
          <bx-button type="submit" size="sm" variant="primary" [disabled]="busy() || !patch()">{{ w().apply }}</bx-button>
          <bx-button size="sm" variant="secondary" [disabled]="busy()" (pressed)="open.set(false)">{{ w().close }}</bx-button>
        </p>
      </form>
    } @else {
      <bx-button class="edit" size="sm" variant="ghost" [ariaLabel]="w().editNames + ': ' + pilot().name" (pressed)="edit()">{{ w().editNames }}</bx-button>
    }
    <p class="bad" role="status">{{ failure() }}</p>
  `,
  styles: `
    :host {
      display: block;
      margin-top: 4px;
    }
    form {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
      gap: 8px;
    }
    label {
      margin: 0;
      font-size: 13px;
      color: var(--text);
    }
    input {
      margin-top: 4px;
      padding: 6px 8px;
      background: var(--bg);
    }
    .acts {
      display: flex;
      gap: 6px;
      align-items: end;
      margin: 0;
    }
    .bad {
      margin: 0;
      font-size: 13px;
      color: var(--danger);
    }
    .bad:empty {
      display: none;
    }
  `,
})
export class PilotNames {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  readonly pilot = input.required<PilotRow>();
  /** The roster as the service answered it. */
  readonly saved = output<unknown>();
  protected readonly w = computed(() => pilotsWords(this.language.lang(), false));
  protected readonly open = signal(false);
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  protected readonly name = signal('');
  protected readonly secondName = signal('');
  protected readonly patch = computed(() => namePatch(this.pilot(), this.name(), this.secondName()));
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly first = viewChild<ElementRef<HTMLInputElement>>('first');

  protected edit(): void {
    this.name.set(this.pilot().name);
    this.secondName.set(this.pilot().secondName);
    this.failure.set('');
    this.open.set(true);
    requestAnimationFrame(() => this.first()?.nativeElement.focus());
  }

  protected async save(): Promise<void> {
    const patch = this.patch();
    if (!patch || this.busy()) return;
    this.busy.set(true);
    this.failure.set('');
    try {
      const { pilots } = (await this.session.request('pilots/' + encodeURIComponent(this.pilot().id), {
        method: 'PATCH',
        body: JSON.stringify(patch),
      })) as { pilots: unknown };
      this.open.set(false);
      this.saved.emit(pilots);
      requestAnimationFrame(() => this.host.nativeElement.querySelector<HTMLElement>('.edit button')?.focus());
    } catch (e) {
      this.failure.set(e instanceof RequestError ? e.message : String(e));
    } finally {
      this.busy.set(false);
    }
  }
}
