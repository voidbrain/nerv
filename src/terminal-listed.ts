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

/** What the page's list says of one open terminal; `here`: for a page on this Mac (F-174-T73). */
export function listed(
  entry: TerminalView & { ssh?: unknown; status?: { now: AgentStatus }; toType?: unknown; waits?: unknown },
  here: boolean,
  now: number,
  talks?: { view(id: string): TalkView | undefined },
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
    ...(shut && { shut }),
    ...(talk && { talk }),
    ...(unknown && { unknown }),
    ...(otherProtocol && { otherProtocol }),
    ...(unguarded && { unguarded, ...(!here && { elsewhere: true as const }) }),
  };
}
