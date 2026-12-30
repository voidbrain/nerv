/**
 * F-174-T02: pasted text as a terminal emulator sends it. A shell or an agent that asked for paste marks (mode 2004)
 * gets the text between them, so a line break in it waits for the owner's Enter instead of running at once.
 */
const ESC = String.fromCharCode(27);
const MODES = new RegExp(`${ESC}(?:\\[\\?([\\d;]*)([hl])|c)`, 'g');
/** Longer than any mode sequence: one that is split over two frames is still seen. */
const TAIL = 64;
/**
 * What the page's emulator (xterm 6.0.0) answers by itself, each in a frame of its own and in no other form: focus, its
 * kind, that it is well, the cursor's place, a mode, a colour, a setting. Anything else is the owner's.
 */
const EMULATOR_ANSWER = new RegExp(
  `^\\x1b(?:${[
    '\\[[IO]',
    '\\[\\?1;2c',
    '\\[>0;276;0c',
    '\\[0n',
    '\\[\\??\\d{1,5};\\d{1,5}R',
    '\\[\\??\\d{1,5};[0-4]\\$y',
    '\\](?:4;\\d{1,3}|1[0-2]);rgb:[0-9a-f]{4}/[0-9a-f]{4}/[0-9a-f]{4}\\x1b\\\\',
    'P(?:0\\$r|1\\$r(?:[01]"q|61;1"p|\\d{1,5};\\d{1,5}r|0m|[1-6] q))\\x1b\\\\',
  ].join('|')})$`,
);

/** Whether text from the terminal emulator is real owner typing rather than empty or an automatic answer. */
export function isOwnerTyping(text: string): boolean {
  return text.length > 0 && !EMULATOR_ANSWER.test(text);
}

/** The modes that give a program a screen of its own, without the lines kept above it. */
const WHOLE_SCREEN = ['47', '1047', '1049'];

export class PasteMode {
  private on = false;
  private alone = false;
  private tail = '';

  /** Reads the terminal's output for the program's wish; the last one stands. */
  see(output: Uint8Array): void {
    let text = this.tail;
    for (const byte of output) text += String.fromCharCode(byte);
    for (const [, modes, set] of text.matchAll(MODES))
      if (modes === undefined) this.on = this.alone = false;
      else {
        const each = modes.split(';');
        if (each.includes('2004')) this.on = set === 'h';
        if (WHOLE_SCREEN.some((mode) => each.includes(mode))) this.alone = set === 'h';
      }
    this.tail = text.slice(-TAIL);
  }

  /** Whether the program reads a line of the owner's now, as a shell does at its prompt. */
  get asked(): boolean {
    return this.on;
  }

  /** B-647-T05: whether the program draws the whole screen itself, so that nothing of it is kept above. */
  get wholeScreen(): boolean {
    return this.alone;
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
