import type { UpdateEntered } from './update-notes.ts';
import { dataHome } from './config.ts';
import {
  AGENT_JOBS_RUNNING,
  applyService,
  held,
  journal,
  macServiceHost,
  planService,
  serviceReceipt,
  type ServiceHost,
  type ServicePlan,
  type ServiceReceipt,
} from './node-lifecycle-execution.ts';
import { parseUpdateChannel, type UpdateAvailability, type UpdateChannel } from './update-availability.ts';
import type { Drained } from './update-drain.ts';

/** `started`: the update was handed to the updater outside the service (B-108); its result arrives after the restart. */
export type ManualUpdateOutcome = 'completed' | 'refused' | 'uncertain' | 'started';

export interface ManualUpdateResult {
  outcome: ManualUpdateOutcome;
  channel: UpdateChannel;
  revision: string | null;
  planDigest?: string;
  reasons: string[];
  recovery: string[];
  receipt?: ServiceReceipt;
  /** F-179-T01: what entered with a completed update (`nerv update`). */
  entered?: UpdateEntered;
  /** B-555-T02: this update stopped NERV and it was seen stopped at the end. */
  stopped?: true;
  /** B-555-T03: the update's stop did not finish, the manager let NERV go, and one of its processes is still alive. */
  stopAlive?: true;
}

export interface ManualUpdateDeps {
  resolveUpdate: (channel: UpdateChannel, refresh: boolean) => Promise<UpdateAvailability>;
  lifecycleHost?: () => ServiceHost;
  plan?: (host: ServiceHost, action: 'update' | 'stop' | 'start', nextRevision?: string) => Promise<ServicePlan>;
  applyPlan?: (
    host: ServiceHost,
    plan: ServicePlan,
    confirm: string,
    onStep?: (step: string) => void,
    beforeStop?: () => string[],
  ) => Promise<ServiceReceipt>;
  readReceipt?: (host: ServiceHost, digest: string) => ServiceReceipt | { state: 'absent' };
  /**
   * B-108: true when this runs inside the service it would update (dashboard Update now, scheduled apply). The
   * lifecycle refuses to update a running service, so the update is handed to `startUpdater` instead.
   */
  inService?: boolean;
  /** Starts the updater as its own OS job, outside the service's process tree, for this revision. */
  startUpdater?: (input: { channel: UpdateChannel; revision: string }) => Promise<void>;
  /** The outside updater: stop the running service through the lifecycle before planning the update. */
  stopFirst?: boolean;
  /** Bring the target revision into the managed checkout first: the lifecycle admits only a commit it can read. */
  fetchRevision?: (revision: string) => Promise<void>;
  /** F-267-T03: the version people know (`1.N`, as `buildInfo`) of a fetched revision, null when it cannot be counted. */
  releaseOf?: (revision: string) => Promise<string | null>;
  /**
   * F-226: the outside updater drains NERV (no new coding job starts) and waits for the running jobs instead of being
   * refused by them; the drain is kept until the update ends. `stopped` says whether the service is seen stopped.
   */
  drain?: (stopped: () => Promise<boolean>) => Promise<Drained>;
  /** F-174-T72: why the open terminals keep this revision from being installed now, or nothing. */
  terminals?: (revision: string) => Promise<string[]>;
  /** The language of a drain's refusal; English by default. */
  language?: 'en' | 'it';
  /** B-555-T02: why the disk is too full for the update, asked before the stop. */
  shortOfSpace?: () => string | undefined;
}

/** The recovery line of a refusal found only after the stop: the service runs again, but it was stopped. */
export const STOPPED_THEN_STARTED =
  'The service was stopped for the update, then started again on the current revision.';

/** The planner's blocker for a running service: the only one the outside updater resolves itself, by stopping it. */
const STOP_FIRST = 'Stop the selected service and descendants first.';

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function availabilityRefusalReason(availability: UpdateAvailability): string {
  switch (availability.status) {
    case 'up-to-date':
      return 'Already running the latest revision on this channel.';
    case 'ahead':
      return 'Running revision is ahead of the channel; manual update refused.';
    case 'offline':
      return availability.reason
        ? `Update check offline: ${availability.reason}`
        : 'Update check offline; target revision unavailable.';
    default:
      return availability.reason || 'Target update revision is unavailable.';
  }
}

function readStoredReceipt(deps: ManualUpdateDeps, host: ServiceHost, digest: string): ServiceReceipt | undefined {
  try {
    const stored = (deps.readReceipt ?? serviceReceipt)(host, digest);
    return 'digest' in stored ? stored : undefined;
  } catch {
    return undefined;
  }
}

function receiptAbsent(deps: ManualUpdateDeps, host: ServiceHost, digest: string): boolean {
  try {
    return (deps.readReceipt ?? serviceReceipt)(host, digest).state === 'absent';
  } catch {
    return false;
  }
}

const NOTHING_STOPPED = {
  en: {
    already: 'Nothing was stopped: NERV was stopped already.',
    runs: 'Nothing was stopped; NERV keeps running the current revision.',
  },
  it: {
    already: 'Non ho fermato nulla: NERV era già fermo.',
    runs: 'Non ho fermato nulla: NERV continua con la versione di adesso.',
  },
};

/**
 * Execute a manual update through the reviewed service lifecycle update path (`planService` -> `applyService`),
 * surfacing deterministic refusals and ordered recovery steps without mutating unowned or unsafe state.
 */
export async function executeManualUpdate(
  deps: ManualUpdateDeps,
  input: { channel?: string; revision?: string } = {},
): Promise<ManualUpdateResult> {
  // F-226: a drain taken for this update ends with it, whatever the outcome.
  let release: (() => void) | undefined;
  try {
    return await updateOnce(deps, input, (r) => (release = r));
  } finally {
    // A drain left behind holds nothing once this process exits; the update's result must not be lost to it.
    try {
      release?.();
    } catch {
      /* the drain goes stale with this process */
    }
  }
}

async function updateOnce(
  deps: ManualUpdateDeps,
  input: { channel?: string; revision?: string },
  drained: (release: () => void) => void,
): Promise<ManualUpdateResult> {
  const channel = parseUpdateChannel(input.channel);
  if (input.revision !== undefined && !/^[a-f0-9]{40}$/.test(input.revision)) {
    throw new Error('Invalid target revision; expected a 40-character commit SHA.');
  }

  const availability = await deps.resolveUpdate(channel, true);
  const targetRevision =
    input.revision ?? (availability.status === 'update-available' ? availability.availableRevision : null);
  if (!targetRevision) {
    return {
      outcome: 'refused',
      channel,
      revision: null,
      reasons: [availabilityRefusalReason(availability)],
      recovery: ['Run `nerv nodes update-check` or inspect `GET /api/update?refresh=1` once online before retrying.'],
    };
  }

  if (deps.inService) {
    if (!deps.startUpdater)
      return {
        outcome: 'refused',
        channel,
        revision: targetRevision,
        reasons: ['No updater outside the service is available on this platform.'],
        recovery: [`Run \`nerv nodes self-update --revision ${targetRevision}\` from a terminal.`],
      };
    try {
      await deps.startUpdater({ channel, revision: targetRevision });
    } catch (error) {
      return {
        outcome: 'refused',
        channel,
        revision: targetRevision,
        reasons: [`The updater did not start: ${errorMessage(error)}`],
        recovery: [`Run \`nerv nodes self-update --revision ${targetRevision}\` from a terminal.`],
      };
    }
    return {
      outcome: 'started',
      channel,
      revision: targetRevision,
      reasons: [],
      recovery: ['NERV stops, updates and starts again; the result appears once it is back.'],
    };
  }

  let host: ServiceHost;
  try {
    host = (deps.lifecycleHost ?? (() => macServiceHost(dataHome())))();
  } catch (error) {
    return {
      outcome: 'refused',
      channel,
      revision: targetRevision,
      reasons: [errorMessage(error)],
      recovery: [
        `Run the manual update from the supported local macOS user service host (\`nerv nodes lifecycle-inspect --action update --revision ${targetRevision}\`).`,
      ],
    };
  }

  let stoppedHere = false;
  let serviceStopped: (() => void) | undefined;
  let beforeStop: (() => string[]) | undefined;
  if (deps.stopFirst) {
    if (deps.fetchRevision) {
      try {
        await deps.fetchRevision(targetRevision);
      } catch (error) {
        return {
          outcome: 'refused',
          channel,
          revision: targetRevision,
          reasons: [`Fetching ${targetRevision.slice(0, 7)} into the install folder failed: ${errorMessage(error)}`],
          recovery: ['Nothing was stopped. Check the network and the origin remote, then retry.'],
        };
      }
    }
    const terminals = await terminalsRefuse(deps, host, channel, targetRevision);
    if (terminals) return terminals;
    // Refuse before stopping anything when the update would be refused for any other reason than the running service.
    let preview = await (deps.plan ?? planService)(host, 'update', targetRevision);
    // F-226: running coding jobs are waited for, not refused. The drain is taken even when none runs, so none starts
    // between this plan and the stop; any other blocker refuses first, before a wait.
    const jobs = (b: string) => b.startsWith(AGENT_JOBS_RUNNING);
    if (deps.drain && preview.blockers.every((b) => b === STOP_FIRST || jobs(b))) {
      const drain = await deps.drain(() => observedStopped(host));
      if (!drain.ok)
        return {
          outcome: 'refused',
          channel,
          revision: targetRevision,
          reasons: drain.reasons,
          recovery: [
            ...drain.recovery,
            NOTHING_STOPPED[deps.language ?? 'en'][(await observedStopped(host)) ? 'already' : 'runs'],
          ],
        };
      drained(drain.release);
      serviceStopped = drain.stopped;
      beforeStop = drain.beforeStop;
      // F-174-T51: the wait may have been long, and another agent may work by now.
      const late = await terminalsRefuse(deps, host, channel, targetRevision);
      if (late) return late;
      if (preview.blockers.some(jobs)) preview = await (deps.plan ?? planService)(host, 'update', targetRevision);
    }
    const full = deps.shortOfSpace?.();
    const other = [...preview.blockers.filter((b) => b !== STOP_FIRST), ...(full ? [full] : [])];
    if (other.length)
      return {
        outcome: 'refused',
        channel,
        revision: targetRevision,
        planDigest: preview.digest,
        reasons: other,
        recovery: [NOTHING_STOPPED.en[(await observedStopped(host)) ? 'already' : 'runs']],
      };
    if (preview.blockers.length) {
      const stopped = await stopService(deps, host, beforeStop);
      if (typeof stopped === 'object') {
        const unfinished = { channel, revision: targetRevision, ...stopped };
        return stopped.outcome === 'uncertain' ? sayStopped(host, unfinished, true) : unfinished;
      }
      stoppedHere = stopped === 'here';
    }
    try {
      serviceStopped?.();
    } catch {
      /* actions start again when the drain ends */
    }
  }

  const result = await planAndApply(deps, host, channel, targetRevision, stoppedHere);
  // B-555: refused means that nothing was changed, so a service stopped here runs again whatever refused. An uncertain
  // end keeps the lifecycle's claim and is never followed by a start: the owner recovers it.
  if (!stoppedHere || result.outcome === 'completed') return result;
  if (result.outcome === 'refused') return startAgain(deps, host, result);
  return sayStopped(host, result);
}

/** F-174-T72, F-174-T51: the open terminals keep the update from going on. */
async function terminalsRefuse(
  deps: ManualUpdateDeps,
  host: ServiceHost,
  channel: UpdateChannel,
  revision: string,
): Promise<ManualUpdateResult | undefined> {
  const why = (await deps.terminals?.(revision)) ?? [];
  if (!why.length) return undefined;
  return {
    outcome: 'refused',
    channel,
    revision,
    reasons: why.slice(0, 1),
    recovery: [
      ...why.slice(1),
      NOTHING_STOPPED[deps.language ?? 'en'][(await observedStopped(host)) ? 'already' : 'runs'],
    ],
  };
}

/**
 * B-555: an uncertain end of our own stop or update says first that NERV is stopped, when that is seen. When our own
 * stop did not finish and the service manager let NERV go while one of NERV's own processes is still alive, the host
 * reports the runtime as unknown: say that plainly without calling NERV stopped (B-555-T03).
 */
async function sayStopped(host: ServiceHost, result: ManualUpdateResult, stop = false): Promise<ManualUpdateResult> {
  const now = await host.inspect().catch(() => undefined);
  if (now?.registration === 'absent' && now.runtime === 'stopped')
    return { ...result, stopped: true, recovery: ['NERV is stopped: the update did not finish.', ...result.recovery] };
  if (stop && now?.registration === 'absent' && now.runtime === 'unknown' && now.pids.length > 0)
    return {
      ...result,
      stopAlive: true,
      recovery: [
        "NERV may be off: the update's stop did not finish and one of NERV's own processes is still running.",
        ...result.recovery,
      ],
    };
  return result;
}

/** The update of a stopped service. `refused` only when source, data and service are as they were. */
async function planAndApply(
  deps: ManualUpdateDeps,
  host: ServiceHost,
  channel: UpdateChannel,
  targetRevision: string,
  stoppedHere: boolean,
): Promise<ManualUpdateResult> {
  let plan: ServicePlan;
  try {
    plan = await (deps.plan ?? planService)(host, 'update', targetRevision);
  } catch (error) {
    return {
      outcome: 'refused',
      channel,
      revision: targetRevision,
      reasons: [errorMessage(error)],
      recovery: [
        `Inspect service prerequisites and ownership with \`nerv nodes lifecycle-inspect --action update --revision ${targetRevision}\` before retrying.`,
      ],
    };
  }

  if (plan.blockers.length > 0) {
    return {
      outcome: 'refused',
      channel,
      revision: targetRevision,
      planDigest: plan.digest,
      reasons: plan.blockers,
      recovery: [
        'Resolve each listed blocker (or release any held lifecycle operation with `nerv nodes lifecycle-release`), then retry the manual update.',
      ],
    };
  }

  try {
    const receipt = await (deps.applyPlan ?? applyService)(host, plan, plan.digest);
    if (receipt.state === 'refused') {
      const reasons = receipt.rehearsal?.blockers?.length
        ? receipt.rehearsal.blockers
        : [receipt.refusal ?? 'Upgrade rehearsal refused the candidate revision.'];
      return {
        outcome: 'refused',
        channel,
        revision: targetRevision,
        planDigest: plan.digest,
        reasons,
        recovery: [
          receipt.refusal
            ? 'Code and data are as they were. Resolve the reason above, then run nerv update again.'
            : 'Service and data remain unchanged at the previous revision. Resolve the rehearsal blockers before retrying.',
        ],
        receipt,
      };
    }
    if (receipt.state === 'completed') {
      return {
        outcome: 'completed',
        channel,
        revision: targetRevision,
        planDigest: plan.digest,
        reasons: [],
        recovery: [],
        receipt,
      };
    }
    return {
      outcome: 'uncertain',
      channel,
      revision: targetRevision,
      planDigest: plan.digest,
      reasons: [`Lifecycle update ended in state '${receipt.state}'.`],
      recovery: receipt.recovery?.length
        ? receipt.recovery
        : [
            `Inspect the lifecycle journal (\`nerv nodes lifecycle-status --digest ${plan.digest}\`) and follow ordered manual recovery.`,
          ],
      receipt,
    };
  } catch (error) {
    const stored = readStoredReceipt(deps, host, plan.digest);
    // B-555: our own stop is in the journal, so one that holds no receipt for this plan means that the update was refused
    // before it was accepted. Without that stop a journal may not exist yet, which proves nothing.
    if (stoppedHere && !stored && receiptAbsent(deps, host, plan.digest))
      return {
        outcome: 'refused',
        channel,
        revision: targetRevision,
        planDigest: plan.digest,
        reasons: [errorMessage(error)],
        recovery: ['The update did not begin. Run nerv update again.'],
      };
    return {
      outcome: 'uncertain',
      channel,
      revision: targetRevision,
      planDigest: plan.digest,
      reasons: [errorMessage(error)],
      recovery: stored?.recovery?.length
        ? stored.recovery
        : [
            `Inspect the lifecycle journal (\`nerv nodes lifecycle-status --digest ${plan.digest}\`) and follow ordered manual recovery.`,
          ],
      ...(stored ? { receipt: stored } : {}),
    };
  }
}

/** B-108: the outside updater stops the running service through the lifecycle; a refusal or an unfinished stop ends here. */
async function stopService(
  deps: ManualUpdateDeps,
  host: ServiceHost,
  beforeStop: (() => string[]) | undefined,
): Promise<
  Pick<ManualUpdateResult, 'outcome' | 'reasons' | 'recovery' | 'planDigest' | 'receipt'> | 'here' | 'already'
> {
  const now = await host.inspect();
  if (now.registration === 'absent' && now.runtime === 'stopped') return 'already';
  let plan: ServicePlan;
  try {
    plan = await (deps.plan ?? planService)(host, 'stop');
  } catch (error) {
    return {
      outcome: 'refused',
      reasons: [errorMessage(error)],
      recovery: ['Inspect with `nerv nodes lifecycle-inspect --action stop`.'],
    };
  }
  if (plan.blockers.length)
    return {
      outcome: 'refused',
      planDigest: plan.digest,
      reasons: plan.blockers,
      recovery: ['The service was not stopped. If it runs another revision than its checkout, restart it, then retry.'],
    };
  let receipt: ServiceReceipt;
  try {
    receipt = await (deps.applyPlan ?? applyService)(host, plan, plan.digest, undefined, beforeStop);
  } catch (error) {
    // B-270: a failed stop is uncertain; its receipt names the recovery (nerv update --release-stop FENCE).
    const stored = readStoredReceipt(deps, host, plan.digest);
    // B-270-T01: a journal that holds no receipt for this plan means the stop was refused before it was accepted, so
    // nothing was stopped. A journal that cannot be read proves nothing: that stays uncertain.
    if (!stored && receiptAbsent(deps, host, plan.digest))
      return {
        outcome: 'refused',
        planDigest: plan.digest,
        reasons: [errorMessage(error)],
        recovery: ['The service was not stopped and keeps running; run nerv update again.'],
      };
    return {
      outcome: 'uncertain',
      planDigest: plan.digest,
      reasons: [errorMessage(error)],
      recovery: stored?.recovery?.length
        ? stored.recovery
        : [`Inspect the stop with \`nerv nodes lifecycle-status --digest ${plan.digest}\`.`],
      ...(stored ? { receipt: stored } : {}),
    };
  }
  // B-270-T01: a stop refused in its step (a coding-agent job or an action started meanwhile) stopped nothing.
  if (receipt.state === 'refused')
    return {
      outcome: 'refused',
      planDigest: plan.digest,
      receipt,
      reasons: receipt.recovery?.length ? receipt.recovery : ['The stop was refused.'],
      recovery: [
        deps.language === 'it'
          ? `${NOTHING_STOPPED.it.runs} Ripeti nerv update.`
          : 'The service was not stopped and keeps running; run nerv update again.',
      ],
    };
  if (receipt.state !== 'completed')
    return {
      outcome: 'uncertain',
      planDigest: plan.digest,
      receipt,
      reasons: [`Stopping the service ended ${receipt.state}.`],
      recovery: [`Inspect the stop with \`nerv nodes lifecycle-status --digest ${plan.digest}\`.`],
    };
  return 'here';
}

/** B-108, B-555: put the service back after a refusal found only once it was stopped. */
async function startAgain(
  deps: ManualUpdateDeps,
  host: ServiceHost,
  refused: ManualUpdateResult,
): Promise<ManualUpdateResult> {
  let why: string[];
  let recovery: string[] = [];
  let plan: ServicePlan | undefined;
  try {
    plan = await (deps.plan ?? planService)(host, 'start');
    why = plan.blockers;
    if (!why.length) {
      const receipt = await (deps.applyPlan ?? applyService)(host, plan, plan.digest);
      if (receipt.state === 'completed')
        return {
          ...refused,
          recovery: [STOPPED_THEN_STARTED, ...refused.recovery],
        };
      why = [`The start ended ${receipt.state}.`];
      recovery = receipt.recovery ?? [];
    }
  } catch (error) {
    why = [errorMessage(error)];
    recovery = (plan && readStoredReceipt(deps, host, plan.digest)?.recovery) ?? [];
  }
  // A start that failed late may have left NERV running: it is called stopped only when that is observed.
  const stopped = await observedStopped(host);
  const start = 'nerv service start; if it refuses, nerv nodes lifecycle-inspect --action start says why.';
  return {
    ...refused,
    outcome: 'uncertain',
    ...(stopped ? { stopped } : {}),
    reasons: [...refused.reasons, ...why.map((reason) => `NERV did not start again: ${reason}`)],
    recovery: [
      stopped
        ? 'NERV is stopped: the update was refused and changed nothing, but the start after it did not succeed.'
        : 'NERV may be running: the update was refused and changed nothing, but the start after it was not confirmed. Check with nerv service status.',
      ...recovery,
      !claimed(host)
        ? `Start it with ${start}`
        : recovery.length
          ? `An unfinished operation holds the service: release it as above first, then run ${start}`
          : 'Another operation holds the service, or its journal cannot be read: nerv nodes lifecycle-inspect --action start says which.',
    ],
  };
}

/** False also when the service cannot be read: NERV is called stopped only when that is seen. */
async function observedStopped(host: ServiceHost): Promise<boolean> {
  const now = await host.inspect().catch(() => undefined);
  return now?.registration === 'absent' && now.runtime === 'stopped';
}

/** True while an unfinished lifecycle operation holds the service, or when that cannot be read: a start is refused then. */
function claimed(host: ServiceHost): boolean {
  try {
    const db = journal(host.context);
    try {
      return held(db);
    } finally {
      db?.close();
    }
  } catch {
    return true;
  }
}
