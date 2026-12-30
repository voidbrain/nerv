/**
 * What a page sees again when it joins a terminal, in memory only: the last 2 MB of output, kept in runs of the size
 * (columns and rows) the terminal had when each piece was printed.
 */
export const KEEP_BYTES = 2 * 1024 * 1024;

/** Own screen (1049), mouse (1000 to 1006) and paste marks (2004). */
const KEPT_MODES = new Set([1049, 1000, 1001, 1002, 1003, 1004, 1005, 1006, 2004]);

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
  /** Private modes the dropped output turned on (own screen, mouse, paste marks), in the order set. */
  private readonly modes = new Set<number>();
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
      to(Buffer.concat([this.modeCodes(), ...runs.map((r) => r.data)]));
      return;
    }
    if (this.modes.size) to(this.modeCodes());
    for (const run of runs) {
      to(JSON.stringify({ drawn: run.size }));
      to(run.data);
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

  /** Remembers which of the screen, mouse and paste modes the dropped output left on: codes only, no text. */
  private noteModes(dropped: Buffer): void {
    for (const m of dropped.toString('latin1').matchAll(/\x1b\[\?([0-9;]+)([hl])/g)) {
      for (const n of m[1]!.split(';').map(Number)) {
        if (KEPT_MODES.has(n)) {
          if (m[2] === 'h') this.modes.add(n);
          else this.modes.delete(n);
        }
      }
    }
  }

  private modeCodes(): Buffer {
    return Buffer.from([...this.modes].map((n) => `\x1b[?${n}h`).join(''), 'latin1');
  }
}
