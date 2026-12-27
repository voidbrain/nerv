import type { AgentStatus } from './terminal-status.ts';
import type { TerminalView } from './terminal-view.ts';

/** What the page's list says of one open terminal; `here`: for a page on this Mac (F-174-T73). */
export function listed(
  entry: TerminalView & { ssh?: unknown; status?: { now: AgentStatus } },
  here: boolean,
  now: number,
): TerminalView {
  const { id, folder, within, label, started, agent, conversation, gone, host, unknown, otherProtocol } = entry;
  const { unguarded, status } = entry;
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
    ...(unknown && { unknown }),
    ...(otherProtocol && { otherProtocol }),
    ...(unguarded && { unguarded, ...(!here && { elsewhere: true as const }) }),
  };
}
