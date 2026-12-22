import { randomBytes } from 'node:crypto';
import { KAJI_CLOCK_SKEW_MS } from './kaji-auth.ts';
import { argsHash } from './ledger.ts';

/**
 * F-121-T09: the owner approves a kaji.run card on the main base once, and that approval goes with the action over the
 * Kaji line (inside the authenticated worker session, so the sender is the session's base). The base asked takes it in
 * place of its own card only for these tools, only from a base in its `prints.accept`, only for exactly that base, tool
 * and arguments, once, before it expires. Anything else raises that base's own card as before.
 */
export const PEER_APPROVED_TOOLS: ReadonlySet<string> = new Set(['printer.start', 'printer.resume']);
export const PEER_APPROVAL_MS = 5 * 60_000;
/**
 * What a base says in its Kaji heartbeat when it takes such an approval. The main base sends one only to a base that
 * said so lately: an older base refuses a worker item carrying an unknown field, so it gets the plain request instead.
 */
export const PEER_APPROVAL_FEATURE = 'peer-approval-v1';
export interface PeerApproval {
  /** One use: the base asked records it and refuses it a second time. */
  token: string;
  /** argsHash of the base asked, the tool and its arguments. */
  hash: string;
  /** Epoch milliseconds, on the main base's clock. */
  expires: number;
}
const TOKEN = /^[a-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;

export const peerApprovalHash = (base: string, tool: string, args: Record<string, unknown>): string =>
  argsHash({ base, tool, args });

/** On the main base, when the owner approved kaji.run: the approval it sends with the action, if the tool takes one. */
export function mintPeerApproval(
  base: string,
  tool: string,
  args: Record<string, unknown>,
  now = Date.now(),
): PeerApproval | undefined {
  if (!PEER_APPROVED_TOOLS.has(tool)) return undefined;
  return {
    token: randomBytes(16).toString('hex'),
    hash: peerApprovalHash(base, tool, args),
    expires: now + PEER_APPROVAL_MS,
  };
}

/**
 * On the base asked: why it does not take this approval in place of its own card, or undefined when it does. Its one
 * use is checked by the caller, in the same transaction that records it.
 */
export function peerApprovalRefusal(
  approval: unknown,
  at: {
    self: string;
    sender: string;
    accept: readonly string[];
    tool: string;
    args: Record<string, unknown>;
    now?: number;
  },
): string | undefined {
  const now = at.now ?? Date.now();
  const a = approval as Partial<PeerApproval> | null;
  if (
    !a ||
    typeof a !== 'object' ||
    typeof a.token !== 'string' ||
    !TOKEN.test(a.token) ||
    typeof a.hash !== 'string' ||
    !HASH.test(a.hash) ||
    !Number.isSafeInteger(a.expires)
  )
    return 'malformed';
  if (!PEER_APPROVED_TOOLS.has(at.tool)) return `${at.tool} always asks on this base`;
  if (!at.accept.includes(at.sender)) return `${at.sender} is not in prints.accept`;
  if (a.hash !== peerApprovalHash(at.self, at.tool, at.args)) return 'it names another base, tool or arguments';
  if (a.expires! <= now) return 'expired';
  if (a.expires! > now + PEER_APPROVAL_MS + KAJI_CLOCK_SKEW_MS) return 'its expiry is too far ahead';
  return undefined;
}
