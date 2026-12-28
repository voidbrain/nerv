/**
 * F-174-T05: what an agent's terminal says about itself, from its output alone, in memory only. An agent's screen moves
 * while it works (a spinner, a clock), so working is "wrote by itself just now". Silence says only that it is quiet: it
 * may think, run a long command or be done. It waits for its owner when it gives a sign: a bell, a notification or a
 * title that says so. Its line is the window title it sets.
 */
import { redactOutput } from './coding-job-output.ts';
import { PasteMode } from './terminal-paste.ts';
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
/** A sign with these words asks for an answer; one without says that the agent is done and takes the next message. */
const QUESTION = /\b(?:approv|permi|confirm|question|action|attention|answer|reply|wants? to|allow|prompt)/i;
/** Enter sends what stands at the prompt; Ctrl+C and Ctrl+U take it away. */
const GONE = /^[\r\x03\x15]$/;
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
  /** The sign may be a question: its words say so, or it has none. */
  private question = false;
  /** F-174-T38: how many keys the owner typed after the text pasted for them; none stands there when undefined. */
  private after: number | undefined;
  /** Whether the program takes a paste between marks. */
  readonly pastes = new PasteMode();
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
    this.after = undefined;
  }

  get shellInFront(): boolean {
    return this.shell === true;
  }

  /** Whether it may ask its owner a question now, which nothing pasted may answer. */
  get asks(): boolean {
    return this.askedAt !== undefined && this.question;
  }

  /** Text was pasted at its prompt, by the owner's press: what it writes now is the answer to that. */
  pasted(now: number): void {
    this.typedAt = now;
    this.unanswered = true;
    this.after = 0;
  }

  typed(input: Uint8Array, now: number): void {
    this.typedAt = now;
    this.unanswered = true;
    const text = new TextDecoder().decode(input);
    if (!NO_ANSWER.test(text.slice(0, 2))) this.askedAt = undefined;
    if (this.after === undefined || text.startsWith(ESC)) return;
    // Backspace right after the paste takes the paste; one after more typing takes only that.
    if (GONE.test(text) || (text === '\x7f' && !this.after)) this.after = undefined;
    else this.after += text === '\x7f' ? -1 : [...text].length;
  }

  see(output: Uint8Array, now: number): void {
    this.pastes.see(output);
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
    let question = false;
    const rest = text.replaceAll(COMMAND, (_, code: string, value: string) => {
      if (code === '0' || code === '2') {
        this.line = asLine(value);
        if (!SAYS_SO.test(this.line ?? '')) return '';
      } else if (
        code !== '99' &&
        !(code === '777' && value.startsWith('notify;')) &&
        // "9;4;1;40" is a progress report.
        !(code === '9' && !/^\d+(?:;|$)/.test(value))
      )
        return '';
      asks = true;
      question ||= QUESTION.test(value);
      return '';
    });
    const open = OPEN.exec(rest)?.[0] ?? '';
    if (open.length > MAX_TITLE) this.endless = true;
    else this.tail = open;
    // The bell that answers a key is the prompt's: nothing to complete, say.
    const bell = own && rest.includes(BEL);
    if (!asks && !bell) return;
    // One sign can come in pieces, a bell with its words: a question stays one until the owner answers.
    this.question = question || !asks || (this.askedAt !== undefined && this.question);
    this.askedAt = now;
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
    const line = { ...(this.line && { line: this.line }), ...(this.after !== undefined && { pasted: true as const }) };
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
