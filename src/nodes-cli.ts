import { writeUpdaterResult } from './updater-result.ts';
import { afterKilledUpdater } from './updater-killed.ts';
import { noticeStopped } from './updater-notice.ts';
import { updateProgress, type UpdateProgress } from './update-progress.ts';
import { markUpdaterFailed, markUpdaterRunning, markUpdaterStep, withUpdaterSteps } from './updater-status.ts';
import { stopAllowed } from './terminal-working.ts';
import { applyDrained, drainingLine, drainingStep, lifecycleDrained } from './update-drain.ts';
import type { ManualUpdateResult } from './manual-update.ts';
import { executeManualUpdate } from './manual-update.ts';
import { lifecycleGit, outsideUpdaterDeps } from './nerv-update.ts';
import { writeFileSync, existsSync, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  inventoryCandidates,
  sshCandidates,
  tailscaleCandidates,
  registryCandidates,
  parseNodeInput,
  mergeCandidates,
  nodeTarget,
  NODE_INVENTORY_BYTES,
  type NodeCandidate,
} from './node-discovery.ts';
import {
  inspectLocalNode,
  inspectNode,
  nodeBelowRequirement,
  runNodeCommand,
  type CommandRunner,
} from './node-inspection.ts';
import { fileURLToPath } from 'node:url';
import { bootstrapOperation } from './node-bootstrap-execution.ts';
import { lifecyclePlan, lifecycleRecovery } from './node-lifecycle.ts';
import {
  linuxServiceHost,
  macServiceHost,
  windowsServiceHost,
  planService,
  planOf,
  serviceReceipt,
  releaseObservedService,
  recoverServiceUpdate,
} from './node-lifecycle-execution.ts';
import { dataHome, readConfig, readToken } from './config.ts';
import { rehearseUpgrade } from './upgrade-rehearsal.ts';
import { bootstrapPlan } from './node-bootstrap.ts';
import { checkUpdateAvailability } from './update-availability.ts';
import { activateManagedNodeRuntime, planNodeRuntime, recoverManagedNodeRuntime } from './node-runtime.ts';
const NODES_HELP =
  'nodes update-check [--channel main] [--offline] [--out FILE]; nodes self-update --revision FULL-SHA [--channel main] (the updater job Update now starts: stop, update, start); nodes lifecycle-inspect --action install|start|stop|update|uninstall [--revision FULL-SHA] [--out FILE]; nodes lifecycle-apply --plan FILE --confirm DIGEST; nodes lifecycle-status --digest DIGEST; nodes lifecycle-release --receipt FILE --evidence FILE (local Mac default profile only); nodes lifecycle-recover --receipt FILE --evidence FILE --confirm-backup-restore DIGEST (explicit restore of verified operation backup for uncertain update); nodes upgrade-rehearse --backup ABS-DIR [--out FILE] (the reader of this checkout on a private copy of a backup; review only, admits no upgrade); nodes lifecycle-plan --input FILE [--out FILE]; nodes lifecycle-recovery-check --receipt FILE --evidence FILE [--out FILE] (review only; no service or journal changes); nodes discover --inventory FILE | --ssh-config FILE | --tailscale FILE | --tailscale-live | --registry FILE --root-key PUBKEY; nodes inspect --local | --ssh HOST [--user USER] [--port PORT] [--out FILE]; nodes plan --inspection FILE --revision FULL-SHA --checkout ABS --home ABS --base ID --name NAME [--service | --additional-profile] [--out FILE]; nodes apply --plan FILE --confirm DIGEST; nodes status --plan FILE; nodes release --plan FILE --confirm DIGEST --confirmed-stopped --reason EVIDENCE';
function file(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > NODE_INVENTORY_BYTES)
      throw Error('Node input must be a regular file up to 256 KiB.');
    const bytes = Buffer.alloc(NODE_INVENTORY_BYTES + 1);
    let size = 0,
      n = 0;
    while (size < bytes.length && (n = readSync(fd, bytes, size, bytes.length - size, null)) > 0) size += n;
    if (size > NODE_INVENTORY_BYTES) throw Error('Node input exceeds 256 KiB.');
    return bytes.subarray(0, size).toString('utf8');
  } finally {
    closeSync(fd);
  }
}
export async function nodesCommand(args: string[], runner: CommandRunner = runNodeCommand): Promise<unknown> {
  const [command, ...rest] = args,
    values = new Map<string, string>(),
    switches = new Set<string>();
  const schema: Record<string, { values: string[]; switches: string[] }> = {
    'update-check': { values: ['channel', 'out'], switches: ['offline'] },
    'self-update': { values: ['revision', 'channel', 'killed', 'out'], switches: [] },
    'node-runtime-plan': { values: ['node', 'home', 'source', 'target-version', 'out'], switches: [] },
    'node-runtime-activate': {
      values: ['home', 'source', 'binary', 'version', 'confirm-choice', 'out'],
      switches: [],
    },
    'node-runtime-recover': { values: ['home', 'out'], switches: [] },
    'lifecycle-inspect': { values: ['action', 'revision', 'out'], switches: [] },
    'lifecycle-apply': { values: ['plan', 'confirm', 'out'], switches: [] },
    'lifecycle-status': { values: ['digest', 'out'], switches: [] },
    'lifecycle-release': { values: ['receipt', 'evidence', 'out'], switches: [] },
    'lifecycle-recover': { values: ['receipt', 'evidence', 'confirm-backup-restore', 'out'], switches: [] },
    'lifecycle-plan': { values: ['input', 'out'], switches: [] },
    'upgrade-rehearse': { values: ['backup', 'out'], switches: [] },
    'lifecycle-recovery-check': { values: ['receipt', 'evidence', 'out'], switches: [] },
    discover: {
      values: ['inventory', 'ssh-config', 'tailscale', 'registry', 'root-key'],
      switches: ['tailscale-live'],
    },
    inspect: { values: ['ssh', 'user', 'port', 'out'], switches: ['local'] },
    plan: {
      values: ['inspection', 'revision', 'checkout', 'home', 'base', 'name', 'out'],
      switches: ['service', 'additional-profile'],
    },
    apply: { values: ['plan', 'confirm', 'out'], switches: [] },
    status: { values: ['plan', 'out'], switches: [] },
    release: { values: ['plan', 'confirm', 'reason', 'out'], switches: ['confirmed-stopped'] },
  };
  if (!command || command === 'help') return { usage: NODES_HELP, execution: 'none' };
  if (!schema[command]) throw Error(NODES_HELP);
  const allowed = schema[command]!;
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i]!.replace(/^--/, '');
    if (!rest[i]!.startsWith('--') || values.has(key) || switches.has(key))
      throw Error('Invalid or duplicate nodes option.');
    if (allowed.switches.includes(key)) switches.add(key);
    else if (allowed.values.includes(key) && rest[i + 1] && !rest[i + 1]!.startsWith('--')) values.set(key, rest[++i]!);
    else throw Error('Invalid nodes option: ' + key);
  }
  const required = (key: string) => {
    const value = values.get(key);
    if (!value) throw Error('Missing --' + key);
    return value;
  };
  if (values.has('out') && existsSync(values.get('out')!))
    throw Error('EEXIST: choose a new output file; nothing was inspected.');
  let result: unknown;
  if (
    [
      'lifecycle-inspect',
      'lifecycle-apply',
      'lifecycle-status',
      'lifecycle-release',
      'lifecycle-recover',
      'self-update',
    ].includes(command)
  ) {
    if (!['darwin', 'linux', 'win32'].includes(process.platform)) {
      throw Error('Durable local lifecycle supports macOS, Linux, and Windows only; nothing was changed.');
    }
    const home = dataHome();
    const host =
      process.platform === 'win32'
        ? windowsServiceHost(home)
        : process.platform === 'linux'
          ? linuxServiceHost(home)
          : macServiceHost(home);
    // B-108: the updater job the service starts for Update now / the scheduled apply. It runs outside the service,
    // stops it through the lifecycle, then applies the update, which starts and verifies the new revision.
    if (command === 'self-update') {
      // F-117-T02: the same dependencies as `nerv update`, which shares this path. B-123: its steps and an error are
      // kept for the dashboard's Health row (display only; the update itself is unchanged).
      const run = { channel: values.get('channel') ?? 'main', revision: required('revision') };
      if (values.has('killed')) {
        const after = await afterKilledUpdater(host, run.revision, Number(required('killed')));
        if (after) {
          await noticeStopped(dataHome(), after);
          writeUpdaterResult(dataHome(), after);
        }
        return after ?? null;
      }
      markUpdaterRunning(dataHome(), run);
      let progress: UpdateProgress | undefined;
      try {
        // F-267: the steps go to the updater's log; standard output keeps the result alone.
        const language = readConfig(home).language === 'it' ? 'it' : 'en';
        const log = (progress = updateProgress(process.stderr, process.env, language));
        result = await executeManualUpdate(
          withUpdaterSteps(
            dataHome(),
            outsideUpdaterDeps({
              host,
              git: lifecycleGit,
              language,
              // F-226: while it drains, the Health page shows which coding jobs the update waits for.
              onDrainWait: (wait) => {
                markUpdaterStep(dataHome(), drainingLine(wait, 'update', language));
                const { text, hint } = drainingStep(wait, language);
                log.step(text, hint);
              },
            }),
            language,
            log,
          ),
          {
            revision: run.revision,
            ...(values.has('channel') ? { channel: values.get('channel')! } : {}),
          },
        );
      } catch (error) {
        progress?.done(false);
        markUpdaterFailed(dataHome(), run, error);
        throw error;
      }
      progress?.done((result as ManualUpdateResult).outcome === 'completed');
      // B-108-T02: leave the result for the restarted service to report in the inbox.
      // B-555-T02: the notice goes first: a full disk refuses the result's file.
      await noticeStopped(dataHome(), result as ManualUpdateResult);
      writeUpdaterResult(dataHome(), result as ManualUpdateResult);
    } else if (command === 'lifecycle-inspect') {
      // F-226-T02: a stop or uninstall is planned once the running coding jobs have ended (none starts meanwhile), and
      // applied drained, so none starts between the plan and the stop.
      const action = required('action') as 'install' | 'start' | 'stop' | 'update' | 'uninstall';
      result = await lifecycleDrained(home, action, () => planService(host, action, values.get('revision')));
    } else if (command === 'lifecycle-apply') {
      result = await applyDrained(host, planOf(parseNodeInput(file(required('plan'))), host), required('confirm'), {
        agents: stopAllowed(home),
      });
    } else if (command === 'lifecycle-status') result = serviceReceipt(host, required('digest'));
    else if (command === 'lifecycle-recover')
      result = await recoverServiceUpdate(
        host,
        parseNodeInput(file(required('receipt'))),
        parseNodeInput(file(required('evidence'))),
        required('confirm-backup-restore'),
      );
    else
      result = await releaseObservedService(
        host,
        parseNodeInput(file(required('receipt'))),
        parseNodeInput(file(required('evidence'))),
      );
  } else if (command === 'node-runtime-plan') {
    const source = values.get('source') ?? resolve(fileURLToPath(new URL('..', import.meta.url)));
    const home = values.get('home') ?? dataHome();
    const nodePath = values.get('node') ?? process.execPath;
    result = await planNodeRuntime(
      {
        home,
        source,
        nodePath,
        ...(values.has('target-version') ? { targetVersion: values.get('target-version')! } : {}),
      },
      async (program, cmdArgs) => {
        try {
          const out = await runner({ program, args: cmdArgs, timeoutMs: 5000, maxBytes: 4096 });
          return { status: 0, out, err: '' };
        } catch (e) {
          return { status: 1, out: '', err: e instanceof Error ? e.message : 'Command failed.' };
        }
      },
    );
  } else if (command === 'node-runtime-activate') {
    const source = values.get('source') ?? resolve(fileURLToPath(new URL('..', import.meta.url)));
    const home = values.get('home') ?? dataHome();
    const confirmChoice = required('confirm-choice') as 'install-nerv-managed' | 'upgrade-nerv-managed';
    result = await activateManagedNodeRuntime(
      {
        home,
        source,
        candidateBinary: required('binary'),
        version: required('version'),
        confirmChoice,
      },
      async (program, cmdArgs) => {
        try {
          const out = await runner({ program, args: cmdArgs, timeoutMs: 5000, maxBytes: 4096 });
          return { status: 0, out, err: '' };
        } catch (e) {
          return { status: 1, out: '', err: e instanceof Error ? e.message : 'Command failed.' };
        }
      },
    );
  } else if (command === 'node-runtime-recover') {
    result = recoverManagedNodeRuntime(values.get('home') ?? dataHome());
  } else if (command === 'update-check') {
    let runningRevision: string | null = null;
    try {
      const home = dataHome();
      const config = readConfig(home);
      const token = readToken(home);
      const r = await fetch(`http://127.0.0.1:${config.port}/api/doctor`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(1500),
      });
      if (r.ok) {
        const body = (await r.json()) as { build?: { commit?: unknown } };
        if (typeof body.build?.commit === 'string') runningRevision = body.build.commit;
      }
    } catch {
      /* stopped or uninitialized profile: runningRevision stays null */
    }
    result = await checkUpdateAvailability({
      channel: values.get('channel'),
      offline: switches.has('offline'),
      runningRevision,
    });
  } else if (command === 'upgrade-rehearse') result = await rehearseUpgrade(required('backup'));
  else if (command === 'lifecycle-plan') result = lifecyclePlan(parseNodeInput(file(required('input'))));
  else if (command === 'lifecycle-recovery-check')
    result = {
      execution: 'none',
      decision: lifecycleRecovery(
        parseNodeInput(file(required('receipt'))),
        parseNodeInput(file(required('evidence'))),
      ),
    };
  else if (command === 'discover') {
    const sources: NodeCandidate[][] = [];
    if (values.has('inventory')) sources.push(inventoryCandidates(parseNodeInput(file(required('inventory')))));
    if (values.has('ssh-config')) sources.push(sshCandidates(file(required('ssh-config'))));
    if (values.has('tailscale')) sources.push(tailscaleCandidates(parseNodeInput(file(required('tailscale')))));
    if (switches.has('tailscale-live'))
      sources.push(
        tailscaleCandidates(
          parseNodeInput(
            await runner({
              program: 'tailscale',
              args: ['status', '--json'],
              timeoutMs: 5000,
              maxBytes: NODE_INVENTORY_BYTES,
            }),
          ),
        ),
      );
    if (values.has('registry'))
      sources.push(registryCandidates(parseNodeInput(file(required('registry'))), required('root-key')));
    else if (values.has('root-key')) throw Error('--root-key needs --registry.');
    if (!sources.length) throw Error('Select a discovery source; no network range is scanned automatically.');
    result = {
      version: 1,
      candidates: mergeCandidates(...sources),
      trust: 'Discovery does not enroll a host or establish reachability.',
    };
  } else if (command === 'inspect') {
    if (switches.has('local')) {
      if (values.has('ssh') || values.has('user') || values.has('port')) throw Error('Choose local or SSH inspection.');
      result = await inspectLocalNode(runner);
    } else
      result = await inspectNode(
        nodeTarget({
          host: required('ssh'),
          ...(values.has('user') ? { user: values.get('user') } : {}),
          port: values.has('port') ? Number(values.get('port')) : 22,
        }),
        runner,
      );
  } else if (command === 'plan') {
    const revision = required('revision');
    if (!/^[a-f0-9]{40}$/.test(revision)) throw Error('Pin the full 40-character NERV commit ID.');
    let declaration: unknown;
    try {
      declaration = parseNodeInput(
        await runner({
          program: 'git',
          args: ['-C', fileURLToPath(new URL('..', import.meta.url)), 'show', revision + ':shared/node-bootstrap.json'],
          timeoutMs: 5000,
          maxBytes: 16384,
        }),
      );
    } catch {
      throw Error(
        'Pinned source must declare bootstrap protocol 1; select a compatible NERV commit available in this source checkout.',
      );
    }
    if (
      !declaration ||
      typeof declaration !== 'object' ||
      Array.isArray(declaration) ||
      (declaration as Record<string, unknown>).version !== 1 ||
      (declaration as Record<string, unknown>).initNoModelSetup !== true ||
      (declaration as Record<string, unknown>).freshInit !== true
    )
      throw Error('Pinned source does not support model-free bootstrap protocol 1.');
    result = bootstrapPlan(parseNodeInput(file(required('inspection'))), {
      sourceProtocol: 1,
      additionalProfile: switches.has('additional-profile'),
      revision,
      checkout: required('checkout'),
      home: required('home'),
      base: { id: required('base'), name: required('name') },
      installService: switches.has('service'),
    });
  }
  if (['apply', 'status', 'release'].includes(command))
    result = await bootstrapOperation(
      parseNodeInput(file(required('plan'))),
      command as 'apply' | 'status' | 'release',
      {
        confirm: values.get('confirm'),
        reason: values.get('reason'),
        confirmedStopped: switches.has('confirmed-stopped'),
      },
      runner,
    );
  // B-063: an inspection with a Node.js older than engines.node is saved as evidence, then the command fails.
  const tooOld = command === 'inspect' ? nodeBelowRequirement((result as { node: string }).node) : undefined;
  if (values.has('out')) {
    writeFileSync(required('out'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    if (tooOld) throw Error(`${tooOld} The inspection was saved to ${required('out')}; no installation was requested.`);
    return {
      saved: required('out'),
      execution:
        command === 'lifecycle-apply'
          ? 'performed-or-cached'
          : command === 'lifecycle-release' || command === 'lifecycle-recover'
            ? 'journal-reconciliation'
            : command === 'upgrade-rehearse'
              ? 'rehearsal-only'
              : 'none',
    };
  }
  if (tooOld) throw Error(`${tooOld} No installation was requested.`);
  return result;
}
