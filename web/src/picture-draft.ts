import { effect, inject, Service, signal } from '@angular/core';
import { base64, fitPicture } from './picture-fit.ts';
import { Session } from './session.ts';

/** The picture the owner chose, not sent yet. */
export interface ChosenPicture {
  name: string;
  blob: Blob;
  /** Where the page shows it from; it ends with the picture. */
  url: string;
  smaller: boolean;
}

/**
 * F-142-T05: the picture that goes with the next message to Misato, the same in every chat of the tab. It stays in the
 * page until Send.
 */
@Service()
export class PictureDraft {
  private readonly session = inject(Session);
  readonly picture = signal<ChosenPicture | null>(null);
  readonly busy = signal(false);
  readonly problem = signal<'unreadable' | 'oneOnly' | null>(null);
  /** Counts what was chosen or removed: only the last one shows. */
  private turn = 0;

  constructor() {
    // Signing out takes it away with what was said.
    effect(() => {
      if (!this.session.token()) this.remove();
    });
  }

  /** Takes the first of these; false when it is no picture the browser can draw. */
  async take(files: readonly File[]): Promise<boolean> {
    const [file, ...more] = files;
    if (!file) return false;
    const turn = ++this.turn;
    this.busy.set(true);
    this.problem.set(null);
    try {
      const fitted = await fitPicture(file);
      if (turn !== this.turn) return false;
      this.put({ ...fitted, name: file.name, url: URL.createObjectURL(fitted.blob) });
      if (more.length) this.problem.set('oneOnly');
      return true;
    } catch {
      if (turn === this.turn) this.problem.set('unreadable');
      return false;
    } finally {
      if (turn === this.turn) this.busy.set(false);
    }
  }

  remove(): void {
    this.turn++;
    this.put(null);
    this.busy.set(false);
    this.problem.set(null);
  }

  /**
   * Sends the chosen picture and answers with its ID, or undefined when there is none. One that does not arrive is
   * chosen again, unless the owner took another meanwhile.
   */
  async send(): Promise<string | undefined> {
    const picture = this.picture();
    if (!picture) return undefined;
    this.picture.set(null);
    this.problem.set(null);
    const turn = ++this.turn;
    try {
      const { id } = (await this.session.request('chat/pictures', {
        method: 'POST',
        body: JSON.stringify({ dataBase64: await base64(picture.blob) }),
      })) as { id: string };
      URL.revokeObjectURL(picture.url);
      return id;
    } catch (e) {
      if (turn === this.turn && this.session.token()) this.picture.set(picture);
      else URL.revokeObjectURL(picture.url);
      throw e;
    }
  }

  private put(next: ChosenPicture | null): void {
    const before = this.picture();
    if (before) URL.revokeObjectURL(before.url);
    this.picture.set(next);
  }
}
