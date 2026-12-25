/**
 * F-174-T05: what an agent's terminal says about itself, from its output alone, in memory only. An agent's screen moves
 * while it works (a spinner, a clock), so working is "wrote by itself just now". Silence says only that it is quiet: it
 * may think, run a long command or be done. It waits for its owner when it gives a sign: a bell, a notification or a
 * title that says so. Its line is the window title it sets.
 */
import { redactOutput } from './coding-job-output.ts';
import type { AgentSays } from './terminal-view.ts';

export const WORKING_MS = 3000;
/** A resize redraws the whole screen for this long, and a key is answered in this time. */
const ECHO_MS = 300;
/** What follows the first piece of a key's answer this closely still belongs to it; all else is the agent's own. */
const PIECE_MS = 50;
const MAX_LINE = 120;
/** Output this soon after a sign belongs to it; what an agent writes later means that it went on. */
const ASK_MS = 1000;
/** Longer than any title: what does not end by then is none. */
const MAX_TITLE = 4096;
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
/** A whole operating system command: its number, its text and its end, which may be a bell that is none. */
const COMMAND = new RegExp(`${ESC}\\](\\d*);?([^${ESC}${BEL}]*)(?:${BEL}|${ESC}\\\\)`, 'g');
/** One that has not ended yet, or the first half of one. */
const OPEN = new RegExp(`${ESC}(?:\\][^${ESC}${BEL}]*${ESC}?)?$`);
const ANSWER = '(?:input|approval|permission|answer|reply)';
/** The whole title, after its own symbol and before a bracket or a dash: a task may be about these words. */
const SAYS_SO = new RegExp(
  `^[\\p{S}\\p{M}\\s]*(?:waiting for (?:you|(?:your )?${ANSWER})|action required|needs? your ${ANSWER})` +
    '(?:[.\u2026!]*$|\\s*[(\\[]|\\s+[-\u2013\u2014])',
  'iu',
);
/** Arrows, and what the emulator reports by itself: the owner has not answered yet. */
const NO_ANSWER = new RegExp(`^${ESC}[\\[\\]OP]`);

export class AgentStatus {
  private readonly decoder = new TextDecoder();
  private tail = '';
  /** Inside a command longer than MAX_TITLE: nothing counts before its end. */
  private endless = false;
  private line: string | undefined;
  private resizedAt = -Infinity;
  private typedAt = -Infinity;
  private answeredAt = -Infinity;
  private unanswered = false;
  /** Whether the shell is in front; undefined until the host says. */
  private shell: boolean | undefined;
  private ended = false;
  private wroteAt = -Infinity;
  private askedAt: number | undefined;
  private readonly opened: number;

  constructor(opened: number) {
    this.opened = opened;
  }

  resized(now: number): void {
    this.resizedAt = now;
  }

  /** Whether the shell or another program has the terminal: the agent has ended when the shell has it back. */
  front(shell: boolean): void {
    this.ended = shell && (this.ended || this.shell === false);
    this.shell = shell;
    if (!this.ended) return;
    this.line = undefined;
    this.askedAt = undefined;
  }

  typed(input: Uint8Array, now: number): void {
    this.typedAt = now;
    this.unanswered = true;
    if (!NO_ANSWER.test(new TextDecoder().decode(input.subarray(0, 2)))) this.askedAt = undefined;
  }

  see(output: Uint8Array, now: number): void {
    const own = !this.answers(now);
    if (own) this.wroteAt = now;
    // Choosing in a menu may redraw more than once.
    const alone = now - Math.max(this.typedAt, this.resizedAt) > ECHO_MS;
    if (alone && this.askedAt !== undefined && now - this.askedAt > ASK_MS) this.askedAt = undefined;
    let text = this.tail + this.decoder.decode(output, { stream: true });
    this.tail = '';
    if (this.endless) {
      const end = text.search(new RegExp(`[${BEL}${ESC}]`));
      if (end < 0) return;
      this.endless = false;
      text = text.slice(end + 1);
    }
    let asks = false;
    const rest = text.replaceAll(COMMAND, (_, code: string, value: string) => {
      if (code === '0' || code === '2') {
        this.line = asLine(value);
        asks ||= SAYS_SO.test(this.line ?? '');
      }
      // "9;4;1;40" is a progress report.
      asks ||=
        code === '99' ||
        (code === '777' && value.startsWith('notify;')) ||
        (code === '9' && !/^\d+(?:;|$)/.test(value));
      return '';
    });
    const open = OPEN.exec(rest)?.[0] ?? '';
    if (open.length > MAX_TITLE) this.endless = true;
    else this.tail = open;
    // The bell that answers a key is the prompt's: nothing to complete, say.
    if (asks || (own && rest.includes(BEL))) this.askedAt = now;
  }

  /** Whether this output answers the owner's last key or a resize. */
  private answers(now: number): boolean {
    if (now - this.resizedAt <= ECHO_MS) return true;
    if (this.unanswered && now - this.typedAt <= ECHO_MS) {
      this.unanswered = false;
      this.answeredAt = now;
    }
    return now - this.answeredAt <= PIECE_MS;
  }

  read(now: number): AgentSays {
    if (this.ended) return { state: 'ended' };
    const line = this.line && { line: this.line };
    if (this.askedAt !== undefined) return { state: 'waiting', ...line };
    if (now - this.wroteAt < WORKING_MS) return { state: 'working', ...line };
    return { state: 'quiet', since: Math.max(this.opened, this.wroteAt), ...line };
  }
}

/** One line for a page: no control or invisible character, no spinner in front, redacted, cut. */
function asLine(title: string): string | undefined {
  const text = redactOutput(title.replaceAll(/\p{Cc}+/gu, ' ').replaceAll(/\p{Cf}/gu, ''))
    .replace(/^[^\p{L}\p{N}]+\s/u, '')
    .trim();
  return (text.length > MAX_LINE ? `${text.slice(0, MAX_LINE - 1)}…` : text) || undefined;
}
