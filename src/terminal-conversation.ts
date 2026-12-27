/**
 * F-174-T51: which conversation an agent's window had, so that Reopen can continue that one and no other. NERV chooses
 * the ID when it starts the program and keeps only the ID, never the conversation. Each program was tried once in an
 * empty folder on 2026-12-27 (docs/decisions/web-terminals.md, "Continue the conversation"). Codex and agy take no ID at
 * their start and print it only when the owner ends them, so they are not here.
 */
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { TerminalAgent } from './terminal-agents.ts';

interface Conversations {
  create: () => string;
  /** The one form an ID may have: it becomes part of a command. */
  id: RegExp;
  start: string;
  again: string;
  /** What the program writes when it does not find `id`; one without it opens an empty conversation and says nothing. */
  gone?: (id: string) => string;
}

const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

const KINDS: Readonly<Partial<Record<string, Conversations>>> = {
  claude: {
    create: randomUUID,
    id: UUID,
    start: '--session-id',
    again: '--resume',
    gone: (id) => `No conversation found with session ID: ${id}`,
  },
  qwen: {
    create: randomUUID,
    id: UUID,
    start: '--session-id',
    again: '--resume',
    gone: (id) => `No sessions found matching '${id}'`,
  },
  opencode: {
    create: () => `ses_nerv${randomUUID().replaceAll('-', '').slice(-22)}`,
    id: /^ses_[a-z0-9]{26}$/,
    start: '--session',
    again: '--session',
  },
};
const kind = (agent: string): Conversations | undefined => (Object.hasOwn(KINDS, agent) ? KINDS[agent] : undefined);

/** A new ID for a new conversation, or none for an agent that takes none. */
export const conversationOf = (agent: string): string | undefined => kind(agent)?.create();

export const isConversation = (agent: string, id: unknown): id is string =>
  typeof id === 'string' && kind(agent)?.id.test(id) === true;

/** `says`: it tells when a conversation is gone; `silent`: it then opens an empty one; none: it cannot continue. */
export const continues = (agent: string): 'says' | 'silent' | undefined => {
  const k = kind(agent);
  return k && (k.gone ? 'says' : 'silent');
};

/** What is typed into the shell. The ID was checked before; an odd one here is a mistake, and nothing is typed. */
export function agentCommand(agent: TerminalAgent, id?: string, again = false): string {
  if (id === undefined) return agent.line;
  if (!isConversation(agent.id, id)) throw new Error('That is no conversation ID.');
  const k = kind(agent.id)!;
  return `${agent.line} ${again ? k.again : k.start} ${id}`;
}

/** Colours, titles, places of the cursor and frames, and every space: a program breaks its line at the window's width. */
const DRAWN = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]|[\s\u2500-\u259f]/g;

/** The start of such a sequence at the end of a piece of output; the rest comes with the next piece. */
const BEGUN = /\x1b(?:\][^\x07\x1b]*\x1b?|\[[0-?]*[ -/]*|[ -/]*)$/;
const MAX_BEGUN = 4096;

/**
 * Looks in the output, piece by piece, for the program's words that it does not find conversation `id`; true once they
 * are there. It keeps only the end that the words may still begin in. None for a program that says nothing.
 */
export function lookForGone(agent: string, id: string): ((data: Buffer) => boolean) | undefined {
  const gone = kind(agent)?.gone?.(id).replace(/\s/g, '');
  if (gone === undefined) return undefined;
  const decoder = new StringDecoder('utf8');
  let begun = '';
  let end = '';
  return (data) => {
    let piece = begun + decoder.write(data);
    const at = piece.search(BEGUN);
    begun = at >= 0 && piece.length - at <= MAX_BEGUN ? piece.slice(at) : '';
    piece = piece.slice(0, piece.length - begun.length);
    const text = end + piece.replace(DRAWN, '');
    end = text.slice(1 - gone.length);
    return text.includes(gone);
  };
}
