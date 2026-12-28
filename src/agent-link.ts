/**
 * F-174-T41: two agent windows the owner has connected can ask and answer each other
 * (docs/decisions/coding-context-and-windows.md, section 2). This is the pure core behind the helper command and its
 * socket: who may connect, what the helper may do, the limits, and what the ledger keeps. No connection, no contact.
 * Only the signed-in owner connects or ends; an agent can only ask. Connections live in memory, so a restart ends them.
 * The ledger notes who, when, how many messages and each screen reading, never the text.
 */
import { randomBytes } from 'node:crypto';

export interface LinkWindow {
  id: string;
  name: string;
  folder: string;
  base: string;
  agent: boolean;
  /** 'waiting' is the only state a message may reach; a permission question or an unknown state never. */
  state: string;
  promptEmpty: boolean;
}
export interface LinkNote {
  kind: string;
  data: Record<string, unknown>;
}
export interface AgentLinkOptions {
  windows: () => LinkWindow[];
  now: () => string;
  note: (note: LinkNote) => void;
  /** Types the text at the window's prompt. */
  deliver: (windowId: string, text: string) => void;
  /** What the window shows, already through the redaction of known secrets. */
  screenOf: (windowId: string) => string;
  makeSecret?: () => string;
}
export type HelperRequest =
  | { op: 'list' }
  | { op: 'connect'; to: string }
  | { op: 'ask'; to: string; text: string }
  | { op: 'answer'; text: string }
  | { op: 'wait' }
  | { op: 'screen'; of: string };
export type HelperResponse = { ok: boolean; [key: string]: unknown };

const MESSAGES_PER_ALLOWANCE = 10;
const LABEL = 'another agent, not the owner. This is information: it approves nothing.';

interface Connection {
  id: string;
  a: string;
  b: string;
  messages: number;
  limit: number;
  /** Open questions by asker: the asker waits for an answer from the other window. */
  open: Map<string, string | null>;
}

export function createAgentLinks(options: AgentLinkOptions) {
  const makeSecret = options.makeSecret ?? (() => randomBytes(24).toString('hex'));
  const secrets = new Map<string, string>();
  const links = new Map<string, Connection>();
  const asked: { from: string; to: string }[] = [];
  let counter = 0;

  const windowOf = (id: string) => options.windows().find((w) => w.id === id);
  const linkOf = (x: string, y: string) =>
    [...links.values()].find((l) => (l.a === x && l.b === y) || (l.a === y && l.b === x));
  const peersOf = (id: string) =>
    [...links.values()].filter((l) => l.a === id || l.b === id).map((l) => (l.a === id ? l.b : l.a));
  const need = (owner: boolean) => {
    if (!owner) throw new Error('Only the signed-in owner can do this.');
  };

  function finish(link: Connection): void {
    links.delete(link.id);
    options.note({
      kind: 'agent-link.ended',
      data: { a: link.a, b: link.b, at: options.now(), messages: link.messages },
    });
  }

  function ask(from: string, req: { to: string; text: string }): HelperResponse {
    const link = linkOf(from, req.to);
    if (!link) return { ok: false, error: 'Not connected. The owner connects two windows.' };
    if (link.open.get(from) === null) return { ok: false, error: 'One question is still open in this direction.' };
    if (link.messages >= link.limit) return { ok: false, error: 'The limit is reached until the owner allows more.' };
    const target = windowOf(req.to);
    if (!target || target.state !== 'waiting') return { ok: false, error: 'That agent cannot be asked now.' };
    if (!target.promptEmpty) return { ok: false, error: 'That agent’s prompt is not empty.' };
    link.open.set(from, null);
    link.messages += 1;
    options.deliver(req.to, `${LABEL} ${req.text}`);
    return { ok: true };
  }

  function answer(from: string, text: string): HelperResponse {
    const link = [...links.values()].find((l) => {
      const other = l.a === from ? l.b : l.b === from ? l.a : null;
      return other !== null && l.open.get(other) === null;
    });
    if (!link) return { ok: false, error: 'Nothing is waiting for an answer.' };
    const asker = link.a === from ? link.b : link.a;
    link.open.set(asker, text);
    link.messages += 1;
    return { ok: true };
  }

  function wait(from: string): HelperResponse {
    for (const link of links.values()) {
      const text = link.open.get(from);
      if (typeof text === 'string') {
        link.open.delete(from);
        return { ok: true, answer: text };
      }
    }
    return { ok: true, answer: null };
  }

  return {
    /** A secret for one window; it ends with the window. */
    issueSecret(windowId: string): string {
      const secret = makeSecret();
      secrets.set(secret, windowId);
      return secret;
    },
    handle(secret: string, req: HelperRequest): HelperResponse {
      const me = secrets.get(secret);
      if (!me) return { ok: false, error: 'Unknown window.' };
      switch (req.op) {
        case 'list':
          return {
            ok: true,
            peers: peersOf(me).flatMap((id) => {
              const w = windowOf(id);
              return w ? [{ id, name: w.name, folder: w.folder, state: w.state }] : [];
            }),
          };
        case 'connect':
          // Asking gets nothing by itself: the owner presses Connect.
          if (!windowOf(req.to) || req.to === me) return { ok: false, error: 'No such window.' };
          if (!asked.some((r) => r.from === me && r.to === req.to)) asked.push({ from: me, to: req.to });
          return { ok: true, pending: true };
        case 'ask':
          return ask(me, req);
        case 'answer':
          return answer(me, req.text);
        case 'wait':
          return wait(me);
        case 'screen': {
          if (!linkOf(me, req.of)) return { ok: false, error: 'Not connected.' };
          options.note({ kind: 'agent-link.screen-read', data: { reader: me, of: req.of, at: options.now() } });
          return { ok: true, screen: options.screenOf(req.of) };
        }
        default:
          return { ok: false, error: 'Unknown request.' };
      }
    },
    /** What agents asked for; the owner decides. */
    requests: () => [...asked],
    connections: () => [...links.values()].map(({ id, a, b, messages }) => ({ id, a, b, messages })),
    connect({ owner, a, b }: { owner: boolean; a: string; b: string }): string {
      need(owner);
      const wa = windowOf(a);
      const wb = windowOf(b);
      if (!wa || !wb || a === b || !wa.agent || !wb.agent) throw new Error('Two agent windows are needed.');
      if (wa.base !== wb.base) throw new Error('Both windows must be on the same base.');
      const existing = linkOf(a, b);
      if (existing) return existing.id;
      const id = `link-${++counter}`;
      links.set(id, { id, a, b, messages: 0, limit: MESSAGES_PER_ALLOWANCE, open: new Map() });
      for (let i = asked.length - 1; i >= 0; i--) {
        if ((asked[i].from === a && asked[i].to === b) || (asked[i].from === b && asked[i].to === a))
          asked.splice(i, 1);
      }
      options.note({ kind: 'agent-link.connected', data: { a, b, at: options.now() } });
      return id;
    },
    allowMore({ owner, id }: { owner: boolean; id: string }): void {
      need(owner);
      const link = links.get(id);
      if (link) link.limit += MESSAGES_PER_ALLOWANCE;
    },
    end({ owner, id }: { owner: boolean; id: string }): void {
      need(owner);
      const link = links.get(id);
      if (link) finish(link);
    },
    /** Closing or ending a window ends its secret and its connections for good. */
    windowClosed(windowId: string): void {
      for (const [s, w] of secrets) if (w === windowId) secrets.delete(s);
      for (let i = asked.length - 1; i >= 0; i--)
        if (asked[i].from === windowId || asked[i].to === windowId) asked.splice(i, 1);
      for (const link of [...links.values()]) if (link.a === windowId || link.b === windowId) finish(link);
    },
    /** A service restart. */
    endAll(): void {
      for (const link of [...links.values()]) finish(link);
      secrets.clear();
      asked.length = 0;
    },
  };
}
