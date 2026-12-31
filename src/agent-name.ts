/**
 * F-256-T87: the names an agent may not sign with, and the conversation its messages have. Nobody writes in the owner's
 * name, nor in the name of one of NERV's own. Plain TypeScript.
 */
import { ROLES } from './keeper-roles.ts';

/** NERV's own voices that are no role of the table (src/keeper-roles.ts). */
const VOICES = 'nerv magi misato gendo casper balthasar melchior kaji maya hyuga aoba ritsuko naoko fuyutsuki marduk';
const OWNER = ['owner', 'proprietario', 'padrone'];
/** Digits that are read as letters. */
const READS_AS: Record<string, string> = { 0: 'o', 1: 'l', 3: 'e', 4: 'a', 5: 's', 7: 't' };

/** The words of a name as they are read: "Own3r_2" is "owner". */
const wordsOf = (name: string): string[] =>
  name
    .toLowerCase()
    .replace(/[013457]/g, (d) => READS_AS[d]!)
    .replaceAll('vv', 'w')
    .split(/[^a-z]+/)
    .filter(Boolean);

/** Whether an agent may sign with this name. `owners`: how this computer knows its owner. */
export function maySign(name: string, owners: readonly string[] = []): boolean {
  if (!/^[\w.-]{1,40}$/.test(name)) return false;
  const words = wordsOf(name);
  const whole = words.join('');
  if (!whole || OWNER.some((o) => whole.includes(o))) return false;
  if (words.some((w) => VOICES.split(' ').includes(w))) return false;
  if (ROLES.some((r) => [r.id, r.name.en, r.name.it].some((n) => wordsOf(n).join('') === whole))) return false;
  return owners.map(wordsOf).every((own) => {
    const parts = own.filter((w) => w.length > 2);
    return own.join('') !== whole && !parts.some((w) => words.includes(w));
  });
}

/** An agent's messages have a conversation of their own, which no page and no terminal can name. */
const AGENT = 'agent:';
export const agentConversation = (name: string): string =>
  AGENT + name.toLowerCase().replace(/[_.]/g, '-').slice(0, 30);
/** The agent whose conversation this is, or undefined for any other. */
export const agentOf = (conversation: string | undefined): string | undefined =>
  conversation?.startsWith(AGENT) ? conversation.slice(AGENT.length) : undefined;

/** An agent's words as they are kept and shown. */
export const signedText = (name: string, text: string): string =>
  text.startsWith(`[${name}] `) ? text : `[${name}] ${text}`;
