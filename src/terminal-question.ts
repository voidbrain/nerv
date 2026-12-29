/**
 * B-647-T05: where a line that the owner sent stands on the screen, from the terminal's escape codes alone; it keeps and
 * reads no words. A shell leaves the line where the cursor was at Return. A program that draws its own field, as Claude
 * Code, goes up first and writes the line above the field: there the mark belongs.
 */
import { isOwnerTyping } from './terminal-paste.ts';

const ESC = 0x1b;
const BEL = 0x07;
const LINE_FEED = 0x0a;
/** After ESC: strings that end with BEL or ESC \ (title, colours, settings). */
const STRINGS = new Set([...']P_^X'].map((c) => c.charCodeAt(0)));
/** Ctrl+C and Ctrl+U empty the line. */
const EMPTIED = /[\x03\x15]$/;
const SHOWN = /[^\x00-\x1f\x7f]/;

/** The first byte that writes a character, or, before the cursor went up, moves to the next line; whether it went up. */
function place(output: Uint8Array, wasUp: boolean): { at?: number; up: boolean } {
  let up = wasUp;
  for (let i = 0; i < output.length; i++) {
    const byte = output[i]!;
    if (byte === LINE_FEED && !up) return { at: i, up };
    if (byte !== ESC) {
      if (byte >= 0x20 && byte !== 0x7f) return { at: i, up };
      continue;
    }
    const kind = output[++i];
    if (kind === 0x5b) {
      do i++;
      while (i < output.length && output[i]! < 0x40);
      up ||= output[i] === 0x41;
    } else if (kind !== undefined && STRINGS.has(kind)) {
      while (i < output.length && output[i] !== BEL && output[i] !== ESC) i++;
      if (output[i] === ESC) i++;
    } else if (kind === 0x28 || kind === 0x29) i++;
  }
  return { up };
}

export class QuestionPlace {
  private text = false;
  private sent = false;
  private up = false;

  /** What the owner typed or pasted here. */
  typed(input: string, pasted = false): void {
    if (!isOwnerTyping(input)) return;
    // An arrow or another key that is a sequence writes nothing.
    if (pasted || (input.charCodeAt(0) !== ESC && SHOWN.test(input))) this.text = true;
    if (pasted) return;
    if (EMPTIED.test(input)) this.text = false;
    if (!input.endsWith('\r') || input.charCodeAt(0) === ESC) return;
    if (this.text) {
      this.sent = true;
      this.up = false;
    }
    this.text = false;
  }

  /** The place in this output before which the line that was sent is marked, once for each; undefined for none. */
  see(output: Uint8Array): number | undefined {
    if (!this.sent) return undefined;
    const { at, up } = place(output, this.up);
    this.up = up;
    if (at === undefined) return undefined;
    this.sent = false;
    return up ? at : 0;
  }
}
