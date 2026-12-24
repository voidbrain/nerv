/**
 * F-174-T02: pasted text as a terminal emulator sends it. A shell or an agent that asked for paste marks (mode 2004)
 * gets the text between them, so a line break in it waits for the owner's Enter instead of running at once.
 */
const ESC = String.fromCharCode(27);
const MODES = new RegExp(`${ESC}(?:\\[\\?([\\d;]*)([hl])|c)`, 'g');
/** Longer than any mode sequence: one that is split over two frames is still seen. */
const TAIL = 64;

export class PasteMode {
  private on = false;
  private tail = '';

  /** Reads the terminal's output for the program's wish; the last one stands. */
  see(output: Uint8Array): void {
    let text = this.tail;
    for (const byte of output) text += String.fromCharCode(byte);
    for (const [, modes, set] of text.matchAll(MODES))
      if (modes === undefined) this.on = false;
      else if (modes.split(';').includes('2004')) this.on = set === 'h';
    this.tail = text.slice(-TAIL);
  }

  /** Whether the program reads a line of the owner's now, as a shell does at its prompt. */
  get asked(): boolean {
    return this.on;
  }

  /** What to send for a paste: Enter as the keyboard sends it, and no escape that could end the marks early. */
  text(pasted: string): string {
    const lines = pasted.replaceAll(/\r?\n/g, '\r');
    return this.on ? `${ESC}[200~${lines.replaceAll(ESC, '')}${ESC}[201~` : lines;
  }

  /**
   * F-174-T04: what to send for a dropped file's quoted path; undefined when the program asked for no marks. Without
   * them its keys act: macOS's bash 3.2, with no language set, takes the bytes of an accent as "expand this line", and a
   * well quoted name ran its command with no Enter.
   */
  path(quoted: string): string | undefined {
    return this.on ? this.text(quoted) : undefined;
  }
}
