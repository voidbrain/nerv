/** F-256-T87: what `nerv chat` sends, and how this computer knows its owner. */
import { createHash } from 'node:crypto';
import { homedir, userInfo } from 'node:os';
import { basename } from 'node:path';
import { signedChat } from './actor.ts';
import { AGENT } from './agent-name.ts';

/** Account names that are plain words, and nobody's name. */
const PLAIN = new Set(['root', 'runner', 'admin', 'user', 'home', 'ubuntu', 'node', 'mac']);

/** The names of the account NERV runs in: the only ones it knows its owner by. */
export function ownerNames(): string[] {
  const names = [basename(homedir())];
  try {
    names.push(userInfo().username);
  } catch {
    // An account with no entry has no other name.
  }
  return names.filter((n) => !PLAIN.has(n.toLowerCase()));
}

/** The message and where it goes: the terminal's conversation for the owner, `as` for an agent. Throws when refused. */
export function chatToSend(
  args: string[],
  env: Record<string, string | undefined>,
): { message: string; to: { conversation: 'cli' } | { as: string } } {
  const signed = signedChat(args, env, ownerNames());
  if (!signed.ok) throw new Error(signed.error);
  return {
    message: signed.message,
    to: signed.actor === 'owner' ? { conversation: 'cli' } : { as: signed.actor },
  };
}

/** A name that does not fit as it is gets a mark made from the whole of it, so that no two agents share one. */
export function agentConversation(name: string): string {
  const plain = name.toLowerCase().replace(/[_.]/g, '-');
  if (plain === name && name.length <= 30) return AGENT + name;
  return `${AGENT}${plain.slice(0, 19)}-${createHash('sha256').update(name).digest('hex').slice(0, 10)}`;
}
