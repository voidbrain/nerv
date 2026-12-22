import type { Actor } from './actor.ts';
/**
 * F-090-T10: a coding job's live output (docs/decisions/coding-jobs.md, Stage 2): read-only, bounded to the newest
 * OUTPUT_BOUND characters, with tokens and secrets redacted before anything is kept. Text is kept by whole lines so a
 * secret split across two chunks is redacted as one; a reader resumes from the offset it last saw (a page reload).
 */

/** F-090-T10: one of the newest coding jobs, as the dashboard lists it. */
export interface CodingJobSummary {
  /** This run's id (a follow-up run has its own). */
  jobId: string;
  /** F-090-T12: the job whose worktree and branch the run uses (the first run's id). */
  worktreeJob: string;
  repoId: string;
  agent: string;
  model: string | null;
  /** F-213-T02: set when the job bills the owner's Console API credit (claude-sdk), not a subscription login. */
  billing?: 'api-credit';
  stepId: string | null;
  started: string;
  /** B-387: `not_started` when the job was refused before its agent ran. */
  state: 'running' | 'completed' | 'failed' | 'cancelled' | 'not_started';
  /** F-173-T04: who acted, from the job record. */
  actor?: Actor;
  /** B-368-T03: an agent outside NERV's runner (`nerv queue N start`): listed read-only, with no output, stop or follow-up. */
  external?: true;
  /** B-368-T04: what an outside agent says it is doing, and its PR, when it named one. */
  what?: string;
  pr?: number;
}

/**
 * B-387-T02: Open the PR and Ask for changes belong to a job that ran and ended; a running job has Stop, and a job
 * refused before its agent ran has no branch to open or change.
 */
export const offersJobActions = (state: CodingJobSummary['state']): boolean =>
  state !== 'running' && state !== 'not_started';

/** The newest output kept per job, in characters. */
export const OUTPUT_BOUND = 64 * 1024;
/** A line with no newline yet is held back up to this long; then all but its end is redacted and kept. */
const PENDING_BOUND = 4096;

/**
 * B-550-T04: a JSON value, `n` backslashes before each of its quotes: 0, or 1, 3 or 7 in JSON that is itself a string,
 * one, two or three deep. A quote within the value has 2n + 1 of them, a backslash within it 2n + 2. It ends at its
 * closing quote, or where the text around it does: at a quote with fewer, or at the end of the line.
 */
const nestedValue = (n: number): RegExp => {
  const own = String.raw`\\{${2 * n + 2}}`;
  return new RegExp(
    String.raw`((?:token|secret|password|passwd|api_?key|key)[a-z_]{0,40}\\{${n}}"\s*:\s*\\{${n}}")(?!\\{${n}}")` +
      String.raw`[^"\\\n]*(?:(?:\\+[^"\\\n]|(?:${own})*\\{${2 * n + 1}}")[^"\\\n]*)*` +
      String.raw`(?:(?:${own})*(\\{${n}}")|\\*(?=["\n]|$))`,
    'gi',
  );
};

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b(Bearer|token|Token)\s+[A-Za-z0-9._~+/=-]{16,}/g,
  // A JSON value to its closing quote, an escaped quote in it included.
  /((?:token|secret|password|passwd|api_?key|key)[a-z_]{0,40}"\s*:\s*")(?!")[^"\\]*(?:\\[^][^"\\]*)*(")/gi,
  ...[0, 1, 3, 7].map(nestedValue),
  // A JSON value, also in JSON that is itself a string (\"token\": \"…\"), and one cut before its closing quote.
  /((?:token|secret|password|passwd|api_?key|key)[a-z_]{0,40}\\*"\s*:\s*\\*")(?!\\*")(?:[^"\\]*(?:\\+[^"\\]+)*(\\*")|[^"\n]+$)/gi,
  /((?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY)[A-Z0-9_]{0,40}\s*[=:]\s*)\S+/g,
  /\b((?:password|passwd|secret|token|api_?key)\s*[=:]\s*)\S+/gi,
  // B-550-T02: the password of a web address (https://user:password@host), which git can print for a remote.
  /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@"'`]*:)[^\s/"'`]+(@)/gi,
];

/** A secret's name up to where its value starts, which may come with the next line. */
const NAME =
  /(?:\bBearer\s|(?:token|secret|password|passwd|api_?key|key)[a-z0-9_]{0,40}\\*"?)\s{0,200}(?:[=:]\s{0,200}(?:\\*"\s{0,200})?)?/gi;
const KEY_LINE = String.raw`-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----`;
const QUOTE = '\\\\*["\'`]';
const GAP = String.raw`(?:\s|\\+[nrt]){0,200}`;
/**
 * B-550-T02: a private key's first line. A quote or bracket right after it is code that names the line, not a key,
 * unless the key goes on as a list of lines ("-----BEGIN PRIVATE KEY-----", "MII…").
 */
const KEY_BEGIN = new RegExp(
  String.raw`${KEY_LINE}(?!\\*["'` + '`' + String.raw`)/\]](?!${GAP},${GAP}${QUOTE}(?:[A-Za-z0-9+/=]{16}|Proc-Type)))`,
);
const KEY_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;
/** A first line up to where the text says which of the two it is. */
const KEY_UNDECIDED = new RegExp(
  String.raw`${KEY_LINE}\\*(?:${QUOTE}${GAP}(?:,${GAP}(?:\\*|${QUOTE}[A-Za-z0-9+/=-]{0,15}))?)?`,
  'g',
);
const KEY_MARKER = /-----(?:BEGIN|END) [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
/** Longer than a key's first or last line and than any name or prefix above: with this much after it, each is seen. */
const HELD_BACK = 512;

/**
 * B-550-T02: where `text` can be let go, at `cut` or before: never within a secret, which neither half would show to
 * be one, and never after a secret's name, or a key's first line, before what follows is seen (B-550-T05). Each
 * pattern reads the text once: this runs on every chunk a job prints.
 */
function safeCut(text: string, cut: number): number {
  let at = cut;
  // One name back is enough: a name before that one is followed by a name, not by its value.
  for (const m of text.matchAll(NAME)) {
    if (m.index >= cut) break;
    if (m.index + m[0].length >= cut) at = m.index;
  }
  const spans: { from: number; to: number }[] = [];
  for (const pattern of [...SECRET_PATTERNS, KEY_MARKER])
    for (const m of text.matchAll(pattern)) spans.push({ from: m.index, to: m.index + m[0].length - 1 });
  for (const m of text.matchAll(KEY_UNDECIDED)) spans.push({ from: m.index, to: m.index + m[0].length });
  // From the last to the first: a step back can only land in one that starts earlier.
  spans.sort((a, b) => b.from - a.from);
  for (const { from, to } of spans) if (from < at && at <= to) at = from;
  return at;
}

/**
 * B-550-T06: a held secret longer than all that is kept: its start and its newest end say as much. A run of backslashes
 * says whether the quote after it ends the value, so none is cut in two: the start's last run goes, and the end's first
 * one stays, a long one shortened by sixteens, which means the same at every depth nestedValue reads.
 */
function shorten(text: string): string {
  let from = text.length - HELD_BACK;
  let to = from;
  while (text[from - 1] === '\\') from--;
  while (text[to] === '\\') to++;
  const run = to > from && text[from] === '\\' ? to - from : 0;
  const kept = run < 32 ? run : 16 + (run % 16);
  return text.slice(0, PENDING_BOUND).replace(/\\+$/, '') + '\\'.repeat(kept) + text.slice(from + run);
}

/** Hides what stands between a private key's first and last line; `inside`: the text starts, or ends, within one. */
function hideKeys(text: string, inside: boolean): { text: string; inside: boolean } {
  let out = '';
  let rest = text;
  for (;;) {
    const m = (inside ? KEY_END : KEY_BEGIN).exec(rest);
    if (!m) return { text: inside ? out : out + rest, inside };
    out += inside ? m[0] : `${rest.slice(0, m.index)}${m[0]}[redacted]`;
    rest = rest.slice(m.index + m[0].length);
    inside = !inside;
  }
}

/** Hides tokens, keys and secret values; everything else of the line stays. */
export const redactOutput = (text: string): string => redactFrom(text, false).text;

/** `redactOutput` for a part of a longer text: `inside` says whether it starts, then ends, within a private key. */
function redactFrom(text: string, inside: boolean): { text: string; inside: boolean } {
  const keys = hideKeys(text, inside);
  let out = keys.text;
  for (const pattern of SECRET_PATTERNS)
    out = out.replace(pattern, (match: string, ...rest: unknown[]) => {
      // B-550: after the groups come the offset and the whole text, which is no group (no pattern here names a group).
      const parts = rest.slice(0, -2).filter((g): g is string => typeof g === 'string');
      if (parts.length >= 2 && match.startsWith(parts[0]!) && match.endsWith(parts[1]!))
        return `${parts[0]}[redacted]${parts[1]}`;
      if (parts.length >= 1 && match.startsWith(parts[0]!) && /^(Bearer|token|Token)$/.test(parts[0]!))
        return `${parts[0]} [redacted]`;
      if (parts.length >= 1 && match.startsWith(parts[0]!)) return `${parts[0]}[redacted]`;
      return '[redacted]';
    });
  return { text: out, inside: keys.inside };
}

export interface OutputRead {
  /** Text after the offset asked for (or from the oldest kept, when that was dropped). */
  text: string;
  /** The offset to resume from. */
  offset: number;
  /** Output older than the offset asked for was dropped by the bound. */
  truncated: boolean;
  /** The job has ended: nothing more will come. */
  done: boolean;
}

export class JobOutput {
  private kept = '';
  /** Offset of the first kept character in the job's whole (redacted) output. */
  private start = 0;
  private pending = '';
  private ended = false;
  /** B-550-T06: a long text held back is read again at a line's end or once it is this long: for every few characters is slow. */
  private readAt = 0;
  /** The output so far ends within a private key. */
  private inKey = false;

  append(chunk: string): void {
    if (this.ended) return;
    this.pending += chunk;
    if (this.pending.length < this.readAt && !chunk.includes('\n')) return;
    let cut = this.pending.lastIndexOf('\n') + 1;
    if (this.pending.length - cut > PENDING_BOUND) cut = this.pending.length - HELD_BACK;
    if (!cut) return;
    cut = safeCut(this.pending, cut);
    this.keep(this.pending.slice(0, cut));
    this.pending = this.pending.slice(cut);
    if (this.pending.length > OUTPUT_BOUND) this.pending = shorten(this.pending);
    this.readAt = this.pending.length > PENDING_BOUND ? this.pending.length + HELD_BACK : 0;
  }

  end(): void {
    if (this.ended) return;
    if (this.pending) this.keep(this.pending);
    this.pending = '';
    this.ended = true;
  }

  read(after: number): OutputRead {
    const offset = this.start + this.kept.length;
    const from = Math.max(after, this.start);
    return {
      text: from >= offset ? '' : this.kept.slice(from - this.start),
      offset,
      truncated: after < this.start,
      done: this.ended,
    };
  }

  private keep(text: string): void {
    const clean = redactFrom(text, this.inKey);
    this.inKey = clean.inside;
    this.kept += clean.text;
    if (this.kept.length > OUTPUT_BOUND) {
      const drop = this.kept.length - OUTPUT_BOUND;
      this.kept = this.kept.slice(drop);
      this.start += drop;
    }
  }
}

/** Server-sent events of the output stream, read from any chunking (the dashboard's side). */
export function readOutputEvents(
  pending: string,
  chunk: string,
): { pending: string; events: { event: string; data: unknown }[] } {
  let rest = pending + chunk;
  const events: { event: string; data: unknown }[] = [];
  let end: number;
  while ((end = rest.indexOf('\n\n')) >= 0) {
    const block = rest.slice(0, end).split('\n');
    rest = rest.slice(end + 2);
    const event = block.find((l) => l.startsWith('event: '))?.slice(7);
    const data = block.find((l) => l.startsWith('data: '))?.slice(6);
    if (!event || data === undefined) continue;
    try {
      events.push({ event, data: JSON.parse(data) });
    } catch {
      /* a malformed event is skipped */
    }
  }
  if (rest.length > OUTPUT_BOUND * 2) throw new Error('Job output event exceeds bound.');
  return { pending: rest, events };
}
