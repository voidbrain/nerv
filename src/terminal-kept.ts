/**
 * What a page sees again when it joins a terminal, in memory only: the last 2 MB of output, kept in runs of the size
 * (columns and rows) the terminal had when each piece was printed.
 */
export const KEEP_BYTES = 2 * 1024 * 1024;

/**
 * The modes a page must have again, by kind: own screen, which mouse events, how they are written, focus events and
 * paste marks. One of a kind replaces the other, and any of them turned off turns its kind off, as in the page's terminal.
 */
const KEPT_MODES = [[47, 1047, 1049], [9, 1000, 1001, 1002, 1003], [1005, 1006, 1015, 1016], [1004], [2004]];

/** The start of a mode code or of a reset, whose rest has not been dropped yet. */
const CUT_CODE = /\x1b(?:\[(?:\?[0-9;]{0,64})?)?$/;

interface Size {
  cols: number;
  rows: number;
}

interface Run {
  size: Size;
  parts: Buffer[];
  bytes: number;
}

export class KeptOutput {
  private readonly kept: Run[] = [];
  private total = 0;
  /** The modes that the dropped output left on, in the order set. */
  private readonly modes = new Set<number>();
  /** The start of a code whose rest is still kept: it goes out before that rest. */
  private cut = '';
  private readonly limit: number;

  constructor(limit = KEEP_BYTES) {
    this.limit = limit;
  }

  /** Appends one piece of output at `size` and trims the oldest bytes above `limit`. */
  add(data: Buffer, size: Size): void {
    if (!data.length || this.limit <= 0) return;
    const at = { cols: size.cols, rows: size.rows };
    const last = this.kept.at(-1);
    if (last && last.size.cols === at.cols && last.size.rows === at.rows) {
      last.parts.push(data);
      last.bytes += data.length;
    } else {
      this.kept.push({ size: at, parts: [data], bytes: data.length });
    }
    this.total += data.length;
    this.trim();
  }

  /** Each run of one size, oldest first, with its bytes joined. */
  runs(): { size: Size; data: Buffer }[] {
    return this.kept.map((run) => {
      if (run.parts.length > 1) run.parts = [Buffer.concat(run.parts)];
      return { size: { cols: run.size.cols, rows: run.size.rows }, data: run.parts[0]! };
    });
  }

  /** Sends kept output to a joining page: with `drawn` sizes when the page knows them, or as one byte frame. */
  send(to: (frame: string | Buffer) => void, drawn: boolean): void {
    if (!this.total) return;
    const runs = this.runs();
    if (!drawn) {
      to(Buffer.concat([this.modeCodes(), this.cutCode(), ...runs.map((r) => r.data)]));
      return;
    }
    if (this.modes.size) to(this.modeCodes());
    for (const [i, run] of runs.entries()) {
      to(JSON.stringify({ drawn: run.size }));
      to(i || !this.cut ? run.data : Buffer.concat([this.cutCode(), run.data]));
    }
    to(JSON.stringify({ drawn: null }));
  }

  private trim(): void {
    const dropped: Buffer[] = [];
    while (this.total > this.limit) {
      const first = this.kept[0]!;
      const over = this.total - this.limit;
      if (first.bytes <= over) {
        this.kept.shift();
        this.total -= first.bytes;
        dropped.push(...first.parts);
        continue;
      }
      let left = over;
      while (left > 0) {
        const head = first.parts[0]!;
        if (head.length <= left) {
          first.parts.shift();
          dropped.push(head);
          left -= head.length;
        } else {
          dropped.push(head.subarray(0, left));
          first.parts[0] = head.subarray(left);
          left = 0;
        }
      }
      first.bytes -= over;
      this.total -= over;
    }
    if (dropped.length) this.noteModes(Buffer.concat(dropped));
  }

  /** Remembers which modes the dropped output left on: codes only, no text. */
  private noteModes(dropped: Buffer): void {
    const text = this.cut + dropped.toString('latin1');
    this.cut = CUT_CODE.exec(text.slice(-80))?.[0] ?? '';
    for (const [, numbers, end] of text.matchAll(/\x1b(?:c|\[\?([0-9;]+)([hl]))/g)) {
      if (!numbers) this.modes.clear();
      for (const n of numbers?.split(';').map(Number) ?? []) {
        for (const other of KEPT_MODES.find((kind) => kind.includes(n)) ?? []) this.modes.delete(other);
        if (end === 'h' && KEPT_MODES.some((kind) => kind.includes(n))) this.modes.add(n);
      }
    }
  }

  private modeCodes(): Buffer {
    return Buffer.from([...this.modes].map((n) => `\x1b[?${n}h`).join(''), 'latin1');
  }

  private cutCode(): Buffer {
    return Buffer.from(this.cut, 'latin1');
  }
}
