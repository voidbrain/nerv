/**
 * F-174-T38: selected code as context for an agent: file, lines, version and the lines themselves, pasted at one
 * terminal session's prompt and never sent. Only the owner's press pastes it; the ledger keeps where, never the text.
 */
import { redactOutput } from './coding-job-output.ts';
import type { PasteMode } from './terminal-paste.ts';

/** Over either bound the lines stay out and the file and lines go alone. */
const MAX_LINES = 400;
const MAX_BYTES = 32 * 1024;

export interface CodeSelection {
  readonly file: string;
  readonly firstLine: number;
  readonly lastLine: number;
  readonly text: string;
  readonly version:
    { readonly kind: 'commit'; readonly branch: string; readonly commit: string } | { readonly kind: 'disk' };
  /** The panel the selection was made in. */
  readonly window: string;
  /** In a comparison: the side selected and what it is compared with. */
  readonly compare?: { readonly side: 'left' | 'right'; readonly against: string };
}

function where(sel: CodeSelection): string {
  const lines = sel.firstLine === sel.lastLine ? `line ${sel.firstLine}` : `lines ${sel.firstLine}-${sel.lastLine}`;
  const version = sel.version.kind === 'disk' ? 'as on disk' : `${sel.version.branch} @ ${sel.version.commit}`;
  const compare = sel.compare ? `, ${sel.compare.side} side, compared with ${sel.compare.against}` : '';
  return `${redactOutput(sel.file)}, ${lines}, ${version}${compare}`;
}

/** The text to paste: where the code is, then the lines (secrets hidden), or the place alone when it is too long. */
export function selectionContext(sel: CodeSelection): { text: string; withText: boolean } {
  const head = where(sel);
  const count = sel.text.split('\n').length;
  if (count > MAX_LINES || Buffer.byteLength(sel.text) > MAX_BYTES)
    return {
      text: `${head} (selection too long: over ${MAX_LINES} lines or ${MAX_BYTES / 1024} KB, text not included)`,
      withText: false,
    };
  return { text: `${head}\n${redactOutput(sel.text)}`, withText: true };
}

/**
 * What to write to the pty: inside paste marks, with no Enter. A program that did not turn the marks on gets the place on
 * one line and no text, so no line of it can run.
 */
export function selectionPaste(sel: CodeSelection, mode: PasteMode): string {
  const { text, withText } = selectionContext(sel);
  if (mode.asked) return mode.text(text);
  return (withText ? where(sel) : text).replaceAll(/[\r\n]+/g, ' ');
}

/** What the ledger keeps: file, line numbers and window, never the text. */
export function selectionLedgerNote(sel: CodeSelection): {
  file: string;
  firstLine: number;
  lastLine: number;
  window: string;
} {
  return { file: sel.file, firstLine: sel.firstLine, lastLine: sel.lastLine, window: sel.window };
}
