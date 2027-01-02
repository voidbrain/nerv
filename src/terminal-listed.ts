import type { FreshAdvice } from './session-fresh.ts';
import type { AgentStatus } from './terminal-status.ts';
import type { TalkView, TerminalView } from './terminal-view.ts';

/** F-174-T38: why nothing is pasted at an agent's prompt now; undefined when it can be, and for a plain shell. */
export function shutFor(entry: {
  status?: { now: AgentStatus };
  toType?: unknown;
  waits?: unknown;
}): TerminalView['shut'] {
  if (!entry.status) return undefined;
  if (entry.toType || entry.waits || entry.status.now.shellInFront) return 'starting';
  return entry.status.now.asks ? 'asks' : undefined;
}

/** F-256-T49: whether a Claude conversation should start fresh; `finished`: its folder's work is over. */
export type FreshFor = (conversation: string, finished: boolean) => FreshAdvice;

/** The page's list of the open terminals, each Claude one on this Mac with its advice to start fresh. */
export function listedOpen<E extends Parameters<typeof listed>[0] & { open: boolean }>(
  entries: Iterable<E>,
  here: boolean,
  now: number,
  talks: { view(id: string): TalkView | undefined } | undefined,
  fresh: FreshFor | undefined,
  done: ReadonlySet<string> | undefined,
): TerminalView[] {
  return [...entries]
    .filter((e) => e.open)
    .map((e) =>
      listed(
        e,
        here,
        now,
        talks,
        e.agent === 'claude' && e.conversation && !e.host ? fresh?.(e.conversation, !!done?.has(e.folder)) : undefined,
      ),
    );
}

/** What the page's list says of one open terminal; `here`: for a page on this Mac (F-174-T73). */
export function listed(
  entry: TerminalView & { ssh?: unknown; status?: { now: AgentStatus }; toType?: unknown; waits?: unknown },
  here: boolean,
  now: number,
  talks?: { view(id: string): TalkView | undefined },
  fresh?: FreshAdvice,
): TerminalView {
  const { id, folder, within, label, started, agent, conversation, gone, host, unknown, otherProtocol } = entry;
  const { unguarded, status } = entry;
  const talk = talks?.view(id);
  const shut = shutFor(entry);
  return {
    id,
    folder,
    ...(within && { within }),
    label,
    started,
    ...(agent && { agent }),
    ...(conversation && { conversation }),
    ...(gone && { gone }),
    ...(host && { host }),
    ...(!!entry.ssh && { connecting: true as const }),
    ...(status && { says: status.now.read(now) }),
    ...(fresh && { fresh }),
    ...(shut && { shut }),
    ...(talk && { talk }),
    ...(unknown && { unknown }),
    ...(otherProtocol && { otherProtocol }),
    ...(unguarded && { unguarded, ...(!here && { elsewhere: true as const }) }),
  };
}
