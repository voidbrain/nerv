import {
  executeManualUpdate,
  STOPPED_THEN_STARTED,
  type ManualUpdateDeps,
  type ManualUpdateResult,
} from './manual-update.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { shortOfSpace } from './disk-guard.ts';
import {
  applyService,
  command,
  DOCTOR_UNANSWERED,
  journal,
  planService,
  type ServiceHost,
} from './node-lifecycle-execution.ts';
import { SERVICE_STOPPED } from './service.ts';
import type { TerminalAsk } from './terminal-working.ts';
import { terminalsAllow } from './terminal-update.ts';
import { drainingLine, drainingStep, drainLive, type DrainWait } from './update-drain.ts';
import type { UpdateProgress } from './update-progress.ts';
import { markUpdaterStep, settleUpdaterStatus, UPDATE_STEPS, withUpdaterSteps } from './updater-status.ts';
import { confirmedUpdate, confirmRunningUpdate, ConfirmRefused } from './lifecycle-confirm-running.ts';
import { releaseUnresolvedStop, unresolvedStop } from './lifecycle-unresolved-stop.ts';
import { enteredLines, readEntered } from './update-notes.ts';
import {
  checkUpdateAvailability,
  gitTimeoutMessage,
  parseUpdateChannel,
  retryFetchOnce,
  type UpdateAvailability,
  type UpdateGitRunner,
} from './update-availability.ts';

/**
 * F-117-T02: `nerv update [--check]`. It works on the folder the lifecycle host manages (the install folder,
 * `~/.nerv-app`, through `serviceSource`), never on the checkout the command runs from, and updates through the same
 * path as `nodes self-update` (B-108): fetch, preview, refuse before stopping, stop, lifecycle update, restart after a
 * late refusal, result left for the inbox.
 */
export interface NervUpdateDeps {
  host: ServiceHost;
  git: UpdateGitRunner;
  plan?: ManualUpdateDeps['plan'];
  applyPlan?: ManualUpdateDeps['applyPlan'];
  readReceipt?: ManualUpdateDeps['readReceipt'];
  /** Leaves the result for the restarted service to report in the inbox (B-108-T02). */
  writeResult?: (result: ManualUpdateResult) => void;
  channel?: string;
  /** The language of the steps, the outcome and what entered; English by default. */
  language?: 'en' | 'it';
  /** F-226: the update begins (shown on the Health page). */
  onStart?: (run: { channel: string; revision: string }) => void;
  /** F-226: on each poll while the update drains running coding jobs. */
  onDrainWait?: (wait: DrainWait) => void;
  /** F-267: hears each step as it begins and ends. */
  progress?: UpdateProgress;
  /** F-174-T72: asks the owner a question in this terminal; missing where nobody can answer. */
  ask?: TerminalAsk | undefined;
  /** B-555-T02: the free space where the update works; the real one by default. */
  freeGB?: () => number;
}

export interface NervUpdateReport {
  ok: boolean;
  lines: string[];
  result?: ManualUpdateResult;
}

const short = (sha: string | null) => (sha ? sha.slice(0, 7) : 'unknown');
const GIT_TIMEOUT_MS = 120000;

/**
 * Git in a given folder for the update: never prompts for credentials; a timeout or spawn failure is a status 1. A
 * timeout names the command and its budget, and a failed fetch is tried once more (B-140).
 */
export const lifecycleGit: UpdateGitRunner = retryFetchOnce(async (args, cwd) => {
  try {
    const r = await command('git', ['-C', cwd, ...args], undefined, GIT_TIMEOUT_MS, { GIT_TERMINAL_PROMPT: '0' });
    return { status: r.status ?? 1, out: r.out.trim(), err: r.err.trim() };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: 1, out: '', err: /timed out/.test(message) ? gitTimeoutMessage(args, GIT_TIMEOUT_MS) : message };
  }
});

/** The dependencies of the updater outside the service, shared by `nodes self-update` and `nerv update`. */
export function outsideUpdaterDeps(
  deps: Omit<NervUpdateDeps, 'writeResult' | 'channel' | 'onStart' | 'progress'>,
): ManualUpdateDeps {
  const source = deps.host.context.source;
  // The terminals he said yes to: he is not asked about them twice.
  const allowed = new Set<string>();
  return {
    // F-226: wait for running coding jobs, with no new one starting, instead of refusing.
    drain: (stopped, agents) =>
      drainLive(deps.host.context.home, 'update', {
        stopped,
        agents,
        ...(deps.language ? { language: deps.language } : {}),
        ...(deps.onDrainWait ? { onWait: deps.onDrainWait } : {}),
      }),
    ...(deps.language ? { language: deps.language } : {}),
    resolveUpdate: (channel, refresh) =>
      checkUpdateAvailability({ source, channel, offline: !refresh, runningRevision: null, git: deps.git }),
    lifecycleHost: () => deps.host,
    stopFirst: true,
    shortOfSpace: () => shortOfSpace(deps.host.context.home, source, deps.freeGB),
    terminals: (revision, signal) =>
      terminalsAllow(
        {
          home: deps.host.context.home,
          source,
          git: deps.git,
          language: deps.language ?? 'en',
          ask: deps.ask,
          allowed,
        },
        revision,
        signal,
      ),
    // The lifecycle admits only a commit the install folder can read.
    fetchRevision: async (revision) => {
      const r = await deps.git(['fetch', '--no-tags', 'origin', revision], source);
      if (r.status !== 0) throw Error((r.err || r.out).trim() || 'git fetch failed');
    },
    releaseOf: async (revision) => {
      const shallow = await deps.git(['rev-parse', '--is-shallow-repository'], source);
      if (shallow.status !== 0 || shallow.out.trim() !== 'false') return null;
      const count = await deps.git(['rev-list', '--first-parent', '--count', revision], source);
      return count.status === 0 && /^[1-9]\d*$/.test(count.out.trim()) ? `1.${count.out.trim()}` : null;
    },
    ...(deps.plan ? { plan: deps.plan } : {}),
    ...(deps.applyPlan ? { applyPlan: deps.applyPlan } : {}),
    ...(deps.readReceipt ? { readReceipt: deps.readReceipt } : {}),
  };
}

interface UpdateStatus {
  availability: UpdateAvailability;
  /** Commits origin/main has that the install folder does not; null when they could not be counted. */
  behind: number | null;
  reason?: string;
}

/** Compare the install folder with origin/main. Downloads the missing commits to count them; moves no ref. */
async function updateStatus(deps: NervUpdateDeps): Promise<UpdateStatus> {
  const source = deps.host.context.source;
  const channel = parseUpdateChannel(deps.channel);
  const availability = await checkUpdateAvailability({ source, channel, runningRevision: null, git: deps.git });
  if (availability.status !== 'update-available') return { availability, behind: null };
  const target = availability.availableRevision!;
  const fetched = await deps.git(['fetch', '--no-tags', '--no-write-fetch-head', 'origin', target], source);
  if (fetched.status !== 0)
    return { availability, behind: null, reason: (fetched.err || fetched.out).trim() || 'git fetch failed' };
  const count = await deps.git(['rev-list', '--count', `${availability.installedRevision}..${target}`], source);
  const behind = count.status === 0 && /^\d+$/.test(count.out.trim()) ? Number(count.out.trim()) : null;
  return { availability, behind, ...(behind === null ? { reason: count.err || 'commits could not be counted' } : {}) };
}

function statusLines(source: string, s: UpdateStatus): string[] {
  const a = s.availability;
  const lines = [`Install folder: ${source}`];
  if (a.status === 'up-to-date') lines.push(`Up to date with origin/${a.channel} at ${short(a.installedRevision)}.`);
  else if (a.status === 'ahead' || s.behind === 0)
    lines.push(`${short(a.installedRevision)} already contains origin/${a.channel} (${short(a.availableRevision)}).`);
  else if (a.status === 'update-available')
    lines.push(
      s.behind === null
        ? `${short(a.installedRevision)} is behind origin/${a.channel} (${short(a.availableRevision)}); the commits could not be counted: ${s.reason}`
        : `${short(a.installedRevision)} is behind origin/${a.channel} by ${s.behind} commit${s.behind === 1 ? '' : 's'} (${short(a.availableRevision)}).`,
    );
  else lines.push(`Could not compare with origin/${a.channel}: ${a.reason ?? a.status}`);
  return lines;
}

const WORDS = {
  en: {
    updated: (from: string, to: string) => `NERV is updated: ${from} → ${to}.`,
    completed: (rev: string, source: string) =>
      `Outcome: completed. NERV was stopped, updated, started and verified at ${rev} from ${source}.`,
    outcome: 'Outcome',
    outcomes: { refused: 'refused', uncertain: 'uncertain', started: 'started' },
    why: 'Why:',
    next: 'Next:',
    slow: "Nothing changed: NERV's health check gave no good answer in time. Try again in a minute with nerv update.",
  },
  it: {
    updated: (from: string, to: string) => `NERV è aggiornato: ${from} → ${to}.`,
    completed: (rev: string, source: string) =>
      `Esito: completato. NERV è stato fermato, aggiornato, riavviato e verificato alla versione ${rev} in ${source}.`,
    outcome: 'Esito',
    outcomes: { refused: 'rifiutato', uncertain: 'incerto', started: 'avviato' },
    why: 'Perché:',
    next: 'Cosa fare:',
    slow: 'Non è cambiato niente: il controllo di salute di NERV non ha risposto bene in tempo. Riprova tra un minuto con nerv update.',
  },
} as const;

function outcomeLines(source: string, from: string | null, r: ManualUpdateResult, language: 'en' | 'it'): string[] {
  const w = WORDS[language];
  if (r.outcome === 'completed')
    return [w.completed(short(r.revision), source), w.updated(short(from), short(r.revision))];
  return [
    `${w.outcome}: ${w.outcomes[r.outcome]}.`,
    ...(r.reasons.length ? [w.why, ...r.reasons.map((x) => `  - ${x}`)] : []),
    ...(r.recovery.length ? [w.next, ...r.recovery.map((x) => `  - ${x}`)] : []),
  ];
}

/** Refused because the health check was slow, with the service never stopped: said first, in plain words. */
const slowHealth = (r: ManualUpdateResult) =>
  r.outcome === 'refused' &&
  r.reasons.some((x) => x.endsWith(DOCTOR_UNANSWERED)) &&
  !r.recovery.includes(STOPPED_THEN_STARTED);

/**
 * B-270: a failed stop fences every later update. `nerv update` names it; once nothing it planned is alive it offers
 * `--release-stop FENCE`, and only that exact fence, typed by the operator, releases it before the update goes on.
 */
async function releaseStopLines(
  host: ServiceHost,
  releaseStop: number | undefined,
): Promise<{ stop: string[] } | { released: string[] }> {
  const stop = await unresolvedStop(host);
  if (!stop)
    return releaseStop === undefined
      ? { released: [] }
      : { stop: [`No unresolved stop holds fence ${releaseStop}; nothing was changed.`] };
  const fence = stop.receipt.fence;
  const head = `A stop of the service did not finish (fence ${fence}, ${stop.receipt.steps.at(-1) ?? 'accepted'}), so updates and starts are refused.`;
  if (stop.alive.length)
    return {
      stop: [
        head,
        `Still alive: ${stop.alive.join(', ')}. Wait for them to exit or stop them, then run nerv update again.`,
      ],
    };
  if (releaseStop !== fence)
    return {
      stop: [head, `Nothing it planned is alive. Run nerv update --release-stop ${fence} to release it and update.`],
    };
  await releaseUnresolvedStop(host, fence);
  return {
    released: [`Released the stop at fence ${fence}: its handler and planned processes were observed stopped.`],
  };
}

/**
 * F-117-T03 review: a service the owner stopped stays stopped: `nerv service stop` leaves a marker in the data home,
 * and a lifecycle stop (completed or released) that is the last lifecycle operation counts the same. Only a service
 * meant to run (its last operation an install, start or update, or none recorded) is started again.
 */
function stoppedOnPurpose(host: ServiceHost): boolean {
  if (existsSync(join(host.context.home, SERVICE_STOPPED))) return true;
  let db;
  try {
    db = journal(host.context);
    const last = db
      ?.prepare(
        "SELECT json_extract(plan,'$.action') AS action FROM operations ORDER BY json_extract(receipt,'$.fence') DESC LIMIT 1",
      )
      .get() as { action?: string } | undefined;
    return last?.action === 'stop';
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
/** F-117-T03: start a defined but unloaded service through the lifecycle; undefined when there is nothing to repair. */
async function repairUnloaded(deps: NervUpdateDeps): Promise<{ ok: boolean; lines: string[] } | undefined> {
  const now = await deps.host.inspect();
  if (now.definition !== 'owned' || now.registration !== 'absent' || now.runtime !== 'stopped') return undefined;
  if (stoppedOnPurpose(deps.host))
    return {
      ok: true,
      lines: ['The service is stopped on purpose (its last stop); start it with nerv service start when you want it.'],
    };
  const plan = await (deps.plan ?? planService)(deps.host, 'start');
  if (plan.blockers.length)
    return {
      ok: false,
      lines: ['The service is defined but not loaded, and it cannot start:', ...plan.blockers.map((b) => `  - ${b}`)],
    };
  deps.progress?.step(UPDATE_STEPS[deps.language ?? 'en'].start);
  const receipt = await (deps.applyPlan ?? applyService)(deps.host, plan, plan.digest);
  if (receipt.state !== 'completed')
    return {
      ok: false,
      lines: [
        `The service is defined but not loaded; starting it ended ${receipt.state}.`,
        ...(receipt.recovery ?? []).map((x) => `  - ${x}`),
      ],
    };
  return {
    ok: true,
    lines: [
      ...(receipt.warnings?.length
        ? receipt.warnings
        : now.stale
          ? ["dist/web was built for another commit than the install folder's; rebuilt it."]
          : []),
      'The service was defined but not loaded; started it and checked its health.',
    ],
  };
}

const CONFIRM_NEXT: Record<ConfirmRefused['next'], string> = {
  again: 'Nothing was changed. Try again in a few minutes with the same command; NERV can keep running.',
  repair: 'Nothing was changed. NERV runs: put that back as it was, then run the same command again.',
  steps: 'Nothing was changed. The update is not healthy: go on with the next steps it printed.',
  fence: 'Nothing was changed. Use the number in the first step the uncertain update printed.',
  manual:
    'Nothing was changed. Follow the other steps the update printed: stop the service and use nerv nodes lifecycle-release or nerv nodes lifecycle-recover.',
};
/** B-589-T02: `--confirm-running FENCE` closes an uncertain update of a healthy NERV; it updates and restarts nothing. */
async function confirmRunning(host: ServiceHost, fence: number): Promise<NervUpdateReport> {
  try {
    const already = confirmedUpdate(host, fence);
    const { confirmed } = already ?? (await confirmRunningUpdate(host, fence));
    const lines = [
      already
        ? `The update at fence ${fence} is already closed: you confirmed it at ${confirmed!.at}.`
        : `The update at fence ${fence} is closed: NERV runs ${short(confirmed!.health.commit)} and passed its health check. NERV was not stopped.`,
      ...(!already && confirmed!.changed
        ? [`Changed since the update began, and accepted: ${confirmed!.changed.join(', ')}.`]
        : []),
    ];
    try {
      const until = settleUpdaterStatus(host.context.home, confirmed!.health.commit!, confirmed!.at);
      if (until)
        lines.push(
          `The dashboard still shows this update as running; run the same command again after ${until} to clear it.`,
        );
    } catch (error) {
      lines.push(
        `The dashboard still shows the old outcome (${error instanceof Error ? error.message : String(error)}); run the same command again to clear it.`,
      );
    }
    return { ok: true, lines };
  } catch (error) {
    return {
      ok: false,
      lines: [
        error instanceof Error ? error.message : String(error),
        CONFIRM_NEXT[error instanceof ConfirmRefused ? error.next : 'again'],
      ],
    };
  }
}

/** `nerv update --check` reports and changes nothing; `nerv update` updates a behind base to origin/main. */
export async function nervUpdate(
  deps: NervUpdateDeps,
  options: { check: boolean; releaseStop?: number; confirmRunning?: number },
): Promise<NervUpdateReport> {
  const source = deps.host.context.source;
  const language = deps.language ?? 'en';
  if (options.confirmRunning !== undefined) {
    deps.progress?.step(UPDATE_STEPS[language].verify);
    return confirmRunning(deps.host, options.confirmRunning);
  }
  deps.progress?.step(UPDATE_STEPS[language].check);
  const held = options.check ? { released: [] } : await releaseStopLines(deps.host, options.releaseStop);
  if ('stop' in held) return { ok: false, lines: held.stop };
  const status = await updateStatus(deps);
  const lines = [...held.released, ...statusLines(source, status)];
  const behind = status.availability.status === 'update-available' && status.behind !== 0;
  // F-117-T03: an up-to-date base whose service is defined but not loaded is started (a stale build rebuilt first).
  if (!options.check && !behind && status.availability.status === 'up-to-date') {
    const repaired = await repairUnloaded(deps);
    if (repaired) return { ok: repaired.ok, lines: [...lines, ...repaired.lines] };
  }
  if (held.released.length && !behind) lines.push('The service stays stopped: start it with nerv service start.');
  if (options.check || !behind)
    return { ok: status.availability.status === 'up-to-date' || (behind ? status.behind !== null : true), lines };
  const target = status.availability.availableRevision!;
  deps.onStart?.({ channel: status.availability.channel, revision: target });
  const home = deps.host.context.home;
  const updater = outsideUpdaterDeps({
    ...deps,
    onDrainWait: (wait) => {
      markUpdaterStep(home, drainingLine(wait, 'update', language));
      const { text, hint } = drainingStep(wait, language);
      deps.progress?.step(text, hint);
      deps.onDrainWait?.(wait);
    },
  });
  const result = await executeManualUpdate(withUpdaterSteps(home, updater, language, deps.progress), {
    revision: target,
    channel: status.availability.channel,
  });
  // F-179-T01: what entered, from the installed commit to the new one, printed and left with the result.
  if (result.outcome === 'completed' && status.availability.installedRevision)
    result.entered = await readEntered(deps.git, source, status.availability.installedRevision, target);
  deps.writeResult?.(result);
  return {
    ok: result.outcome === 'completed',
    lines: [
      ...(slowHealth(result) && !held.released.length ? [WORDS[language].slow] : []),
      ...lines,
      ...(result.entered ? enteredLines(result.entered, language) : []),
      ...outcomeLines(source, status.availability.installedRevision, result, language),
    ],
    result,
  };
}
