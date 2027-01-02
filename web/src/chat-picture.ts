import { Component, computed, ElementRef, inject, signal } from '@angular/core';
import { BxFileButton, BxPhotoStrip } from '@voidbrain/bricks/components';
import { CHAT_PICTURE_WORDS } from './chat-picture-words.ts';
import { Language } from './language.ts';
import { PictureDraft } from './picture-draft.ts';

/** Where a paste or a drop is for Misato: the whole chat, not only its message box. */
const CHATS = 'nerv-home-chat, nerv-workshop-chat, nerv-comms-panel';

/**
 * F-142-T05: a picture for Misato: pasted, dropped anywhere on the chat, or chosen with the button (a phone offers its
 * camera there too). It is shown before it goes, with Remove, and goes only with Send. Stands beside a chat's message box.
 */
@Component({
  selector: 'nerv-chat-picture',
  imports: [BxFileButton, BxPhotoStrip],
  host: {
    '(document:paste)': 'paste($event)',
    '(document:dragover)': 'over($event)',
    '(document:dragleave)': 'dragging.set(false)',
    '(document:drop)': 'drop($event)',
    '[class.dragging]': 'dragging()',
  },
  template: `
    @if (draft.picture(); as p) {
      <div role="group" [attr.aria-label]="w().label">
        <bx-photo-strip accept="image/*" [photos]="photos()" [busy]="draft.busy()" [labels]="w().strip" (filesChosen)="take($event)" (photoRemoved)="remove()" />
      </div>
      @if (p.smaller) {
        <p class="note" role="status">{{ w().smaller }}</p>
      }
    } @else {
      <p class="bx-cluster bx-gap-2">
        <bx-file-button size="sm" variant="secondary" accept="image/*" [disabled]="draft.busy()" [labels]="w().strip" (filesChosen)="take($event)">{{
          w().add
        }}</bx-file-button>
        <span class="how">{{ w().how }}</span>
      </p>
    }
    @if (draft.problem(); as why) {
      <p class="note" role="status">{{ w()[why] }}</p>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--bx-space-2);
      min-width: 0;
      font-size: 13px;
      line-height: 1.5;
    }
    :host(.dragging) {
      outline: 2px dashed var(--accent);
      outline-offset: var(--bx-space-1);
    }
    p {
      margin: 0;
    }
    .how {
      color: var(--muted);
    }
    .note {
      color: var(--warn);
    }
    /* A phone has the button alone: it offers the camera and the saved pictures. */
    @media (pointer: coarse) {
      .how {
        display: none;
      }
    }
  `,
})
export class ChatPicture {
  protected readonly draft = inject(PictureDraft);
  private readonly language = inject(Language);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly w = computed(() => CHAT_PICTURE_WORDS[this.language.lang()]);
  protected readonly dragging = signal(false);
  protected readonly photos = computed(() => {
    const p = this.draft.picture();
    return p ? [{ id: 'picture', src: p.url, alt: this.w().alt.replace('{name}', p.name) }] : [];
  });

  protected async take(files: readonly File[]): Promise<void> {
    if (!(await this.draft.take(files))) return;
    const box = this.box();
    if (!box) return;
    if (!box.value.trim()) this.write(this.w().ask);
    box.focus();
    // Selected, so that the owner's own question takes its place.
    if (box.value === this.w().ask) box.select();
  }

  protected remove(): void {
    this.draft.remove();
    if (this.box()?.value === this.w().ask) this.write('');
    this.box()?.focus();
  }

  /** Text wins: a program that offers both, as a spreadsheet does, means its text. */
  protected paste(event: ClipboardEvent): void {
    if (event.defaultPrevented) return;
    const data = event.clipboardData;
    const pictures = this.pictures(data);
    if (!pictures.length || data?.getData('text/plain') || !this.pastedHere(event.target)) return;
    event.preventDefault();
    void this.take(pictures);
  }

  /** The browser would open a picture dropped beside the chat, and the chat would be gone. */
  protected over(event: DragEvent): void {
    const here = this.isHere(event.target);
    if (!this.handles(event, here)) return;
    event.preventDefault();
    this.dragging.set(here);
    event.dataTransfer!.dropEffect = here ? 'copy' : 'none';
  }

  protected drop(event: DragEvent): void {
    this.dragging.set(false);
    const here = this.isHere(event.target);
    if (!this.handles(event, here)) return;
    event.preventDefault();
    if (!here) return;
    const pictures = this.pictures(event.dataTransfer);
    if (pictures.length) void this.take(pictures);
    else this.draft.problem.set('unreadable');
  }

  /** Files for this chat, or a picture beside it that no drop field and no other chat of the page takes. */
  private handles(event: DragEvent, here: boolean): boolean {
    const at = event.target instanceof Element ? event.target : null;
    if (!event.dataTransfer?.types.includes('Files') || at?.closest('bx-file-drop')) return false;
    if (here) return true;
    // Some browsers do not say what is dragged until it is dropped, and a picture without its extension has no type. A
    // place that takes files itself has taken the event by now.
    const items = [...event.dataTransfer.items];
    const picture = !items.length || items.some((i) => i.kind === 'file' && (!i.type || i.type.startsWith('image/')));
    return picture && !event.defaultPrevented && !at?.closest(CHATS);
  }

  private pictures(data: DataTransfer | null): File[] {
    return [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'));
  }

  private isHere(target: EventTarget | null): boolean {
    return !!this.host.closest(CHATS)?.contains(target as Node | null);
  }

  /** With no field in focus a paste is for the page's own chat, which comes before the floating one. */
  private pastedHere(target: EventTarget | null): boolean {
    return target === document.body ? document.querySelector('nerv-chat-picture') === this.host : this.isHere(target);
  }

  private box(): HTMLInputElement | null {
    return this.host.closest(CHATS)?.querySelector<HTMLInputElement>('.bx-composer-input') ?? null;
  }

  /** As if typed, so that the message box knows it. */
  private write(text: string): void {
    const box = this.box();
    if (!box) return;
    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
