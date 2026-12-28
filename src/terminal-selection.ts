/**
 * F-174-T38: code the owner selected, as context for an agent: file, lines, version and the lines themselves, pasted at
 * the prompt of one agent window (docs/decisions/coding-context-and-windows.md, section 1). Only the owner's press
 * pastes it, and nothing here presses Enter. The ledger keeps the file, the line numbers and the window, never the text.
 */
import { redactOutput } from './coding-job-output.ts';
import type { SelectionRecord } from './terminal-ledger.ts';
import { shutFor } from './terminal-listed.ts';
import type { PasteMode } from './terminal-paste.ts';
import { TerminalRefused } from './terminal-refused.ts';
import type { AgentStatus } from './terminal-status.ts';
import { plainText } from './terminal-talk.ts';
import { selectionFits, type CodeVersion, type SelectedCode } from './terminal-view.ts';

/** Why nothing was pasted, in the page's words for one that asked too late. */
const SHUT = {
  starting: 'The agent is not running in this window yet.',
  asks: 'The agent asks a question. Answer it in its window first.',
};

const ESC = String.fromCharCode(27);
const LONG = 'the selection is long, so the lines are not here: read them in the file';

/** One line for an agent: no line break or control character, and no known secret. */
const words = (text: string): string => redactOutput(plainText(text).replaceAll(/[\n\t]+/g, ' ')).trim();

const version = ({ name, commit, state }: CodeVersion): string =>
  [
    name && words(name),
    commit && `commit ${commit.slice(0, 7)}`,
    state && { disk: 'as on disk', unsaved: 'as in the editor, not saved' }[state],
  ]
    .filter(Boolean)
    .join(', ');

/** What stands before the lines: file and lines, then the version, and in a comparison the side and the other one. */
function place({ file, firstLine, lastLine, version: own, compare }: SelectedCode): string[] {
  const lines = firstLine === lastLine ? `line ${firstLine}` : `lines ${firstLine} to ${lastLine}`;
  return [
    `${words(file)}, ${lines}`,
    ...(compare
      ? [`${compare.side} side: ${version(own)}`, `compared with: ${version(compare.against)}`]
      : [version(own)]),
  ];
}

/** The whole text; without the lines when they are too many, which it says. */
export function selectionText(selection: SelectedCode): string {
  const { text } = selection;
  const lines = text !== undefined && selectionFits(text) ? redactOutput(plainText(text)) : `(${LONG})`;
  return [...place(selection), lines, ''].join('\n');
}

/**
 * What the pty gets: the text between paste marks. A program that asked for no marks would take a line break as Enter,
 * so it gets file, lines and version on one line and no text.
 */
export function selectionPaste(selection: SelectedCode, mode: PasteMode): string {
  return mode.asked ? mode.text(selectionText(selection)) : `${place(selection).join(', ').replaceAll(ESC, '')} `;
}

const isText = (x: unknown, max: number): x is string => typeof x === 'string' && !!x.trim() && x.length <= max;
const isLine = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) > 0;

function readVersion(x: unknown): CodeVersion | undefined {
  const { name, commit, state, ...more } = (x ?? {}) as Record<string, unknown>;
  if (Object.keys(more).length || (name === undefined && commit === undefined && state === undefined)) return undefined;
  if (name !== undefined && !isText(name, 300)) return undefined;
  if (commit !== undefined && !(typeof commit === 'string' && /^[0-9a-f]{7,64}$/.test(commit))) return undefined;
  if (state !== undefined && state !== 'disk' && state !== 'unsaved') return undefined;
  return { ...(name !== undefined && { name }), ...(commit !== undefined && { commit }), ...(state && { state }) };
}

/** What a page sent, or a refusal. */
function readSelection(input: Record<string, unknown>): SelectedCode {
  const { file, firstLine, lastLine, text, from, version: own, compare, ...more } = input;
  const read = readVersion(own);
  const { side, against, ...rest } = (compare ?? {}) as Record<string, unknown>;
  const other = readVersion(against);
  const compared = compare === undefined || ((side === 'left' || side === 'right') && !!other);
  if (
    Object.keys({ ...more, ...rest }).length ||
    !isText(file, 4096) ||
    !isLine(firstLine) ||
    !isLine(lastLine) ||
    lastLine < firstLine ||
    (text !== undefined && typeof text !== 'string') ||
    (from !== 'file' && from !== 'changes' && from !== 'compare') ||
    !read ||
    !compared
  )
    throw new TerminalRefused(400, 'Send the file, its lines and their version.');
  return {
    file,
    firstLine,
    lastLine,
    from,
    version: read,
    ...(text !== undefined && { text }),
    ...(other && { compare: { side: side as 'left' | 'right', against: other } }),
  };
}

interface AgentEntry {
  open: boolean;
  sortieId: string;
  otherProtocol?: true;
  status?: { now: AgentStatus };
}
/** The window as one that can take a paste now, or the refusal. */
export function agentPrompt<T extends AgentEntry>(
  entry: T | undefined,
  rejoining: boolean,
): { entry: T; status: AgentStatus } {
  const status = entry?.status?.now;
  if (!entry?.open || !status || entry.otherProtocol) throw new TerminalRefused(404, 'No such agent window.');
  const shut = rejoining ? 'starting' : shutFor(entry);
  if (shut) throw new TerminalRefused(409, SHUT[shut]);
  return { entry, status };
}

/** What a page sent, once the ledger has it: nothing is pasted that is not written down. */
export async function noted(
  input: Record<string, unknown>,
  by: { window: string; device: string },
  agent: () => { entry: { sortieId: string } },
  record: ((x: SelectionRecord) => Promise<unknown>) | undefined,
): Promise<SelectedCode> {
  const selection = readSelection(input);
  const { sortieId } = agent().entry;
  if (!record) throw new TerminalRefused(503, 'NERV cannot write this down, so nothing was pasted.');
  const { firstLine, lastLine, from } = selection;
  await record({ ...by, sortieId, file: words(selection.file).slice(0, 1000), firstLine, lastLine, from });
  return selection;
}
