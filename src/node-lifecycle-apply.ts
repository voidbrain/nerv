import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { databasePath } from './config.ts';
import { canonical, ROOT_KEY_FILE } from './kaji.ts';
import { syncLauncher, WINDOWS_TASK, windowsLauncher } from './service.ts';
import { lifecycleRecovery } from './node-lifecycle.ts';

import {
  agentJobsRunning,
  area,
  blockers,
  command,
  CommandTimedOut,
  CommandUnfinished,
  definition,
  exclusive,
  expectedDefinition,
  FINAL_CHECK,
  fileHash,
  handler,
  hash,
  held,
  hostKind,
  journal,
  changedNothing,
  journalTransaction,
  object,
  planOf,
  platformOf,
  present,
  handlerIdentity,
  processIdentity,
  resource,
  safe,
  seconds,
  stored,
  syncDirectory,
  waitFor,
  windowsLauncherPath,
  type ServiceContext,
  type ServiceHealthCheck,
  type ServiceHost,
  type ServiceObservation,
  type ServicePlan,
  type ServiceReceipt,
  liveDatabase,
  withDefinitionNode,
} from './node-lifecycle-execution.ts';

const inspectHint = (p: ServicePlan): string =>
  p.kind === 'windows-service'
    ? `Inspect and stop the Windows Task Scheduler task before anything else (schtasks /Query /TN "${WINDOWS_TASK}" /V /FO LIST; schtasks /End /TN "${WINDOWS_TASK}"), and confirm no descendant process remains.`
    : p.kind === 'linux-service'
      ? 'Inspect and stop the user service before anything else (systemctl --user status nerv.service; systemctl --user disable --now nerv.service), and confirm no descendant process remains.'
      : `Inspect and stop the service before anything else (launchctl print gui/${p.context.uid}/io.nerv.agent; launchctl bootout gui/${p.context.uid}/io.nerv.agent), and confirm no descendant process remains.`;
/** B-367-T01: the fresh start plan, run with the service definition's Node (the plan's), as the exact command. */
const freshStart = (p: ServicePlan) =>
  `Inspect and apply a fresh start plan with the service's Node: ${withDefinitionNode(p.context.node, p.context.source, ['nodes', 'lifecycle-inspect', '--action', 'start', '--out', 'PLAN.json'])}, then nodes lifecycle-apply.`;
const manualRecoverySteps = (p: ServicePlan, forwardOnly = false): string[] =>
  p.action === 'update'
    ? forwardOnly
      ? [
          inspectHint(p),
          'Never start the previous revision on forward-migrated data; recovery never runs automatically.',
          'If dependencies failed or node_modules is missing, run npm ci --ignore-scripts in the checkout as it is so the CLI can load; do not start the service from it.',
          `Check out the previous revision (${p.before.revision}) by hand and run npm ci --ignore-scripts && npm run build (do not start the service yet).`,
          `Restore the verified operation backup and release the held operation with nodes lifecycle-recover --receipt FILE --evidence FILE --confirm-backup-restore ${p.digest} (refused while the service or any descendant remains).`,
          freshStart(p),
        ]
      : [
          inspectHint(p),
          'If dependencies failed or node_modules is missing, run npm ci --ignore-scripts in the checkout as it is so the CLI can load; do not start the service from it.',
          'Release the held operation with nodes lifecycle-release --receipt FILE --evidence FILE (refused while the service or any descendant remains).',
          `Check out the previous revision (${p.before.revision}) by hand and run npm ci --ignore-scripts && npm run build.`,
          freshStart(p),
        ]
    : [
        inspectHint(p),
        'Release the held operation with nodes lifecycle-release --receipt FILE --evidence FILE (refused while the service or any descendant remains).',
        'Inspect and apply a fresh plan after resolving the reported failure.',
      ];

/** B-589-T02: an update that ended at its last check may have left a healthy NERV: named before any step that stops it. */
const confirmRunningStep = (fence: number): string =>
  `First, if NERV may be running, run nerv update --confirm-running ${fence}: it checks NERV again without stopping it and closes this update when NERV is healthy on the new version. Go on with the next steps only if it says so; when it says to try again, NERV can keep running.`;

/** B-270: a failed stop names the one command that checks nothing it planned is alive and releases it. */
const stopRecoverySteps = (p: ServicePlan, fence: number): string[] => [
  `When none of the processes this stop planned is alive (pid ${p.before.pids.join(', ') || 'none'}), run nerv update --release-stop ${fence}: it checks them and the stopped service, releases this stop and updates NERV if origin/main is ahead.`,
  'Or release it by hand with nodes lifecycle-release --receipt FILE --evidence FILE (refused while the service or any descendant remains).',
];

/** False only when no process has this pid; a pid the handler may not signal still counts as alive. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ESRCH') return false;
    if (e instanceof Error && 'code' in e && e.code === 'EPERM') return true;
    throw e;
  }
}

/** B-270-T01: a process's group as `ps` prints it; undefined when it cannot be read. */
async function processGroup(pid: number): Promise<number | undefined> {
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  const r = await command('ps', ['-p', String(pid), '-o', 'pgid=']);
  const group = Number(r.out.trim());
  return r.status === 0 && Number.isSafeInteger(group) && group > 0 ? group : undefined;
}

/**
 * B-270: after the service left its manager, its planned descendants get a bounded time to exit on their own, then
 * SIGTERM, then SIGKILL. B-270-T01: a signal reaches only the service's own processes, those in the process group the
 * service leads (launchd and systemd start it as a group leader), never a detached EVA job tree or a foreground root's
 * children; and only while the pid's identity (start time and arguments) and group are the ones recorded before the
 * stop, checked immediately before each signal. A pid recorded without an identity is never signalled. Returns the
 * planned pids still alive.
 */
const SETTLE: { signal?: NodeJS.Signals; ms: number }[] = [
  { ms: 3000 },
  { signal: 'SIGTERM', ms: 3000 },
  { signal: 'SIGKILL', ms: 1000 },
];
async function settleDescendants(
  recorded: Map<number, string | undefined>,
  identity: (pid: number) => Promise<string | undefined>,
  own: (pid: number) => Promise<boolean>,
): Promise<number[]> {
  const left = () => [...recorded.keys()].filter(processAlive);
  for (const { signal, ms } of SETTLE) {
    if (signal)
      for (const pid of left()) {
        const known = recorded.get(pid);
        if (!known || !(await own(pid)) || (await identity(pid)) !== known) continue;
        try {
          process.kill(pid, signal);
        } catch (e) {
          // Gone, or not ours to signal (EPERM): it stays planned, and the stop reports it if it is still alive.
          if (!(e instanceof Error) || !('code' in e) || (e.code !== 'ESRCH' && e.code !== 'EPERM')) throw e;
        }
      }
    for (const until = Date.now() + ms; left().length && Date.now() < until;)
      await new Promise((done) => setTimeout(done, 100));
    if (!left().length) return [];
  }
  return left();
}

const BACKUP_EXTRA_FILES = [
  'config.json',
  'token',
  'base-key',
  'base.pub',
  ROOT_KEY_FILE,
  'anthropic-key',
  'telegram-token',
] as const;

export function verifyUpdateBackup(
  c: ServiceContext,
  digest: string,
  expectedSchema: number,
  expectedDigest?: string,
): { dir: string; databaseFile: string; databaseDigest: string; files: Record<string, string> } {
  const dir = join(area(c), 'backups', digest),
    manifestPath = join(dir, 'manifest.json'),
    databaseFile = join(dir, 'database.sqlite');
  if (!present(dir) || !present(manifestPath) || !present(databaseFile))
    throw Error('Operation backup for forward-migration recovery is missing.');
  safe(dir, c.uid, true);
  safe(manifestPath, c.uid, true);
  safe(databaseFile, c.uid, true);
  let manifest: { files?: unknown; database?: unknown; restore?: unknown };
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      files?: unknown;
      database?: unknown;
      restore?: unknown;
    };
  } catch {
    throw Error('Operation backup manifest could not be parsed.');
  }
  const databaseDigest = fileHash(databaseFile);
  if (
    typeof manifest.database !== 'string' ||
    manifest.database !== databaseDigest ||
    (expectedDigest !== undefined && databaseDigest !== expectedDigest) ||
    !object(manifest.files)
  )
    throw Error('Operation backup database does not match its verified manifest.');
  const files: Record<string, string> = {};
  for (const [name, expectedHash] of Object.entries(manifest.files)) {
    if (!BACKUP_EXTRA_FILES.includes(name as (typeof BACKUP_EXTRA_FILES)[number]) || typeof expectedHash !== 'string')
      throw Error('Operation backup manifest contains an invalid file entry.');
    const filePath = join(dir, name);
    if (!present(filePath)) throw Error(`Operation backup file ${name} is missing.`);
    safe(filePath, c.uid, name !== 'base.pub');
    if (fileHash(filePath) !== expectedHash) throw Error(`Operation backup file ${name} differs from its manifest.`);
    files[name] = expectedHash;
  }
  const check = new DatabaseSync(databaseFile, { readOnly: true });
  try {
    const schema = Number(check.prepare('PRAGMA user_version').get()!.user_version);
    const quick = check.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
    if (quick?.quick_check !== 'ok' || schema !== expectedSchema)
      throw Error('Operation backup database failed integrity or schema verification.');
  } finally {
    check.close();
  }
  return { dir, databaseFile, databaseDigest, files };
}
/**
 * B-286-T01: what apply's evidence must match the plan on: everything observed except the service's process list, whose
 * children (a tools process, a model call) start and end on their own. The service's pid stays, so a restarted service,
 * another registration, definition, revision or handler still refuses with a fresh plan to make.
 */
function serviceEvidence(o: ServiceObservation): Omit<ServiceObservation, 'pids' | 'answer'> {
  const { pids: _pids, answer: _answer, ...rest } = o;
  return rest;
}
/** The last look found a difference; `passing` when another moment can look right (NERV busy, or just restarted). */
export class FinalLookError extends Error {
  readonly passing: boolean;
  constructor(message: string, passing: boolean) {
    super(message);
    this.passing = passing;
  }
}
/** What an observation after the operation lacks; `ask` when only a busy doctor's answer is missing (B-589). */
function finalDifferences(
  p: ServicePlan,
  o: ServiceObservation,
  health: ServiceHealthCheck | undefined,
): { differs: string[]; ask: boolean; passing: boolean } {
  const running = p.action !== 'uninstall' && p.action !== 'stop';
  const wanted = {
    definition: p.action === 'uninstall' ? 'absent' : 'owned',
    registration: running ? 'owned' : 'absent',
    runtime: running ? 'owned' : 'stopped',
  } as const;
  const doctor = {
    http: `the doctor answered HTTP ${o.doctor?.status}`,
    busy: 'NERV answered that it is busy',
    timeout: 'the doctor did not answer in time',
    error: 'the doctor could not be reached',
  };
  const why = o.doctor
    ? ` (${doctor[o.doctor.outcome]})`
    : o.answer && o.answer.commit !== o.revision
      ? ` (commit ${o.answer.commit ?? 'unknown'} answers)`
      : o.answer && health?.baseId && o.answer.base !== health.baseId
        ? ` (base ${o.answer.base ?? 'unknown'} answers)`
        : '';
  const differs = (['definition', 'registration', 'runtime'] as const)
    .filter((k) => o[k] !== wanted[k])
    .map((k) => `${k} is ${o[k]}, expected ${wanted[k]}${k === 'runtime' ? why : ''}`);
  if (!running) return { differs, ask: false, passing: false };
  const unanswered = o.runtime === 'unknown' && !!o.doctor && o.doctor.outcome !== 'http';
  const states = differs.length;
  const revision = p.nextRevision ?? p.before.revision,
    pid = health?.nervousPid;
  if (o.revision !== revision) differs.push(`the installed commit is ${o.revision}, expected ${revision}`);
  const restarted = !!pid && (o.answer ? o.answer.nervousPid !== pid : !o.pids.includes(pid));
  if (pid && o.answer && o.answer.nervousPid !== pid)
    differs.push(`NERV's process changed since the health check (pid ${pid}, now ${o.answer.nervousPid ?? 'unknown'})`);
  else if (pid && !o.pids.includes(pid))
    differs.push(
      o.answer
        ? `the process that answers (pid ${pid}) is not one of the service's`
        : `the process of the health check is gone (pid ${pid})`,
    );
  return {
    differs,
    ask: !!pid && differs.length === 1 && unanswered,
    // Another moment can look right: only an unanswered doctor, or NERV restarted since the health check.
    passing: o.revision === revision && states === (unanswered ? 1 : 0) && (unanswered || restarted),
  };
}
/**
 * B-589: right after a passed health check a busy machine can leave the doctor unanswered, and a healthy update ended
 * uncertain. Only that (no answer in time, no connection, or NERV's own "busy"), or a look whose command ran out of time
 * (B-589-T02), is asked again, while the process that passed the check is still there; anything else that
 * differs ends the operation at the first look.
 */
export async function finalLook(
  host: ServiceHost,
  p: ServicePlan,
  health: ServiceHealthCheck | undefined,
): Promise<ServiceObservation> {
  const { deadlineMs, intervalMs } = host.finalCheck ?? FINAL_CHECK,
    started = Date.now();
  for (;;) {
    let differs: string[], ask: boolean, passing: boolean;
    try {
      const seen = await host.inspect();
      ({ differs, ask, passing } = finalDifferences(p, seen, health));
      if (!differs.length) return seen;
    } catch (error) {
      if (!(error instanceof CommandTimedOut)) throw error;
      differs = ['the look at the service timed out'];
      passing = true;
      ask = ['install', 'start', 'update'].includes(p.action) && !!health?.nervousPid;
    }
    const asked = Date.now() - started;
    if (!ask || asked >= deadlineMs)
      throw new FinalLookError(
        `Final service state did not match the operation: ${differs.join('; ')}${ask ? `; asked for ${seconds(asked)}` : ''}.`,
        passing,
      );
    await new Promise((done) => setTimeout(done, intervalMs));
  }
}
export async function applyService(
  host: ServiceHost,
  raw: unknown,
  confirm: string,
  onStep?: (step: string) => void,
  /** F-249-T05: asked right before the service is unregistered: why it must not be stopped now, or nothing. */
  beforeStop?: () => string[],
  /** F-174-T72: the last thing before the service is unregistered; an owner's stop ends the terminals here. */
  ending?: () => Promise<void>,
): Promise<ServiceReceipt> {
  const p = planOf(raw, host);
  if (confirm !== p.digest) throw Error('Confirm the exact service plan digest.');
  let db = journal(host.context);
  try {
    const old = stored(db, p.digest);
    if (old) return old;
  } finally {
    db?.close();
  }
  if (
    p.handler !== handler() ||
    !Number.isFinite(Date.parse(p.created)) ||
    Math.abs(Date.now() - Date.parse(p.created)) > 86400000 ||
    p.blockers.length
  )
    throw Error('Service plan is blocked, stale or uses another handler.');
  const observed = await host.inspect();
  if (
    canonical(serviceEvidence(observed)) !== canonical(serviceEvidence(p.before)) ||
    blockers(p.action, observed, p.nextRevision).length ||
    (p.action === 'update' && !(await host.compatible(p.nextRevision!)))
  )
    throw Error('Service evidence changed; make a fresh plan.');
  const identity = host.identity ? await host.identity(process.pid) : await handlerIdentity();
  if (!identity) throw Error('Lifecycle handler identity could not be recorded.');
  db = journal(host.context, true)!;
  let receipt: ServiceReceipt | undefined;
  const owns = () => {
    const r = db!.prepare('SELECT * FROM resource WHERE id=1').get();
    if (
      !receipt ||
      r?.digest !== receipt.digest ||
      r.fence !== receipt.fence ||
      r.nonce !== receipt.nonce ||
      r.pid !== receipt.pid
    )
      throw Error('Lifecycle ownership changed.');
  };
  const save = () =>
    db!.prepare('UPDATE operations SET receipt=? WHERE digest=?').run(JSON.stringify(receipt), p.digest);
  const step = async (name: string, effect: () => Promise<void> | void) => {
    const startSteps = [...receipt!.steps];
    try {
      journalTransaction(db!, () => {
        owns();
        receipt!.steps = [...startSteps, name + ':started'];
        save();
      });
    } catch (error) {
      receipt!.steps = startSteps;
      throw error;
    }
    onStep?.(name + ':started');
    await effect();
    const startedSteps = [...receipt!.steps];
    const doneSteps = [...startedSteps];
    doneSteps[doneSteps.length - 1] = name + ':completed';
    try {
      journalTransaction(db!, () => {
        owns();
        receipt!.steps = [...doneSteps];
        save();
      });
    } catch (error) {
      receipt!.steps = startedSteps;
      throw error;
    }
    onStep?.(name + ':completed');
  };
  const inspectOwned = async (registered: boolean) => {
    owns();
    const current = await host.inspect();
    if (
      current.definition !== 'owned' ||
      current.profile !== p.before.profile ||
      current.schema !== p.before.schema ||
      current.legacy ||
      !current.session ||
      current.registration !== (registered ? 'owned' : 'absent')
    )
      throw Error('Selected service ownership changed.');
    return current;
  };
  /** The backup folder this operation made, until the backup in it is complete. */
  let unfinishedBackup: string | undefined;
  /**
   * B-555-T02: true when a failed update left code, data and service as planned. Up to the checkout nothing writes to
   * them: a fetch adds Git objects, the backup and the trial work in their own folders, and the dependencies come after.
   * A checkout that was given up on may still be writing. Afterwards the evidence is read again.
   */
  const nothingChanged = async (error: unknown) => {
    if (p.action !== 'update') return false;
    const begun = receipt!.steps.map((s) => s.split(':')[0]!);
    if (begun.some((s) => !['backup', 'fetch', 'rehearse', 'checkout'].includes(s))) return false;
    if (begun.includes('checkout') && error instanceof CommandUnfinished) return false;
    return canonical(serviceEvidence(await host.inspect())) === canonical(serviceEvidence(p.before));
  };
  try {
    const cached = journalTransaction(db, () => {
      const previous = stored(db, p.digest);
      if (previous) return previous;
      if (held(db)) throw Error('Another lifecycle operation holds the user service.');
      db!.prepare('UPDATE clock SET value=value+1 WHERE id=1').run();
      const fence = Number(db!.prepare('SELECT value FROM clock').get()!.value);
      receipt = {
        digest: p.digest,
        resource: resource(host.context, hostKind(host)),
        fence,
        nonce: randomBytes(16).toString('hex'),
        pid: process.pid,
        identity,
        state: 'running',
        steps: [],
      };
      db!.prepare('INSERT INTO resource VALUES(1,?,?,?,?)').run(p.digest, fence, receipt.nonce, process.pid);
      db!.prepare('INSERT INTO operations VALUES(?,?,?)').run(p.digest, canonical(p), JSON.stringify(receipt));
      return undefined;
    });
    if (cached) return cached;
    onStep?.('accepted');
    if (p.action === 'install')
      await step('definition', async () => {
        const fresh = await host.inspect();
        if (canonical(fresh) !== canonical(p.before)) throw Error('Installation evidence changed.');
        const defPath = definition(host.context, hostKind(host), host.definitionPath);
        const dir = dirname(defPath);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
        safe(dir, host.context.uid);
        if (hostKind(host) === 'windows-service') {
          exclusive(
            windowsLauncherPath(host.context),
            windowsLauncher(host.context.home, host.context.source, host.context.node),
          );
        }
        exclusive(defPath, expectedDefinition(host.context, hostKind(host)));
      });
    // B-270-T01: a coding-agent job started after acceptance refuses the stop before anything is stopped: on Linux,
    // systemd ends the unit's whole cgroup, detached job trees included, and on macOS the job would lose its runner.
    let refused: string[] = [];
    if (p.action === 'stop')
      await step('stop', async () => {
        const current = await inspectOwned(p.before.registration === 'owned');
        if (current.agentJobs?.length) {
          // The last look sees them too, and says so in the owner's language.
          refused = beforeStop?.() ?? [];
          if (!refused.length) refused = [agentJobsRunning(current.agentJobs)];
          return;
        }
        // B-270-T01: the service's own processes are those in the group its manager's pid leads, read before the
        // stop; Windows has no process groups, so there nothing is signalled and the stop only waits.
        const identity = host.identity ?? processIdentity,
          service = hostKind(host) === 'windows-service' ? undefined : p.before.servicePid,
          group = service && (await processGroup(service)) === service ? service : undefined,
          own = async (pid: number) => group !== undefined && (await processGroup(pid)) === group,
          recorded = new Map<number, string | undefined>();
        for (const pid of p.before.pids) recorded.set(pid, (await own(pid)) ? await identity(pid) : undefined);
        // B-286-T01: a child started since the plan is stopped too only when it is in the service's process group.
        for (const pid of current.pids)
          if (!recorded.has(pid) && (await own(pid))) recorded.set(pid, await identity(pid));
        // B-290-T01: kept with the receipt, so a release tells a reused pid from the process it planned to stop.
        receipt!.planned = [...recorded].map(([pid, id]) => ({ pid, ...(id ? { identity: id } : {}) }));
        save();
        refused = beforeStop?.() ?? [];
        if (refused.length) return;
        await ending?.();
        if (current.registration === 'owned') await host.command('unregister', p);
        await waitFor(async () => {
          const next = await host.inspect();
          return next.registration === 'absent' && next.runtime === 'stopped' && !next.pids.length;
        });
        const left = await settleDescendants(recorded, identity, own);
        if (left.length) throw Error(`A selected descendant remains alive (pid ${left.join(', ')}).`);
      });
    // A refusal found in the step is a determinate end: nothing was stopped, so the claim is released.
    if (refused.length) {
      journalTransaction(db, () => {
        owns();
        receipt!.state = 'refused';
        receipt!.recovery = refused;
        save();
        db!.prepare('DELETE FROM resource WHERE id=1 AND fence=? AND nonce=?').run(receipt!.fence, receipt!.nonce);
      });
      return receipt!;
    }
    if (p.action === 'uninstall')
      await step('remove-definition', async () => {
        const current = await inspectOwned(false);
        if (current.runtime !== 'stopped' || current.pids.length) throw Error('Runtime descendants remain.');
        const defPath = definition(host.context, hostKind(host), host.definitionPath);
        safe(defPath, host.context.uid, true);
        if (hash(readFileSync(defPath)) !== hash(expectedDefinition(host.context, hostKind(host))))
          throw Error('Definition changed before removal.');
        unlinkSync(defPath);
        if (hostKind(host) === 'windows-service' && present(windowsLauncherPath(host.context))) {
          unlinkSync(windowsLauncherPath(host.context));
        }
        syncDirectory(dirname(defPath));
      });
    if (p.action === 'update') {
      await step('backup', async () => {
        await inspectOwned(false);
        const root = join(area(host.context), 'backups');
        if (!existsSync(root)) mkdirSync(root, { mode: 0o700 });
        safe(root, host.context.uid, true);
        const dest = join(root, p.digest);
        mkdirSync(dest, { mode: 0o700 });
        unfinishedBackup = dest;
        await host.backup(dest);
        unfinishedBackup = undefined;
      });
      const settled = async (revision: string) => {
        const current = await inspectOwned(false);
        if (current.runtime !== 'stopped' || current.pids.length || !current.clean || current.revision !== revision)
          throw Error('Runtime or source changed during update.');
      };
      const source = (command: 'fetch' | 'checkout' | 'dependencies' | 'build') =>
        step(command, async () => {
          await settled(['dependencies', 'build'].includes(command) ? p.nextRevision! : p.before.revision);
          await host.command(command, p);
        });
      await source('fetch');
      // The candidate's reader runs on this operation's own backup before the checkout changes; the installed code compares.
      let refused = false;
      await step('rehearse', async () => {
        await settled(p.before.revision);
        const backupDir = join(area(host.context), 'backups', p.digest);
        const report = await host.rehearse(p, backupDir);
        await settled(p.before.revision);
        const blockers = [...report.blockers];
        if (!blockers.length && report.result?.forwardOnly) {
          try {
            verifyUpdateBackup(host.context, p.digest, p.before.schema, report.source.digest);
          } catch (error) {
            blockers.push(
              'Forward migration requires a verified operation backup for explicit recovery (' +
                (error instanceof Error ? error.message : 'backup verification failed') +
                ').',
            );
          }
        }
        receipt!.rehearsal = { source: report.source, ...(report.result ? { result: report.result } : {}), blockers };
        refused = blockers.length > 0;
      });
      // A reported blocker is a determinate end: source, data and service are as planned, so the claim is released without uncertainty.
      if (refused) {
        journalTransaction(db, () => {
          owns();
          receipt!.state = 'refused';
          save();
          db!.prepare('DELETE FROM resource WHERE id=1 AND fence=? AND nonce=?').run(receipt!.fence, receipt!.nonce);
        });
        return receipt!;
      }
      for (const command of ['checkout', 'dependencies', 'build'] as const) await source(command);
    }
    // F-117-T03: a dist/web older than the checkout is rebuilt before the service starts.
    // A failed rebuild does not keep the service down: it starts on the build it had, and the receipt says so.
    if (p.action === 'start' && p.before.stale)
      await step('build', async () => {
        try {
          await host.command('build', p);
        } catch (e) {
          receipt!.warnings = [
            `The rebuild failed (${e instanceof Error ? e.message : String(e)}); the service started on its older build. Run npm run build in ${host.context.source}, then restart it.`,
          ];
          save();
        }
      });
    if (['install', 'start', 'update'].includes(p.action))
      await step('start', async () => {
        const current = await inspectOwned(false);
        const expectedSchema =
          p.action === 'update' ? (receipt!.rehearsal?.result?.schema ?? p.before.schema) : p.before.schema;
        if (
          current.runtime !== 'stopped' ||
          current.pids.length ||
          !current.clean ||
          current.revision !== (p.nextRevision ?? p.before.revision)
        )
          throw Error('Selected runtime/source changed before start.');
        await host.command('register', p);
        await waitFor(async () => {
          const next = await host.inspect();
          return (
            next.registration === 'owned' &&
            next.runtime === 'owned' &&
            next.profile === p.before.profile &&
            next.revision === (p.nextRevision ?? p.before.revision) &&
            next.schema === expectedSchema
          );
        });
      });
    await step('verify', async () => {
      if (['install', 'start', 'update'].includes(p.action) && (host.health || p.action === 'update')) {
        if (!host.health) throw Error('Post-start health check is required for updates.');
        const health = await host.health(p);
        journalTransaction(db!, () => {
          owns();
          receipt!.health = health;
          save();
        });
        if (!health.ok)
          throw Error(
            'Started service failed post-start health check (' +
              health.failures.join('; ') +
              '); effects remain uncertain — follow ordered manual recovery.',
          );
      }
      // B-364-T03: the final state is read after the health wait; a snapshot from before it can still show a service
      // that is starting, although health then passed (2026-12-17 update ended uncertain).
      await finalLook(host, p, receipt!.health);
    });
    // B-169-T02: the `nerv` launcher follows the verified definition (same context), or goes with it on uninstall.
    if (p.action !== 'stop') {
      const notes = syncLauncher(platformOf(hostKind(host)), host.context, p.action === 'uninstall');
      if (notes.length) receipt!.warnings = [...(receipt!.warnings ?? []), ...notes];
    }
    journalTransaction(db, () => {
      owns();
      receipt!.state = 'completed';
      save();
      db!.prepare('DELETE FROM resource WHERE id=1 AND fence=? AND nonce=?').run(receipt!.fence, receipt!.nonce);
    });
    return receipt!;
  } catch (error) {
    if (receipt && (await nothingChanged(error).catch(() => false)))
      try {
        // First: on a full disk the journal can only be written once the half backup is gone.
        if (unfinishedBackup) rmSync(unfinishedBackup, { recursive: true, force: true });
        journalTransaction(db, () => {
          owns();
          receipt!.state = 'refused';
          receipt!.refusal = error instanceof Error ? error.message : String(error);
          save();
          db!.prepare('DELETE FROM resource WHERE id=1 AND fence=? AND nonce=?').run(receipt!.fence, receipt!.nonce);
        });
        return receipt;
      } catch {
        delete receipt.refusal;
      }
    if (receipt)
      try {
        journalTransaction(db, () => {
          owns();
          receipt!.state = 'uncertain';
          if (['install', 'start', 'update'].includes(p.action))
            receipt!.recovery = [
              ...(p.action === 'update' && receipt!.steps.at(-1)?.startsWith('verify:')
                ? [confirmRunningStep(receipt!.fence)]
                : []),
              ...manualRecoverySteps(p, receipt!.rehearsal?.result?.forwardOnly === true),
            ];
          if (p.action === 'stop') receipt!.recovery = stopRecoverySteps(p, receipt!.fence);
          save();
        });
      } catch {}
    throw error;
  } finally {
    db.close();
  }
}
/** B-555-T05: the steps to take by hand after an update or a stop whose handler is gone, as its own end would name them. */
export function unfinishedSteps(host: ServiceHost, receipt: ServiceReceipt): string[] {
  const db = journal(host.context)!;
  try {
    const { plan } = db.prepare('SELECT plan FROM operations WHERE digest=?').get(receipt.digest) as { plan: string };
    const p = planOf(JSON.parse(plan), host);
    return p.action === 'stop'
      ? stopRecoverySteps(p, receipt.fence)
      : manualRecoverySteps(p, receipt.rehearsal?.result?.forwardOnly === true);
  } finally {
    db.close();
  }
}
/**
 * B-555-T05: closes as refused the update under this fence whose handler is gone and that changed neither code, data nor
 * service. `now` is compared with the plan; NERV's own start leaves it out, since its guard compared the same things.
 */
export function releaseUntouched(host: ServiceHost, fence: number, now?: ServiceObservation): boolean {
  const db = journal(host.context, true)!;
  try {
    return journalTransaction(db, () => {
      const owner = db.prepare('SELECT * FROM resource WHERE id=1').get();
      const receipt = owner && stored(db, String(owner.digest));
      if (
        !receipt ||
        receipt.fence !== fence ||
        owner.fence !== fence ||
        owner.nonce !== receipt.nonce ||
        owner.pid !== receipt.pid ||
        !changedNothing(receipt)
      )
        return false;
      const { plan } = db.prepare('SELECT plan FROM operations WHERE digest=?').get(receipt.digest) as { plan: string };
      const p = planOf(JSON.parse(plan), host);
      if (p.action !== 'update') return false;
      if (now && canonical(serviceEvidence(now)) !== canonical(serviceEvidence(p.before))) return false;
      if (receipt.steps.at(-1) === 'backup:started')
        rmSync(join(area(host.context), 'backups', p.digest), { recursive: true, force: true });
      const done = { ...receipt, state: 'refused', refusal: 'The updater was ended before it changed anything.' };
      db.prepare('UPDATE operations SET receipt=? WHERE digest=?').run(JSON.stringify(done), receipt.digest);
      db.prepare('DELETE FROM resource WHERE id=1 AND fence=? AND nonce=?').run(receipt.fence, receipt.nonce);
      return true;
    });
  } finally {
    db.close();
  }
}
/** B-589-T03: an update whose handler ended during the last check becomes uncertain, so that `--confirm-running` can close it. */
export function leaveUncertain(host: ServiceHost, fence: number): void {
  const db = journal(host.context, true)!;
  try {
    journalTransaction(db, () => {
      const owner = db.prepare('SELECT * FROM resource WHERE id=1').get();
      const receipt = owner && stored(db, String(owner.digest));
      if (receipt?.fence !== fence || receipt.state !== 'running' || processAlive(receipt.pid)) return;
      const recovery = [confirmRunningStep(fence), ...unfinishedSteps(host, receipt)];
      db.prepare('UPDATE operations SET receipt=? WHERE digest=?').run(
        JSON.stringify({ ...receipt, state: 'uncertain', recovery }),
        receipt.digest,
      );
    });
  } finally {
    db.close();
  }
}
export function releaseService(host: ServiceHost, snapshot: unknown, evidence: unknown): ServiceReceipt {
  const decision = lifecycleRecovery(snapshot, evidence);
  if (decision.action === 'retain') throw Error('Explicit stopped-handler/descendant evidence is required.');
  const db = journal(host.context);
  if (!db) throw Error('No lifecycle receipt.');
  db.close();
  const writable = journal(host.context, true)!;
  try {
    return journalTransaction(writable, () => {
      const old = stored(writable, decision.snapshot.digest);
      if (!old) throw Error('No lifecycle receipt.');
      if (decision.action === 'return-receipt') return old;
      if (
        canonical({
          digest: old.digest,
          resource: old.resource,
          fence: old.fence,
          nonce: old.nonce,
          state: old.state,
        }) !== canonical(decision.snapshot)
      )
        throw Error('Lifecycle receipt changed.');
      try {
        process.kill(old.pid, 0);
        throw Error('Lifecycle handler remains live.');
      } catch (e) {
        if (!(e instanceof Error) || !('code' in e) || e.code !== 'ESRCH')
          throw Error('Lifecycle handler must be confirmed stopped.');
      }
      const r = writable.prepare('SELECT * FROM resource WHERE id=1').get();
      if (r?.digest !== old.digest || r.fence !== old.fence || r.nonce !== old.nonce || r.pid !== old.pid)
        throw Error('Lifecycle resource changed.');
      const planRow = writable.prepare('SELECT plan FROM operations WHERE digest=?').get(old.digest) as
        { plan: string } | undefined;
      if (planRow) {
        const storedPlan = JSON.parse(planRow.plan) as ServicePlan;
        if (storedPlan.action === 'update') {
          if (old.rehearsal?.result?.forwardOnly)
            throw Error(
              'Candidate update migrates the database schema forward; never release without restoring the operation backup — use nodes lifecycle-recover.',
            );
          const liveDbPath = databasePath(host.context.home);
          if (!present(liveDbPath))
            throw Error(
              'Live database is missing after an uncertain update; use nodes lifecycle-recover to restore the operation backup.',
            );
          safe(liveDbPath, host.context.uid);
          const liveDb = liveDatabase(liveDbPath);
          let liveSchema: number;
          try {
            liveSchema = Number(liveDb.prepare('PRAGMA user_version').get()!.user_version);
          } finally {
            liveDb.close();
          }
          if (liveSchema > storedPlan.before.schema)
            throw Error(
              'Live database was migrated forward from schema ' +
                storedPlan.before.schema +
                ' to ' +
                liveSchema +
                '; never start the previous revision on migrated data — use nodes lifecycle-recover to restore the operation backup.',
            );
          if (liveSchema !== storedPlan.before.schema)
            throw Error(
              'Live database schema changed during uncertain update (' +
                storedPlan.before.schema +
                ' -> ' +
                liveSchema +
                '); use nodes lifecycle-recover to restore the operation backup.',
            );
        }
      }
      const released = { ...old, state: 'released' as const };
      writable.prepare('UPDATE operations SET receipt=? WHERE digest=?').run(JSON.stringify(released), old.digest);
      writable
        .prepare('INSERT INTO releases(digest,reason,created) VALUES(?,?,?)')
        .run(old.digest, decision.reason!, new Date().toISOString());
      writable.prepare('DELETE FROM resource WHERE id=1 AND fence=? AND nonce=?').run(old.fence, old.nonce);
      return released;
    });
  } finally {
    writable.close();
  }
}
/** The CLI release: the selected service must be observed unregistered and stopped first, whatever the evidence says. */
export async function releaseObservedService(
  host: ServiceHost,
  snapshot: unknown,
  evidence: unknown,
): Promise<ServiceReceipt> {
  const current = await host.inspect();
  if (current.registration !== 'absent' || current.runtime !== 'stopped' || current.pids.length)
    throw Error('The service is still registered or running; stop it and its descendants before releasing.');
  return releaseService(host, snapshot, evidence);
}
function restoreVerifiedUpdateBackup(
  c: ServiceContext,
  digest: string,
  expectedSchema: number,
  expectedDigest?: string,
): { digest: string; schema: number } {
  safe(c.home, c.uid, true);
  const verified = verifyUpdateBackup(c, digest, expectedSchema, expectedDigest);
  const liveDbPath = databasePath(c.home);
  const tag = randomBytes(8).toString('hex');
  const candidateDb = join(c.home, '.restore-db-' + tag + '.sqlite');
  const stagedFiles: { staged: string; dest: string }[] = [];
  try {
    copyFileSync(verified.databaseFile, candidateDb, constants.COPYFILE_EXCL);
    chmodSync(candidateDb, 0o600);
    const fd = openSync(candidateDb, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (fileHash(candidateDb) !== verified.databaseDigest)
      throw Error('Operation backup changed while staging restore.');
    for (const [name, expectedHash] of Object.entries(verified.files)) {
      const src = join(verified.dir, name);
      const dest = join(c.home, name);
      const staged = join(c.home, '.restore-' + name + '-' + tag);
      stagedFiles.push({ staged, dest });
      copyFileSync(src, staged, constants.COPYFILE_EXCL);
      chmodSync(staged, name === 'base.pub' ? 0o644 : 0o600);
      const fileFd = openSync(staged, 'r+');
      try {
        fsyncSync(fileFd);
      } finally {
        closeSync(fileFd);
      }
      if (fileHash(staged) !== expectedHash)
        throw Error(`Operation backup file ${name} changed while staging restore.`);
    }
    renameSync(candidateDb, liveDbPath);
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = liveDbPath + suffix;
      if (present(sidecar)) unlinkSync(sidecar);
    }
    for (const { staged, dest } of stagedFiles) {
      renameSync(staged, dest);
    }
    syncDirectory(c.home);
  } finally {
    if (present(candidateDb)) rmSync(candidateDb, { force: true });
    for (const { staged } of stagedFiles) {
      if (present(staged)) rmSync(staged, { force: true });
    }
  }
  const check = liveDatabase(liveDbPath);
  try {
    const schema = Number(check.prepare('PRAGMA user_version').get()!.user_version);
    const quick = check.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
    if (quick?.quick_check !== 'ok' || schema !== expectedSchema || fileHash(liveDbPath) !== verified.databaseDigest)
      throw Error('Restored live database failed post-restore verification.');
    return { digest: verified.databaseDigest, schema };
  } finally {
    check.close();
  }
}
/**
 * Explicit owner-invoked recovery for an uncertain update (F-005-T15). Never runs automatically: requires stopped
 * service/descendants, dead applying handler, clean checkout at the previous revision, and explicit confirmation of
 * the operation digest to restore the verified operation backup before releasing the lifecycle claim.
 */
export async function recoverServiceUpdate(
  host: ServiceHost,
  snapshot: unknown,
  evidence: unknown,
  confirmBackupRestore: string,
): Promise<ServiceReceipt> {
  const decision = lifecycleRecovery(snapshot, evidence);
  if (decision.action === 'retain') throw Error('Explicit stopped-handler/descendant evidence is required.');
  if (confirmBackupRestore !== decision.snapshot.digest)
    throw Error('Confirm the exact operation digest to restore its backup.');
  const current = await host.inspect();
  if (current.registration !== 'absent' || current.runtime !== 'stopped' || current.pids.length)
    throw Error('The service is still registered or running; stop it and its descendants before recovering.');
  if (current.definition !== 'owned' || current.legacy)
    throw Error('Service definition or legacy ownership changed; reconcile ownership before restoring the backup.');
  if (current.pending)
    throw Error(
      'Unresolved worker jobs or outbox effects exist in the live database; reconcile them before restoring the backup.',
    );
  if (!current.built) throw Error('Build the previous revision before restoring the operation backup.');
  const db = journal(host.context);
  if (!db) throw Error('No lifecycle receipt.');
  db.close();
  const writable = journal(host.context, true)!;
  try {
    return journalTransaction(writable, () => {
      const old = stored(writable, decision.snapshot.digest);
      if (!old) throw Error('No lifecycle receipt.');
      if (decision.action === 'return-receipt') {
        if (!old.restoredBackup) throw Error('Stored receipt was not recovered from an operation backup.');
        return old;
      }
      if (
        canonical({
          digest: old.digest,
          resource: old.resource,
          fence: old.fence,
          nonce: old.nonce,
          state: old.state,
        }) !== canonical(decision.snapshot)
      )
        throw Error('Lifecycle receipt changed.');
      try {
        process.kill(old.pid, 0);
        throw Error('Lifecycle handler remains live.');
      } catch (e) {
        if (!(e instanceof Error) || !('code' in e) || e.code !== 'ESRCH')
          throw Error('Lifecycle handler must be confirmed stopped.');
      }
      const r = writable.prepare('SELECT * FROM resource WHERE id=1').get();
      if (r?.digest !== old.digest || r.fence !== old.fence || r.nonce !== old.nonce || r.pid !== old.pid)
        throw Error('Lifecycle resource changed.');
      const planRow = writable.prepare('SELECT plan FROM operations WHERE digest=?').get(old.digest) as
        { plan: string } | undefined;
      if (!planRow) throw Error('Stored update plan is missing.');
      const storedPlan = planOf(JSON.parse(planRow.plan), host);
      if (storedPlan.action !== 'update')
        throw Error('Backup restore recovery applies only to uncertain update operations.');
      if (!current.clean || current.revision !== storedPlan.before.revision)
        throw Error(
          `Check out the previous revision (${storedPlan.before.revision}) with a clean working tree before restoring the operation backup.`,
        );
      const restored = restoreVerifiedUpdateBackup(
        host.context,
        old.digest,
        storedPlan.before.schema,
        old.rehearsal?.source.digest,
      );
      const released: ServiceReceipt = {
        ...old,
        state: 'released',
        restoredBackup: {
          digest: restored.digest,
          schema: restored.schema,
          revision: storedPlan.before.revision,
        },
      };
      writable.prepare('UPDATE operations SET receipt=? WHERE digest=?').run(JSON.stringify(released), old.digest);
      writable
        .prepare('INSERT INTO releases(digest,reason,created) VALUES(?,?,?)')
        .run(old.digest, decision.reason!, new Date().toISOString());
      writable.prepare('DELETE FROM resource WHERE id=1 AND fence=? AND nonce=?').run(old.fence, old.nonce);
      return released;
    });
  } finally {
    writable.close();
  }
}
