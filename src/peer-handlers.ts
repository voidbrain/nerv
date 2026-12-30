import { createHash } from 'node:crypto';
import { bareDecision, keptOf, keptWords, repliedFrom, type AsksKept } from './kept-asks.ts';
import { requestLanguage } from './misato.ts';
import { withoutWords } from './picture-blanks.ts';
import { decisionText } from './telegram.ts';

export interface PeerRelayAoba {
  relayed(from: string, name: string, relay: unknown): Promise<boolean> | boolean;
}

export interface PeerHandlersDeps<TChat extends object, TSortie, TEvent> {
  readonly base: { readonly id: string; readonly name: string };
  getAoba(): PeerRelayAoba | undefined;
  bases(): Promise<readonly { baseId: string; name: string }[]>;
  decide(
    approvalId: string,
    decision: 'approve' | 'reject',
    source: `peer:${string}`,
  ): Promise<{ decision: string; result?: unknown; error?: string }>;
  chat(message: string, conversation: string, about?: string): Promise<TChat>;
  sortie(sortieId: string): Promise<TSortie | null>;
  events(sortieId: string, after: number, limit: number): Promise<TEvent[]>;
  /** F-142-T04: of these requests or cards, those whose words stay here. */
  kept: AsksKept;
}

export interface PeerHandlers<TChat extends object, TSortie, TEvent> {
  onRelay(from: string, relay: unknown): Promise<boolean>;
  onDecide(approvalId: string, decision: 'approve' | 'reject', from: string): Promise<string>;
  onChat(
    from: string,
    message: string,
    conversation?: string,
    about?: string,
  ): Promise<TChat & { base: { id: string; name: string } }>;
  onSortie(from: string, sortieId: string): Promise<{ sortie: TSortie; events: TEvent[] } | null>;
}

/** The conversation a forwarded request has here: one per base and channel, and one per page conversation there. */
function forwardedConversation(from: string, conversation: string | undefined): string {
  const base = `kaji:${from.toLowerCase()}`;
  if (!conversation) return base;
  // A page's own id is too long beside the base's for a conversation's name.
  return `${base}-${conversation.includes(':') ? createHash('sha256').update(conversation).digest('hex').slice(0, 12) : conversation}`;
}

/** Builds the peer-facing Kaji handlers so `serve` only wires dependencies and policy is unit-testable. */
export function createPeerHandlers<TChat extends object, TSortie, TEvent>(
  deps: PeerHandlersDeps<TChat, TSortie, TEvent>,
): PeerHandlers<TChat, TSortie, TEvent> {
  return {
    onRelay: async (from, relay) => {
      const aoba = deps.getAoba();
      if (!aoba) return false;
      const name = (await deps.bases()).find((b) => b.baseId === from)?.name ?? from;
      return aoba.relayed(from, name, relay);
    },
    // B-462: the approval's history names the peer base that relayed the decision, not a chat channel.
    onDecide: async (approvalId, decision, from) =>
      deps
        .decide(approvalId, decision, `peer:${from}`)
        .then(async (done) => decisionText((await keptOf(deps.kept, [approvalId])).length ? bareDecision(done) : done)),
    onChat: async (from, message, conversation, about) => {
      const base = { id: deps.base.id, name: deps.base.name };
      const said = await deps.chat(message, forwardedConversation(from, conversation), about);
      const { sortieId = '', about: read } = said as { sortieId?: string; about?: string[] };
      const kept = await keptOf(deps.kept, repliedFrom({ sortieId, ...(read ? { about: read } : {}) }));
      if (!kept.length) return { ...said, base };
      // The one line that a base gets, for whoever asked there.
      const line = { sortieId, reply: keptWords(requestLanguage(message)).base(kept), steps: [], waiting: [] };
      return { ...(line as unknown as TChat), base };
    },
    onSortie: async (_from, sortieId) => {
      const sortie = await deps.sortie(sortieId);
      if (!sortie) return null;
      const found = { sortie, events: await deps.events(sortieId, 0, 50) };
      return (await keptOf(deps.kept, [sortieId])).length ? (withoutWords(found) as typeof found) : found;
    },
  };
}
