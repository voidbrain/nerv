import { processAlive, releaseObservedService } from './node-lifecycle-apply.ts';
import {
  held,
  journal,
  planOf,
  processIdentity,
  stored,
  type ServiceHost,
  type ServiceReceipt,
} from './node-lifecycle-execution.ts';

/**
 * B-270: a stop that ended uncertain or whose handler died holds the lifecycle resource, so every later update and
 * start is refused. `alive` lists what still runs: the handler that ran it, the processes it planned to stop, and the
 * service itself when it is registered or running again. Undefined when no stop holds the resource.
 */
interface UnresolvedStop {
  receipt: ServiceReceipt;
  planned: number[];
  alive: string[];
}

/** The stop that holds the lifecycle resource, and the processes it planned to end; undefined when none does. */
function heldStop(host: ServiceHost): Pick<UnresolvedStop, 'receipt' | 'planned'> | undefined {
  const db = journal(host.context);
  try {
    if (!held(db)) return undefined;
    const owner = db!.prepare('SELECT digest FROM resource WHERE id=1').get()!;
    const receipt = stored(db, String(owner.digest));
    const row = db!.prepare('SELECT plan FROM operations WHERE digest=?').get(String(owner.digest)) as
      { plan: string } | undefined;
    if (!receipt || !row || !['running', 'uncertain'].includes(receipt.state)) return undefined;
    const plan = planOf(JSON.parse(row.plan), host);
    if (plan.action !== 'stop') return undefined;
    return { receipt, planned: receipt.planned?.map((p) => p.pid) ?? plan.before.pids };
  } finally {
    db?.close();
  }
}

/**
 * B-488: the forms of `nerv update` that the startup guard lets through while an operation is held: the plain one and
 * `--release-stop`, which name or release a stop and touch nothing before, only when a stop is what holds it; and
 * `--confirm-running`, which checks the held update itself and starts nothing (B-589).
 */
export function updateResolves(args: readonly string[]): (host: ServiceHost) => boolean {
  if (args[0] === '--confirm-running') return () => true;
  return (host) => (args.length === 0 || args[0] === '--release-stop') && heldStop(host) !== undefined;
}

export async function unresolvedStop(host: ServiceHost): Promise<UnresolvedStop | undefined> {
  const stop = heldStop(host);
  if (!stop) return undefined;
  const { receipt, planned } = stop;
  const now = await host.inspect();
  // B-290-T01: a planned pid whose identity was recorded is alive only while it is still that process; a pid the
  // system gave to another program counts as gone. One recorded without an identity is compared by number.
  const identity = host.identity ?? processIdentity;
  const recorded = new Map((receipt.planned ?? []).map((p) => [p.pid, p.identity]));
  const stillPlanned: number[] = [];
  for (const pid of planned) {
    if (!processAlive(pid)) continue;
    const was = recorded.get(pid);
    const seen = was && (await identity(pid));
    // B-488: one that cannot be read counts as still running, as --confirm-running counts it, unless it ended meanwhile.
    if (seen ? seen === was : processAlive(pid)) stillPlanned.push(pid);
  }
  const alive = [
    ...(processAlive(receipt.pid) ? [`the process that ran the stop (pid ${receipt.pid})`] : []),
    ...stillPlanned.map((pid) => `planned process pid ${pid}`),
    ...(now.registration !== 'absent' || now.runtime !== 'stopped' || now.pids.length
      ? ['the service, registered or running again']
      : []),
  ];
  return { receipt, planned, alive };
}

/** Release the stop the operator named by its fence, after observing again that nothing it planned is alive. */
export async function releaseUnresolvedStop(host: ServiceHost, fence: number): Promise<ServiceReceipt> {
  const stop = await unresolvedStop(host);
  if (!stop || stop.receipt.fence !== fence) throw Error(`No unresolved stop holds fence ${fence}.`);
  if (stop.alive.length) throw Error(`The stop at fence ${fence} still has ${stop.alive.join(', ')}.`);
  const { digest, resource, nonce } = stop.receipt;
  return releaseObservedService(host, stop.receipt, {
    digest,
    resource,
    fence,
    nonce,
    handlerStopped: true,
    descendantsStopped: true,
    operatorConfirmed: true,
    reason: `nerv update --release-stop ${fence}: its handler and the ${stop.planned.length} planned processes were observed stopped`,
  });
}
