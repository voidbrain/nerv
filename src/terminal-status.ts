/**
 * F-174-T05: what an agent's terminal says about itself, from its output alone, in memory only. An agent's screen moves
 * while it works (a spinner, a clock) and stands still when it waits for its owner, so working is "wrote by itself just
 * now". Its line is the window title it sets. Known limit: an agent that works for longer than this without writing
 * anything shows as waiting.
 */
import { redactOutput } from './coding-job-output.ts';
import type { AgentSays } from './terminal-view.ts';

export const WORKING_MS = 3000;
/** Output this soon after a key or a resize is the answer to it, not work. */
const ECHO_MS = 300;
const MAX_LINE = 120;
/** Longer than any title: what does not end by then is none. */
const MAX_TITLE = 4096;
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const TITLE = new RegExp(`${ESC}\\][02];([^${ESC}${BEL}]*)(?:${BEL}|${ESC}\\\\)`, 'g');

export class AgentStatus {
  private readonly decoder = new TextDecoder();
  private tail = '';
  private line: string | undefined;
  private touchedAt = -Infinity;
  private wroteAt = -Infinity;

  /** The owner typed, or a page changed the size. */
  touched(now: number): void {
    this.touchedAt = now;
  }

  see(output: Uint8Array, now: number): void {
    if (now - this.touchedAt > ECHO_MS) this.wroteAt = now;
    const text = this.tail + this.decoder.decode(output, { stream: true });
    let end = 0;
    for (const title of text.matchAll(TITLE)) {
      this.line = asLine(title[1]!);
      end = title.index + title[0].length;
    }
    const open = text.lastIndexOf(`${ESC}]`);
    this.tail = open >= end && text.length - open <= MAX_TITLE ? text.slice(open) : text.endsWith(ESC) ? ESC : '';
  }

  read(now: number): AgentSays {
    return {
      state: now - this.wroteAt < WORKING_MS ? 'working' : 'waiting',
      ...(this.line && { line: this.line }),
    };
  }
}

/** One line for a page: no control or invisible character, no spinner in front, redacted, cut. */
function asLine(title: string): string | undefined {
  const text = redactOutput(title.replaceAll(/\p{Cc}+/gu, ' ').replaceAll(/\p{Cf}/gu, ''))
    .replace(/^[^\p{L}\p{N}]+\s/u, '')
    .trim();
  return (text.length > MAX_LINE ? `${text.slice(0, MAX_LINE - 1)}…` : text) || undefined;
}
