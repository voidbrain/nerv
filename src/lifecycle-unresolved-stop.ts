import { processAlive, releaseObservedService } from './node-lifecycle-apply.ts';
import { held, journal, planOf, stored, type ServiceHost, type ServiceReceipt } from './node-lifecycle-execution.ts';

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

export async function unresolvedStop(host: ServiceHost): Promise<UnresolvedStop | undefined> {
  const db = journal(host.context);
  let receipt: ServiceReceipt | undefined, planned: number[];
  try {
    if (!held(db)) return undefined;
    const owner = db!.prepare('SELECT digest FROM resource WHERE id=1').get()!;
    receipt = stored(db, String(owner.digest));
    const row = db!.prepare('SELECT plan FROM operations WHERE digest=?').get(String(owner.digest)) as
      { plan: string } | undefined;
    if (!receipt || !row || !['running', 'uncertain'].includes(receipt.state)) return undefined;
    const plan = planOf(JSON.parse(row.plan), host);
    if (plan.action !== 'stop') return undefined;
    planned = plan.before.pids;
  } finally {
    db?.close();
  }
  const now = await host.inspect();
  const alive = [
    ...(processAlive(receipt.pid) ? [`the process that ran the stop (pid ${receipt.pid})`] : []),
    ...planned.filter(processAlive).map((pid) => `planned process pid ${pid}`),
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
