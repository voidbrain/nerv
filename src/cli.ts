#!/usr/bin/env -S node --use-system-ca
import { FinishedFolders, finishedFolders } from './finished-folders.ts';
import { gitFolders } from './git-panel.ts';
import { readModelLists } from './model-discovery.ts';
import { provideModelLists } from './runner-models.ts';
import { DatabaseSync } from 'node:sqlite';
import { databaseInUse } from './database-in-use.ts';
import { CommonSettings, commonSettingsPort, commonSettingsService } from './common-settings.ts';
import { createStatusReader } from './service-status.ts';
import { decideApproval } from './coding-job-start.ts';
import { offersOn } from './modules.ts';
import { readHostUsage } from './host-usage.ts';
import { phoneBaseFor, tryRunCliCommand } from './cli-commands.ts';
import { servedHostNames } from './host-check.ts';
import { tailnetBase, tailnetNames } from './pairing-qr.ts';
import { createAgentRunner } from './coding-agents.ts';
import { runKajiCommand, runKajiPromoteCommand } from './cli-kaji.ts';
import { startSnapshots } from './snapshots.ts';

import { createPeerHandlers } from './peer-handlers.ts';
import { validChatConversation } from './request-queue.ts';
import { buildProjectReport, fetchIntoQuarantine } from './quarantine.ts';
import { runResumeEngineTick } from './resume-intent.ts';
import { createHeadlessResumeDeps, stopWithCommand, type HeadlessResumeTarget } from './headless-resume.ts';
import { runCardCopyRule, type CopyRule } from './storage-copy.ts';
import { onStopSignal } from './stop-signals.ts';
import { lookAgain } from './agy-leftovers.ts';
import { startAgyUsage } from './agy-usage.ts';
import { sliceModelWithProfile, underTestRunner, type SlicerProfile } from './slicer.ts';
import {
  buildHarnessPushProposal,
  runCodingJobInWorktree,
  runHarnessJobInWorktree,
  type AllowedCodingRepo,
} from './coding-job.ts';
import { defaultAutoUpdatePolicy } from './update-policy.ts';
import { startAutoUpdateScheduler, UPDATE_SCHEDULE_FILE, updateScheduleFile } from './update-scheduler.ts';
import { newestGreenRevision } from './update-green.ts';
import { buildInfo, checkRevisionSkew, type BuildInfo } from './build.ts';
import type { UpdateControl } from './server-update.ts';
import { clickNamedControl } from './browser-control.ts';
import { createCdpBrowserDriver, createCdpPageReader } from './browser-cdp-driver.ts';
import { assertDiyfpvBuildLink, DIYFPV_BUILDER_ORIGIN, parseDiyfpvBuild } from './diyfpv-build.ts';
import { clickDesktopControl } from './desktop-control.ts';
import { desktopDriverFor } from './desktop-macos-driver.ts';
import { appWorkflowPlanHash, parseAppWorkflowPlan, runAppWorkflow } from './app-workflow.ts';
import { createMacAppWorkflowDriver } from './app-workflow-macos.ts';

import { SeatPool } from './seat-pool.ts';

import { assertRootMigrationReady, rootMigrationCommand } from './root-migration.ts';
import { formatCommandHelp, formatHelp } from './cli-help.ts';
import { formatEpisodes } from './memory.ts';
import { nodesCommand } from './nodes-cli.ts';
import { placementEvidence, placementReport } from './placement-report.ts';
import { backupCommand } from './backup-cli.ts';
import { storeReceived } from './offhost.ts';
import { admitPartTransfer, completeRemotePrint, receivePartTransfer } from './print-transfer.ts';
import { readBasePrinter } from './printer-lan.ts';
import { answerPrinterPause, askRemotePause } from './printer-control.ts';
import { answerPrinterAsk, askRemotePrinter } from './printer-status.ts';

import { checkUpdateAvailability } from './update-availability.ts';
import { checkCoordinatorLiveness } from './coordinator-liveness.ts';

import { spawnSync } from 'node:child_process';

import { join, resolve } from 'node:path';
import { AUTH_FAILURES_FILE, authFailures } from './auth-failures.ts';
import { appsApi } from './apps-api.ts';
import { IdleWatch } from './apps-idle.ts';
import { AppRunner } from './apps-launchd.ts';
import { appsPlace } from './apps.ts';
import { attackAlerts } from './attack-alerts.ts';

import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Store, settledOutcome } from './store.ts';
import type { ActionDetail, SortieSummary } from './ledger.ts';
import type { SortieEvent } from './events.ts';
import { makeServer } from './server.ts';
import {
  claudeJobLimitUsd,
  dataHome,
  databasePath,
  initialize,
  pinKajiRoot,
  readConfig,
  writeSettingsInForce,
  clearSettingsInForce,
  readScrolls,
  readSeatKey,
  readTelegramToken,
  readToken,
  setting,
  type Base,
  setUpdatePolicy,
} from './config.ts';

import { TelegramApi, TelegramChannel, telegramBase } from './telegram.ts';
import {
  chronicleDays,
  composeChronicle,
  composeEvaChronicle,
  composeEvaChronicleWithStored,
  dashboardChronicleEntries,
  ensureEvaChronicleDay,
  gatherMilestones,
  retellChronicleDayWithPilot,
} from './chronicle.ts';
import { composeBrief, gatherBrief } from './brief.ts';
import { MAIN_SILENCE_MS } from './main-watcher.ts';
import { failureTracker, FAILURES_FILE } from './failure-tracker.ts';
import { KajiLink, PRINT_COLOUR_FEATURE, PRINT_LABELS_FEATURE } from './kaji-link.ts';
import {
  coordinatorChannelAuthority,
  coordinatorLeaseService,
  coordinatorTelegramContinuity,
} from './coordinator-serve.ts';
import { assertNoPromotionInProgress } from './coordinator-promote.ts';
import {
  guardLocalService,
  linuxServiceHost,
  macServiceHost,
  windowsServiceHost,
  serviceNodeWarning,
  type ServiceHost,
  command as runCommand,
} from './node-lifecycle-execution.ts';
import { ROOT_KEY_FILE, baseKey, createRootKey, fingerprint } from './kaji.ts';
import { lastingNode, launcherCheck, rotateServiceLogs, serviceCommand } from './service.ts';
import { installFolder, runningCheckout, serviceSource } from './install-source.ts';
import { hasProgram } from './terminal-agents.ts';
import { terminalFirstLine } from './terminal-first-line.ts';
import { terminalGuard } from './terminal-guard.ts';
import { startLaunchdHost } from './terminal-host-link.ts';
import { terminalPackageInstalled } from './terminal-host.ts';
import { usesHostJob } from './terminal-launchd.ts';
import { filesApart } from './files.ts';
import { terminalFolders, Terminals } from './terminals.ts';
import { homedir, networkInterfaces } from 'node:os';
import { startUpdaterJob } from './updater-job.ts';
import { reportUpdaterResult } from './updater-result.ts';
import { listenPanel, makePanelServer, panelAddress } from './panel-server.ts';
import { serviceMove } from './install-move-cli.ts';
import { updateCommand } from './update-cli.ts';
import { updateResolves } from './lifecycle-unresolved-stop.ts';
import { initializeNativeTLS, loadNativeTLS, nativeAdmin, NativeAuth, type Invitation } from './native-auth.ts';
import { Runtime, type ChatReply } from './runtime.ts';

import { MODEL_TIMEOUT_MS } from './model.ts';
import { MAX_STEPS } from './misato.ts';
import { OLLAMA_URL } from './model-setup.ts';
import { setupAtInit } from './model-setup-store.ts';
const [command, ...args] = process.argv.slice(2);
/** --base NERV-02 --name "Tabgha" (both, or neither). */
function baseFlags(list: string[]): Base | undefined {
  const at = (flag: string) => {
    const i = list.indexOf(flag);
    return i >= 0 ? list[i + 1] : undefined;
  };
  const id = at('--base'),
    name = at('--name');
  if (id === undefined && name === undefined) return undefined;
  if (!id || !name) throw new Error('Give both --base ID and --name "Name".');
  return { id: id.toUpperCase(), name };
}
/** A secret typed without echo (or one line from stdin with --passphrase-stdin, for scripts and tests). Never from argv or env. */
/** After a change: the running service re-reads its models in place; when it is not running, the change waits for its start. */
async function reloadIfRunning(homeDir: string, port: number): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${port}/api/models/reload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${readToken(homeDir)}` },
  }).catch(() => undefined);
  if (!response)
    return 'The NERV service is not running: the change applies when it starts. Start it with: nerv launch';
  const value = (await response.json()) as { error?: string; kept?: boolean };
  return response.ok
    ? 'The running service now uses it.'
    : `The running service refused it: ${value.error ?? 'reload failed'}${value.kept ? ' (it keeps the previous settings)' : ''}.`;
}
async function readSecret(prompt: string): Promise<string> {
  if (args.includes('--passphrase-stdin') || args.includes('--stdin')) {
    let data = '';
    for await (const chunk of process.stdin) data += chunk;
    return data.split(/\r?\n/)[0] ?? '';
  }
  if (!process.stdin.isTTY)
    throw new Error('A passphrase is needed: run this in a terminal (or pass --passphrase-stdin).');
  process.stdout.write(prompt);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise((done, fail) => {
    let value = '';
    const onData = (b: Buffer) => {
      for (const c of b.toString('utf8')) {
        if (c === '\r' || c === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          done(value);
          return;
        }
        if (c === '\u0003') {
          process.stdin.setRawMode(false);
          process.stdout.write('\n');
          fail(new Error('Cancelled.'));
          return;
        }
        if (c === '\u007f' || c === '\b') value = value.slice(0, -1);
        else value += c;
      }
    };
    process.stdin.on('data', onData);
  });
}
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
/** Mints a one-use login code from the running service and opens (or prints) the page signed in. */
async function openPage(home: string, page: '/' | '/full' | '/dashboard/', print: boolean) {
  const config = readConfig(home);
  const response = await fetch(`http://127.0.0.1:${config.port}/api/session/codes`, {
    method: 'POST',
    headers: { authorization: `Bearer ${readToken(home)}` },
  }).catch(() => {
    throw new Error('NERV Agency is not running: start it with serve, launch or service start.');
  });
  const value = (await response.json()) as { code?: string; error?: string };
  if (!response.ok || !value.code) throw new Error(value.error ?? 'Could not create a login code.');
  const url = `http://127.0.0.1:${config.port}${page}#code=${value.code}`;
  // Windows: `start` is a cmd built-in; its first quoted argument is a window title, hence the empty string.
  const [opener, openArgs] = print
    ? [undefined, []]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'linux'
        ? ['xdg-open', [url]]
        : process.platform === 'win32'
          ? ['cmd', ['/c', 'start', '', url]]
          : [undefined, []];
  if (opener) {
    const run = spawnSync(opener, openArgs, { stdio: 'ignore' });
    if (run.status !== 0) console.log(url);
  } else console.log(url);
}
let store: Store | undefined;
let running = false;
try {
  const home = dataHome();
  provideModelLists(() => readModelLists(home)); // F-259-T03
  // F-016-T17 fourth review: while a promotion is unfinished no command opens the store (it would create or write
  // an empty nerv.sqlite mid-swap); only kaji promote resumes it, and help and service still answer.
  if (!(command === 'kaji' && args[0] === 'promote') && !['help', 'service', undefined].includes(command))
    assertNoPromotionInProgress(home);
  if (!['root-migration', 'nodes', 'help'].includes(command ?? 'help')) assertRootMigrationReady(home);
  if (
    !['nodes', 'help', 'backup'].includes(command ?? 'help') &&
    !(command === 'root-migration' && args[0] !== 'apply') &&
    !(command === 'service' && args[0] === 'status')
  )
    await guardLocalService(
      home,
      command === 'serve' || command === 'launch',
      command === 'service',
      command === 'update' ? updateResolves(args) : undefined,
    );
  if (command === 'root-migration') {
    console.log(JSON.stringify(await rootMigrationCommand(home, args), null, 2));
  } else if (command === 'backup') {
    await backupCommand(home, args, { readSecret, flag });
  } else if (command === 'nodes') {
    const result = await nodesCommand(args);
    console.log(JSON.stringify(result, null, 2));
    if (
      result &&
      typeof result === 'object' &&
      'state' in result &&
      !['completed', 'released', 'absent'].includes(String(result.state))
    )
      process.exitCode = 1;
  } else if (command === 'init') {
    initialize(home, baseFlags(args), args.includes('--fresh'));
    const b = readConfig(home).base;
    console.log(`NERV Agency configured: ${home} · base ${b.id} · ${b.name}\nAccess token: ${join(home, 'token')}`);
    console.log(
      args.includes('--no-model-setup')
        ? 'Automatic model setup skipped; model routes were left unchanged.'
        : await setupAtInit(home, readConfig(home).models, setting('OLLAMA') ?? OLLAMA_URL),
    );
  } else if (command === 'native-init') {
    initialize(home);
    initializeNativeTLS(home);
    console.log('Native TLS configured. Restart NERV Agency, then run pair.');
  } else if (command === 'placement') {
    const sub = args[0];
    const file = args[1];
    if (!['plan', 'run', 'report'].includes(sub ?? '') || !file || (sub === 'run' && !args.includes('--execute')))
      throw new Error(
        'Usage: nerv placement plan PROBE.json | nerv placement run PROBE.json --execute | nerv placement report EVIDENCE.json',
      );
    let probe: unknown;
    try {
      probe = JSON.parse(readFileSync(resolve(file), 'utf8'));
    } catch {
      throw new Error(`Placement ${sub === 'report' ? 'evidence' : 'probe'} must be a readable JSON file.`);
    }
    if (sub === 'report') console.log(JSON.stringify(placementReport(placementEvidence(probe)), null, 2));
    else {
      const config = readConfig(home);
      const response = await fetch(`http://127.0.0.1:${config.port}/api/placement/${sub}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${readToken(home)}`, 'content-type': 'application/json' },
        body: JSON.stringify(sub === 'run' ? { ...(probe as object), confirmExecute: true } : probe),
      }).catch(() => {
        throw new Error('NERV Agency is not running: start it with serve or service start.');
      });
      const value = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(value.error ?? 'Placement request failed.');
      console.log(JSON.stringify(value, null, 2));
    }
  } else if (command === 'pair' && args.includes('--panel')) {
    // F-011-T08: what the panel may do is chosen here; NAME again replaces the panel that had it.
    const name = flag('--panel');
    // The Wi-Fi or cable before a virtual machine's bridge or a VPN's tunnel.
    const own = Object.entries(networkInterfaces())
      .flatMap(([port, all]) => (all ?? []).map((a) => ({ ...a, real: /^(en|eth|wl)/.test(port) })))
      .filter((a) => a.family === 'IPv4' && !a.internal && panelAddress(a.address))
      .sort((a, b) => Number(b.real) - Number(a.real))[0]?.address;
    const host = flag('--host') ?? own;
    // Every word is checked: a mistyped --read-only must not make a panel that may do more.
    const more = (['queues', 'resume'] as const).filter((s) => args.includes(`--${s}`));
    if (
      !name ||
      !/^--panel\n[^-\n].*(\n--(read-only|queues|resume)|\n--host\n[^-\n].*)*$/.test(args.join('\n')) ||
      (args.includes('--read-only') && more.length)
    )
      throw new Error('Usage: pair --panel NAME [--read-only | --queues --resume] [--host ADDRESS]');
    if (!host || !/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(host))
      throw new Error("Give this computer's address on the home network: --host ADDRESS.");
    const config = readConfig(home);
    if (!config.panel)
      throw new Error('The panel link is off: add "panel": {"port": 4320} to config.json and restart.');
    const invitation = (await nativeAdmin(
      home,
      config.nativePort ?? 4319,
      readToken(home),
      '/api/pairing/panel-tickets',
      'POST',
      { label: name, scopes: args.includes('--read-only') ? ['read'] : ['read', 'decide', 'ask', ...more] },
    )) as { ticket: string; port: number; fingerprint: string };
    console.log(
      'Private invitation (expires in 2 minutes; paste only into the panel):\n' +
        `nerv1:${host}:${invitation.port}:${invitation.fingerprint}:${invitation.ticket}`,
    );
  } else if (['pair', 'clients', 'revoke'].includes(command ?? '')) {
    const config = readConfig(home);
    const path =
      command === 'pair'
        ? '/api/pairing/tickets'
        : command === 'clients'
          ? '/api/clients'
          : '/api/clients/' + encodeURIComponent(args[0] ?? '');
    const value = await nativeAdmin(
      home,
      config.nativePort ?? 4319,
      readToken(home),
      path,
      command === 'pair' ? 'POST' : command === 'revoke' ? 'DELETE' : 'GET',
      command === 'pair' ? { label: args[0] ?? 'NERV Agency Menu Bar' } : undefined,
    );
    if (command === 'pair') {
      const invitation = value as Invitation;
      console.log(
        'Private invitation (expires in 2 minutes; paste only into the NERV Agency companion):\n' +
          Buffer.from(JSON.stringify(invitation)).toString('base64url'),
      );
    } else console.log(JSON.stringify(value, null, 2));
  } else if (command === 'service' && args[0] === 'move') await serviceMove(args.slice(1), home);
  else if (command === 'update') await updateCommand(args, home);
  else if (command === 'service') {
    if (!(await serviceCommand(args[0] ?? '', home))) process.exitCode = 1;
  } else if (await tryRunCliCommand(command, args, home, { readSecret, openPage, reloadIfRunning, flag })) {
    // Handled by cli-commands.ts
  } else if (!command || command === 'help') {
    const detail = args[0] ? formatCommandHelp(args[0]) : undefined;
    if (args[0] && !detail) throw new Error(`Unknown command: ${args[0]}. Run nerv help for the list.`);
    console.log(detail ?? formatHelp(Math.min(process.stdout.columns || 100, 100)));
  } else if (command === 'kaji' && args[0] === 'promote') {
    // F-016-T17 third review: kaji promote never opens a Store first (that would create an empty nerv.sqlite in
    // the middle of an interrupted swap).
    await runKajiPromoteCommand(args, home, readConfig(home), { flag });
  } else {
    const config = readConfig(home);
    const scrolls = readScrolls(home);
    if (command !== 'serve' && command !== 'launch') store = new Store(databasePath(home), scrolls, { home });
    const local = () => store!;
    switch (command) {
      case 'remind':
        console.log(JSON.stringify(local().add(args[0] ?? '', args[1] ?? ''), null, 2));
        break;
      case 'list':
        console.log(JSON.stringify(local().list(), null, 2));
        break;
      case 'cancel':
        if (!local().cancel(args[0] ?? '')) throw new Error('No pending reminder with that ID.');
        console.log('Cancelled.');
        break;
      case 'memory': {
        // The owner's direct control of Lilith: facts added here are active at once; every change keeps its history.
        const m = local().memory;
        const [sub, id, ...rest] = args;
        if (sub === 'list' || !sub) {
          const facts = m.list();
          console.log(
            facts.length
              ? facts
                  .map((f) => `${f.id.slice(0, 8)}  ${f.text}  (${f.source}${f.shareable ? ', shareable' : ''})`)
                  .join('\n')
              : 'No facts yet.',
          );
        } else if (sub === 'episodes') {
          console.log(
            formatEpisodes(
              m.recallableEpisodes(),
              m.episodes(100).filter((e) => e.forgotten),
            ),
          );
        } else if (sub === 'forget-episode' || sub === 'restore-episode') {
          const forget = sub === 'forget-episode';
          const match = m.episodes(100).filter((e) => e.id.startsWith(id ?? '-') && !!e.forgotten !== forget);
          if (match.length !== 1)
            throw new Error(
              match.length
                ? 'Several episodes start with that id; give more of it.'
                : `No ${forget ? 'recallable' : 'forgotten'} episode with that id (see memory episodes).`,
            );
          const e = match[0]!;
          if (forget) m.forgetEpisode(e.id, 'owner');
          else m.restoreEpisode(e.id, 'owner');
          console.log(`${forget ? 'Forgot' : 'Restored'} episode ${e.id.slice(0, 8)}.`);
        } else if (sub === 'add') {
          const f = m.add([id, ...rest].join(' '), 'owner');
          console.log(`Remembered ${f.id.slice(0, 8)}: ${f.text}`);
        } else {
          const match = m.list(200).filter((f) => f.id.startsWith(id ?? '-'));
          if (match.length !== 1)
            throw new Error(
              match.length
                ? 'Several facts start with that id; give more of it.'
                : 'No active fact with that id (see memory list).',
            );
          const f = match[0]!;
          if (sub === 'forget') {
            m.forget(f.id, 'owner');
            console.log(`Forgot ${f.id.slice(0, 8)}.`);
          } else if (sub === 'edit') {
            const e = m.edit(f.id, rest.join(' '), 'owner');
            console.log(`Updated ${f.id.slice(0, 8)}: ${e?.text}`);
          } else if (sub === 'history')
            console.log(
              m
                .historyOf(f.id)
                .map((h) => `${h.created}  ${h.kind}  ${h.source}  ${h.text}`)
                .join('\n'),
            );
          else
            throw new Error(
              'Usage: memory list | add "fact" | edit ID "fact" | forget ID | history ID | episodes | forget-episode ID | restore-episode ID',
            );
        }
        break;
      }
      case 'key': {
        // key init [--out PATH]: creates the Key of Nebuchadnezzar on the owner's main base and pins its public half here.
        if (args[0] !== 'init') throw new Error('Usage: key init [--out PATH]');
        if (config.kaji?.root)
          throw new Error(
            'A root is already pinned and is never overwritten; use root-migration rather than key init to replace it.',
          );
        const out = flag('--out') ?? join(home, ROOT_KEY_FILE);
        if (existsSync(out)) throw new Error(`A key file already exists at ${out}; it is never overwritten.`);
        const pass = await readSecret('New passphrase for the Key of Nebuchadnezzar (12+ characters): ');
        if (!args.includes('--passphrase-stdin') && pass !== (await readSecret('Repeat it: ')))
          throw new Error('The two passphrases differ.');
        const key = createRootKey(pass);
        writeFileSync(out, key.file, { mode: 0o600 });
        chmodSync(out, 0o600);
        pinKajiRoot(home, key.publicKey);
        console.log(
          `Key of Nebuchadnezzar created: ${out}\nRoot fingerprint: ${fingerprint(key.publicKey)}\nKeep a second copy offline (for example on a USB stick) and the passphrase somewhere safe: without them no new base can be enrolled. It is never sent over the Kaji line.`,
        );
        break;
      }
      case 'workers': {
        if (args[0] === 'cancel') {
          const id = args[1] ?? '',
            owner = local().workerJobs.owner(id);
          if (!owner) throw new Error('No worker receipt with that ID.');
          console.log(
            JSON.stringify(
              local().cancelWorker(owner, id, flag('--reason') ?? 'Owner requested cancellation', 'cli'),
              null,
              2,
            ),
          );
        } else if (args[0] === 'cancel-outbox') {
          local().cancelWorkerOutbox(args[1] ?? '', flag('--reason') ?? 'Owner requested cancellation');
          console.log('Remote cancellation recorded; this does not prove the destination stopped.');
        } else if (args[0] === 'held') {
          console.log(
            JSON.stringify(local().heldWorkerOutbox(args[1] === undefined ? undefined : Number(args[1])), null, 2),
          );
        } else if (args[0] === 'retry-outbox' || args[0] === 'abandon-outbox') {
          if (!args[1]) throw new Error('A held request ID is required.');
          local().reconcileWorkerOutbox(
            args[1],
            args[0] === 'retry-outbox' ? 'retry' : 'abandon',
            flag('--reason') ?? '',
            args.includes('--confirmed-not-run'),
          );
          console.log('Legacy request reconciliation recorded.');
        } else if (args[0] === 'history') {
          console.log(
            JSON.stringify(local().workerJobs.history(args[1] === undefined ? undefined : Number(args[1])), null, 2),
          );
        } else if (args[0] === 'result') {
          console.log(
            JSON.stringify(
              local().workerJobs.receipt(args[1] ?? '') ?? { error: 'No worker receipt with that ID.' },
              null,
              2,
            ),
          );
        } else if (args[0] === 'pending') {
          const before = args[1] === undefined ? undefined : Number(args[1]);
          console.log(JSON.stringify(local().workerJobs.pending(before), null, 2));
        } else if (args[0] === 'release') {
          const reason = flag('--reason');
          if (!args[1] || !reason || !args.includes('--confirmed-stopped'))
            throw new Error('Use workers release ID --confirmed-stopped --reason "verified how it stopped".');
          local().releaseWorker(args[1], reason, true);
          console.log(
            'Resource released after owner confirmation. The old request will never be executed again; its effects were not assumed undone.',
          );
        } else
          throw new Error(
            'Use workers pending/history [BEFORE-FENCE], held [BEFORE-SEQUENCE], result ID, retry-outbox/abandon-outbox ID --reason TEXT, or workers release ID --confirmed-stopped --reason "evidence".',
          );
        break;
      }
      case 'kaji':
        await runKajiCommand(args, home, local(), config, { readSecret, flag });
        break;
      case 'brief':
        console.log(
          composeBrief({
            now: new Date(),
            timeZone: config.timeZone,
            language: config.language,
            base: config.base.name,
            ...(await gatherBrief(local(), new Date(Date.now() - 86_400_000))),
          }),
        );
        break;
      case 'chronicle': {
        // The Simple or Eva chronicle, from recorded milestones only; DAYS limits it to the last N days (default 30).
        const eva = args.includes('--eva');
        const pilotRetell = args.includes('--pilot');
        const asJson = args.includes('--json');
        const langIdx = args.indexOf('--lang');
        const langFlag = langIdx >= 0 ? args[langIdx + 1] : undefined;
        if (langIdx >= 0 && langFlag !== 'it' && langFlag !== 'en')
          throw new Error('Usage: chronicle [DAYS] [--eva] [--lang it|en] [--rewrite YYYY-MM-DD]');
        const language: 'it' | 'en' = langFlag === 'it' || langFlag === 'en' ? langFlag : config.language;
        const rewriteIdx = args.indexOf('--rewrite');
        const rewriteDay = rewriteIdx >= 0 ? args[rewriteIdx + 1] : undefined;
        if (rewriteIdx >= 0 && (!eva || !rewriteDay || !/^\d{4}-\d{2}-\d{2}$/.test(rewriteDay)))
          throw new Error('Usage: chronicle [DAYS] --eva --rewrite YYYY-MM-DD [--lang it|en]');
        const skipIdx = new Set<number>();
        if (langIdx >= 0) {
          skipIdx.add(langIdx);
          skipIdx.add(langIdx + 1);
        }
        if (rewriteIdx >= 0) {
          skipIdx.add(rewriteIdx);
          skipIdx.add(rewriteIdx + 1);
        }
        const dayArg = args.find((a, i) => !skipIdx.has(i) && a !== '--eva' && a !== '--pilot' && a !== '--json');
        const days = dayArg === undefined ? 30 : Number(dayArg);
        if (!Number.isSafeInteger(days) || days < 1 || days > 3660)
          throw new Error('Usage: chronicle [DAYS] [--eva] (1–3660)');
        const grouped = chronicleDays(
          gatherMilestones(local().db, config.kaji?.root),
          config.timeZone,
          new Date(Date.now() - days * 86_400_000),
        );
        if (asJson) {
          console.log(
            JSON.stringify(dashboardChronicleEntries(grouped, language, eva ? 'Eva' : 'Simple', local().db), null, 2),
          );
        } else if (eva && rewriteDay) {
          const target = grouped.find((d) => d.day === rewriteDay);
          if (!target) throw new Error(`No recorded milestones for ${rewriteDay}.`);
          const entry = await ensureEvaChronicleDay(
            local().db,
            target,
            async () => composeEvaChronicle([target], language),
            language,
            { overwrite: true, model: 'template' },
          );
          console.log(entry.text);
        } else if (eva && pilotRetell && grouped.length) {
          const retold = await Promise.all(
            grouped.map((d) =>
              retellChronicleDayWithPilot(d, async () => composeEvaChronicle([d], language), language),
            ),
          );
          console.log(retold.map((r) => r.text).join('\n\n'));
        } else if (eva) {
          console.log(composeEvaChronicleWithStored(grouped, language, local().db));
        } else {
          console.log(composeChronicle(grouped, language));
        }
        break;
      }
      case 'tick':
        console.log(JSON.stringify({ delivered: local().tick() }));
        break;
      case 'inbox':
        console.log(JSON.stringify(local().inbox(), null, 2));
        break;
      case 'approvals':
        console.log(JSON.stringify(local().approvals(), null, 2));
        break;
      case 'approve':
      case 'reject':
        // F-090-T08: a coding job's card is decided by the service, so the job runs there, not in this process.
        console.log(
          JSON.stringify(
            await settledOutcome(
              (await decideApproval(local(), args[0] ?? '', command, async (id, decision) => {
                const response = await fetch(`http://127.0.0.1:${config.port}/api/approvals/${id}`, {
                  method: 'POST',
                  headers: { authorization: `Bearer ${readToken(home)}`, 'content-type': 'application/json' },
                  body: JSON.stringify({ decision }),
                }).catch(() => {
                  throw new Error(
                    'A coding job runs in the service: start NERV Agency (serve or service start) first.',
                  );
                });
                const value = (await response.json()) as { error?: string };
                if (!response.ok) throw new Error(value.error ?? 'Decision failed.');
                return value;
              })) as Parameters<typeof settledOutcome>[0],
            ),
            null,
            2,
          ),
        );
        break;
      case 'events':
        console.log(JSON.stringify(local().events(args[0] ?? ''), null, 2));
        break;
      case 'spear':
        console.log(JSON.stringify(local().spear(args[0] ?? '', args[1] ?? 'cli'), null, 2));
        break;
      case 'services': {
        // F-165-T01: the public status of outside services (GitHub, Anthropic, …), read-only, no credentials.
        for (const s of await createStatusReader().read())
          console.log(`${s.name.padEnd(10)} ${s.state.padEnd(8)} ${s.description ?? 'no answer from its status page'}`);
        break;
      }
      case 'doctor': {
        let runningBuild: BuildInfo = buildInfo();
        // B-148: MCP servers are started by the service, with its PATH, so only the service can say whether they start.
        let mcp: unknown = 'not checked: the service is not running here';
        // F-092-T05: Accessibility is granted to the service's node, so only the service can say whether it holds it.
        let desktopControl: unknown = 'not checked: the service is not running here';
        // F-144-T05: the local model's time to first token, cold and warm, lives in the running service's brain.
        let firstToken: unknown = 'not checked: the service is not running here';
        // F-204-T01: the service fetches the Coordinator's checkout; without it, main as last fetched.
        let coordinator: unknown;
        try {
          const res = await fetch(`http://127.0.0.1:${config.port}/api/doctor`, {
            headers: { authorization: `Bearer ${readToken(home)}` },
            signal: AbortSignal.timeout(5000),
          });
          if (res.ok) {
            const live = (await res.json()) as {
              build?: BuildInfo;
              mcp?: unknown;
              desktopControl?: unknown;
              firstToken?: unknown;
              coordinator?: unknown;
            };
            if (live.build) runningBuild = live.build;
            if (live.coordinator !== undefined) coordinator = live.coordinator;
            if (live.firstToken !== undefined) firstToken = live.firstToken;
            if (live.mcp !== undefined) mcp = live.mcp;
            if (live.desktopControl !== undefined) desktopControl = live.desktopControl;
          }
        } catch {
          /* service not running locally: compare against local buildInfo */
        }
        if (coordinator === undefined && config.solution?.checkout)
          coordinator = await checkCoordinatorLiveness(config.solution.checkout, { fetch: false });
        console.log(
          JSON.stringify(
            {
              node: process.version,
              home,
              port: config.port,
              language: config.language,
              timeZone: config.timeZone,
              hostTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              build: runningBuild,
              revisionSkew: checkRevisionSkew(runningBuild),
              ...local().doctor(),
              mcp,
              desktopControl,
              firstToken,
              update: await checkUpdateAvailability({ offline: true }),
              ...(coordinator ? { coordinator } : {}),
              // B-169-T03: the `nerv` on PATH runs the installed copy, or a warning and the one command that fixes it.
              nervCommand: launcherCheck(process.platform, {
                userHome: homedir(),
                home,
                source: serviceSource({ userHome: homedir() }),
                node: process.execPath,
                pathEnv: process.env.PATH ?? '',
              }),
              // B-539: only when the installed service runs a Node that is gone or that a Homebrew upgrade removes.
              serviceNode: serviceNodeWarning(process.platform, {
                userHome: homedir(),
                home,
                source: serviceSource({ userHome: homedir() }),
              }),
              delivery: 'Durable local inbox; phone notifications not configured.',
              workers: {
                protocol: 1,
                unfinished: local().workerJobs.pending().length,
                legacyHeld: local().heldWorkerOutbox().length,
                counts: 'Up to 20 per page; workers pending/history/held show cursors.',
              },
            },
            null,
            2,
          ),
        );
        break;
      }
      case 'serve':
      case 'launch': {
        // F-016-T17: never while kaji promote swaps the coordinator stores.
        assertNoPromotionInProgress(home);
        const webRoot = resolve(fileURLToPath(new URL('../dist/web/browser', import.meta.url)));
        if (!existsSync(join(webRoot, 'index.html'))) throw new Error('Frontend missing: run npm run build.');
        readToken(home);
        const nativeTLS = loadNativeTLS(home);
        const botToken = readTelegramToken(home);
        const nativeAuth = nativeTLS ? new NativeAuth(home) : undefined;
        const runtime = new Runtime(databasePath(home), undefined, home);
        try {
          await runtime.ready();
        } catch (e) {
          await runtime.close();
          nativeAuth?.close();
          throw e;
        }
        // Misato resumes after the owner decides, wherever the decision came from (F-033).
        runtime.startResumer();
        // F-223-T06: an active lane's next steps are proposed through the gate, one job per repository at a time.
        runtime.startLaneStarter();
        // F-185-T04: the number of queues starts and stops agents, behind one start card per queue per batch.
        runtime.startQueueSupervisor();
        // Kaji line (F-036): this base's own key; the link starts once a root is pinned and listens only on the enrolled address.
        const own = baseKey(home);
        runtime.setBaseKey(own.publicKey, own.privateKey);
        let kaji: KajiLink | undefined;
        let stopLease: (() => void) | undefined;
        let stopCommon: (() => void) | undefined;
        // Schedules are re-read every minute, so the owner can change them by chat or by hand without a restart.
        const live = () => {
          try {
            return readConfig(home);
          } catch {
            return config;
          }
        };
        // F-045: the pilot roster is read on every request, so `nerv pilots …` applies without a restart.
        runtime.setPilots(() => live().pilots ?? []);
        // Hyuga's brief goes into the inbox (F-028); every channel delivers it from there. The last brief Telegram sent before
        // the upgrade is read once, so the upgrade day does not get a second one.
        const sentBefore = (() => {
          try {
            return (JSON.parse(readFileSync(join(home, 'telegram-state.json'), 'utf8')) as { brief?: { at?: string } })
              .brief?.at;
          } catch {
            return undefined;
          }
        })();
        runtime.startBrief(() => {
          const c = live();
          return c.brief
            ? { at: c.brief.at, timeZone: c.timeZone, language: c.language, base: c.base.name }
            : undefined;
        }, sentBefore);
        runtime.startWatch();
        runtime.startRouteLog();
        runtime.startAlerts();
        runtime.startModelDiscovery();
        // F-191-T01: what stalls unseen (no agent, no lander, a queue that did not start, a procedure overdue).
        // F-191-T17: only on the active main base (the coordinator lease), as Telegram polls.
        runtime.startStallWatch(
          coordinatorChannelAuthority({
            home,
            databasePath: databasePath(home),
            baseId: config.base.id,
            root: config.kaji?.root,
          }),
        );
        // B-162-T02: the service logs rotate in place past LOG_MAX_BYTES: at start and every hour.
        const rotate = () => {
          try {
            rotateServiceLogs(home);
          } catch (error) {
            console.error(`Log rotation: ${error instanceof Error ? error.message : String(error)}`);
          }
        };
        rotate();
        setInterval(rotate, 3_600_000).unref();
        // F-144-T03: load the local model now, so the first reply after a start or an update does not wait for it.
        void runtime.warmModel('service start');
        // F-062-T02/T03/T06: one verified snapshot each night (owner's time zone), then encrypted copies to folders and peers.
        startSnapshots(
          home,
          () => databasePath(home),
          () => live().timeZone,
          undefined,
          undefined,
          () => live().backup,
          // F-062-T06: copies to peers go over the Kaji line once it is up; before that they wait.
          (peer, date, copy) =>
            kaji
              ? kaji.sendBackup(peer, date, copy)
              : Promise.reject(Object.assign(new Error('Kaji line not started'), { code: 'EUNREACHABLE' })),
          undefined,
          // B-161-T02: a snapshot or off-host copy failing two nights in a row reaches the owner's inbox once.
          (message, level) =>
            void runtime
              .notice(message, { level })
              .catch((error) =>
                console.error(`Backup notice: ${error instanceof Error ? error.message : String(error)}`),
              ),
        );
        runtime.startInstrumentality(() => {
          const c = live();
          return { ...(c.instrumentality ? { mode: c.instrumentality } : {}), timeZone: c.timeZone };
        });
        const localServiceHost = (): ServiceHost => {
          if (process.platform === 'win32') return windowsServiceHost(home);
          if (process.platform === 'linux') return linuxServiceHost(home);
          return macServiceHost(home);
        };
        let server: ReturnType<typeof makeServer>;
        let native: ReturnType<typeof makeServer> | undefined;
        let panel: ReturnType<typeof makePanelServer> | undefined;
        let terminals: Terminals;
        let close: () => void = () => {};
        let updateControl: UpdateControl | undefined;
        // B-287: the names the listeners answer besides loopback: config phone.url and this machine's tailnet name.
        const hostNames = servedHostNames({
          configured: () => readConfig(home).phone?.url,
          tailnet: () => tailnetBase(config.port),
        });
        // F-172-T03: attack signals of the service's listeners reach the owner through the inbox, at most hourly each.
        const attackAlert = attackAlerts(
          (message) => void runtime.notice(message, { level: 'urgent' }).catch(() => {}),
        );
        const onAttack = (detail: string) => attackAlert('local-request', detail);
        const apps = new AppRunner(appsPlace(home));
        try {
          // F-174-T02: only on the dashboard's own listener, never the native one. F-174-T29: where the guard is missing
          // (no macOS sandbox) every terminal is refused with that reason.
          const repos = () => readConfig(home).codingRepos ?? [];
          const installs = [installFolder(homedir()), runningCheckout()];
          const guard = terminalGuard(() => ({ installs, data: home, primaries: repos().map((r) => r.localPath) }));
          const folders = () => terminalFolders({ home: homedir(), repos: repos(), installs });
          // F-174-T13: the projects the terminals know; the install folders are not shown yet (an open question).
          const fileRoots = () => ({
            home: homedir(),
            projects: folders().filter((f) => f.id !== 'home' && !f.id.startsWith('install/')),
            denied: [home, installFolder(homedir())],
          });
          const gitPlaces = () => gitFolders({ home: homedir(), repos: repos(), installs });
          const finished = new FinishedFolders(() => finishedFolders(gitPlaces()));
          terminals = new Terminals({
            folders,
            finished: () => finished.now(),
            find: (asked) => filesApart('folder', fileRoots(), asked) as Promise<string>,
            record: {
              open: (opening) => runtime.recordTerminalOpen(opening),
              close: (end) => runtime.recordTerminalClosed(end),
              unknown: (info) => runtime.recordTerminalUnknown(info),
            },
            open: {
              list: () => runtime.openTerminals(),
              save: (entry) => runtime.saveOpenTerminal(entry),
              forget: (id) => runtime.forgetOpenTerminal(id),
            },
            layouts: {
              read: (device) => runtime.terminalLayout(device),
              save: (device, windows) => runtime.saveTerminalLayout(device, windows),
            },
            about: (folder) =>
              terminalFirstLine(folder, {
                runs: async (q, project) => (await runtime.codingRuns({ q, project })).runs,
                language: () => runtime.language(),
                hasClaude: () => hasProgram('claude'),
              }),
            sshHosts: () => runtime.sshHosts().list(),
            commands: {
              used: () => runtime.terminalCommandsUsed(),
              use: (line) => runtime.terminalCommandUsed(line),
            },
            // F-174-T72: on the owner's Mac a launchd job of its own, so the terminals go on without this service.
            startHost: startLaunchdHost({ home, sourceRoot: runningCheckout(), node: lastingNode(process.execPath) }),
            lasting: usesHostJob(home),
            installed: terminalPackageInstalled,
            ...(guard && { guard: guard.shell, codex: guard.codex, mains: guard }),
          });
          server = makeServer(runtime, () => readToken(home), {
            terminals,
            hostNames,
            onAttack,
            apps: appsApi(
              apps,
              process.platform,
              config.panel && nativeAuth ? () => nativeAuth.panelPages() : undefined,
            ),
            webRoot,
            ...config,
            onStop: () => close(),
            lifecycleHost: localServiceHost,
            // B-113: dashboard sessions survive the restart an update makes (hashed, bound to the admin token).
            sessionFile: join(home, 'sessions.json'),
            // F-118: paired devices (hashed, 90 days unused, bound to the admin token).
            deviceFile: join(home, 'devices.json'),
            // F-174-T24: the SSH hosts Settings offers; only read, when the owner adds one.
            sshConfig: join(homedir(), '.ssh', 'config'),
            files: fileRoots,
            // F-174-T18: NERV's own databases too, those read-only (owner 2026-12-19); F-174-T82 writes to the others.
            databases: {
              roots: () => ({ ...fileRoots(), data: home, installs }),
              record: (use) => runtime.recordDatabaseUse(use),
            },
            // F-174-T16: git in the projects and their worktrees; never in an install.
            git: {
              folders: gitPlaces,
              record: { start: (use) => runtime.recordGitStart(use), end: (use) => runtime.recordGitEnd(use) },
            },
            // B-128: the phone's address for a Settings QR minted from 127.0.0.1, as nerv open --phone --qr finds it.
            phoneBase: phoneBaseFor(home, config.port),
            // B-123: the updater's status for the dashboard's Health row (kept in this data home).
            updaterHome: home,
            // B-108: Update now and the scheduled apply hand the update to its own OS job outside this service.
            startUpdater: async (input) => {
              await startUpdaterJob(localServiceHost().context, input, async (program, args) => {
                const r = await runCommand(program, args);
                return { status: r.status, err: r.err };
              });
            },
            readUpdatePolicy: () => readConfig(home).updatePolicy ?? defaultAutoUpdatePolicy(),
            saveUpdatePolicy: (policy) => {
              // F-110-T05: on a linked base a changed schedule is this base's override; the switch stays in config.json.
              runtime.overrideUpdateSchedule(policy.schedule);
              setUpdatePolicy(home, policy);
              return readConfig(home).updatePolicy ?? policy;
            },
            exposeUpdateControl: (control) => {
              updateControl = control;
            },
          });
          native =
            nativeTLS && nativeAuth
              ? makeServer(runtime, () => readToken(home), {
                  ...config,
                  hostNames,
                  onAttack,
                  tls: nativeTLS,
                  native: {
                    auth: nativeAuth,
                    fingerprint: nativeTLS.fingerprint,
                    port: config.nativePort ?? 4319,
                    webPort: config.port,
                    ...(config.panel ? { panelPort: config.panel.port } : {}),
                  },
                })
              : undefined;
          // F-011-T08: off unless config has `panel`; then the only listener on the network, for paired panels alone.
          if (config.panel && nativeTLS && nativeAuth)
            panel = makePanelServer(runtime, {
              auth: nativeAuth,
              tls: nativeTLS,
              settings: live,
              home,
              onAttack: (detail) => attackAlert('panel-key', detail),
              onControl: (detail) => console.log(`Panel ${detail}.`),
              onResume: (message) => void runtime.notice(message, { level: 'info' }).catch(() => {}),
              // F-011-T09: this base's printer, else the slicing base's (as printer.status, src/executors.ts).
              printer: async () => {
                const slicer = live().prints?.slicer;
                if (live().prints?.printer || !slicer || slicer === config.base.id) return readBasePrinter(home);
                return askRemotePrinter(slicer, () =>
                  kaji ? kaji.askPrinter(slicer) : Promise.reject(new Error('No Kaji line.')),
                );
              },
            });
          else if (config.panel) console.error('Panel link not opened: run native-init, then restart NERV Agency.');
        } catch (e) {
          await runtime.close();
          nativeAuth?.close();
          throw e;
        }
        const servers = native ? [server, native] : [server];
        let stopped = false;
        let aoba: TelegramChannel | undefined;
        // F-163-T01: the dashboard origin this base announces to the others (the Kaji heartbeat reads it synchronously, so
        // the resolver, cached for a minute, is asked in the background and its last answer is used).
        const dashboardResolver = phoneBaseFor(home, config.port);
        let dashboardOrigin: string | undefined;
        const refreshDashboard = () =>
          void dashboardResolver()
            .then((v) => {
              dashboardOrigin = v;
            })
            .catch(() => {});
        refreshDashboard();
        // Whose a tailnet name is, asked of Tailscale at most once a minute.
        let names: { at: number; value: ReturnType<typeof tailnetNames> } | undefined;
        runtime.setDashboardOrigin(
          () => {
            refreshDashboard();
            return dashboardOrigin;
          },
          () => {
            if (!names || Date.now() - names.at >= 60_000) names = { at: Date.now(), value: tailnetNames() };
            return names.value;
          },
        );
        runtime.setChannelState(() =>
          aoba ? aoba.channelState() : { mode: 'unavailable', checkedAt: new Date().toISOString() },
        );
        // F-102-T02: the scheduled automatic update (20:00 check, notice, 03:00 apply unless "aspetta"); the policy is
        // re-read every minute, so `nerv update-policy` and the dashboard switch apply without a restart.
        const control = updateControl;
        const updates = control
          ? startAutoUpdateScheduler({
              readPolicy: () => control.readPolicy(),
              check: (channel) => control.check(channel),
              evaluate: (input) => control.evaluate(input),
              newestGreen: (installed) => newestGreenRevision(installed),
              saved: updateScheduleFile(join(home, UPDATE_SCHEDULE_FILE)),
              notify: (message, options) => runtime.notice(message, options),
              failures: failureTracker(join(home, FAILURES_FILE), (message, level) =>
                runtime.notice(message, { level }),
              ),
              settings: () => {
                const live = readConfig(home);
                return { timeZone: live.timeZone, language: live.language, target: live.base.id };
              },
              onError: (error) =>
                console.error(`Update scheduler: ${error instanceof Error ? error.message : String(error)}`),
            })
          : undefined;
        runtime.setUpdatePostpone((text) => updates?.scheduler.postpone(text));
        // B-108-T02: report the result the outside updater left (Update now, the scheduled apply, a terminal run): the
        // update restarts this service before the updater finishes, so look every 30 s, report once.
        const updaterReport = setInterval(() => {
          const live = readConfig(home);
          void reportUpdaterResult(
            home,
            (message, level) => runtime.notice(message, { level }),
            live.language === 'it' ? 'it' : 'en',
            live.timeZone,
          ).catch((error) =>
            console.error(`Updater result: ${error instanceof Error ? error.message : String(error)}`),
          );
        }, 30_000);
        updaterReport.unref();
        // B-493-T10: what an agy job left running when NERV was killed. No test looks at this machine's programs.
        if (process.platform === 'darwin' && !underTestRunner())
          void lookAgain(
            (readConfig(home).codingRepos ?? []).map((r) => r.localPath),
            (line) => void runtime.notice(line, { level: 'important' }).catch(() => {}),
          ).catch((e) => console.error(`Antigravity jobs not looked for: ${e instanceof Error ? e.message : 'error'}`));
        // B-439-T09: Antigravity's limits for the rings and the queues; only macOS can keep agy from opening a browser,
        // and a test never runs the agy of this machine.
        const stopAgyUsage = process.platform === 'darwin' && !underTestRunner() ? startAgyUsage(home) : undefined;
        // F-265-T06: apps nobody uses stop by themselves; only a Mac has apps of its own.
        const stopIdleWatch = process.platform === 'darwin' ? new IdleWatch(apps).start() : undefined;
        close = () => {
          if (stopped) return;
          stopped = true;
          // First: macOS kills the service 5 seconds after its signal, and the session would work on (B-608-T04).
          runtime.nervous.stopResumes();
          updates?.stop();
          clearInterval(updaterReport);
          stopIdleWatch?.();
          stopAgyUsage?.();
          void aoba?.stop();
          void kaji?.stop();
          stopLease?.();
          stopCommon?.();
          void Promise.all([
            terminals.leave(),
            ...servers.map(
              (s) =>
                new Promise<void>((done) => {
                  s.close(() => done());
                  s.closeIdleConnections();
                }),
            ),
          ])
            .then(() => runtime.close())
            .finally(() => nativeAuth?.close());
        };
        runtime.nervous.child.once('exit', () => {
          if (!stopped) {
            console.error('Scheduler unavailable; shutting down for supervisor recovery.');
            process.exitCode = 1;
            close();
          }
        });
        for (const listener of servers)
          listener.on('error', (e) => {
            console.error(e.message);
            process.exitCode = 1;
            close();
          });
        if (native)
          await new Promise<void>((done, reject) => {
            native.once('error', reject);
            native.listen(config.nativePort ?? 4319, '127.0.0.1', done);
          }).catch((e) => {
            close();
            throw e;
          });
        // A panel port that is taken leaves NERV without its panels, never without itself.
        if (panel && config.panel) {
          const { port } = config.panel;
          const link = panel;
          servers.push(link);
          await listenPanel(link, port).then(
            () => {
              link.on('error', (e) => console.error(`Panel link: ${e.message}`));
              console.log(`Panel link open on the network, port ${port}, for paired panels.`);
            },
            (e: Error) => console.error(`Panel link not opened: ${e.message}`),
          );
        }
        // launch = serve, then open the live dashboard signed in once the server listens.
        server.listen(config.port, '127.0.0.1', () => {
          // Only the service that has the port: a second one would take the terminals from the first. No page gets an
          // answer about them before (Terminals.ready).
          void terminals
            .join()
            .catch((e: unknown) =>
              console.error(`Terminals not joined: ${e instanceof Error ? e.message : String(e)}`),
            );
          console.log(
            `NERV Agency ${config.base.id} · ${config.base.name}: http://127.0.0.1:${config.port} · ${config.language} · ${config.timeZone}`,
          );
          if (command === 'launch')
            void openPage(home, '/dashboard/', args.includes('--print')).catch((e) =>
              console.error(e instanceof Error ? e.message : 'Could not open the dashboard.'),
            );
        });
        running = true;
        // Aoba starts only when both the private bot token and the linked owner chat exist.
        if (botToken && config.telegram) {
          aoba = new TelegramChannel({
            // F-138-T02: a refused bot token is recorded and told to the owner once (push or the dashboard carry it).
            api: new TelegramApi(
              () => readTelegramToken(home) ?? '',
              telegramBase(),
              authFailures(
                join(home, AUTH_FAILURES_FILE),
                (message) => void runtime.notice(message, { level: 'important' }).catch(() => {}),
              ),
            ),
            store: runtime,
            chatId: config.telegram.chatId,
            statePath: join(home, 'telegram-state.json'),
            // F-016-T19: only the active coordinator polls and calls the Bot API; activation hydrates its state.
            authority: coordinatorChannelAuthority({
              home,
              databasePath: databasePath(home),
              baseId: config.base.id,
              root: config.kaji?.root,
            }),
            continuity: coordinatorTelegramContinuity(databasePath(home)),
            // F-036 phase 2: quiet while another base is the main one and online; relayed cards are decided where they were made.
            oneChannel: {
              destination: async () => {
                const m = await runtime.mainBase();
                return m && !m.self ? m.baseId : undefined;
              },
              quiet: async () => {
                const m = await runtime.mainBase();
                return !!m && !m.self && m.online;
              },
              relay: (text, cards, urgent) =>
                kaji ? kaji.relay({ text, cards, ...(urgent ? { urgent } : {}) }) : Promise.resolve(false),
            },
            remote: {
              pendingApprovalIds: (baseId, ids) => {
                if (!kaji) throw new Error('The Kaji line is not running.');
                return kaji.pendingApprovalIds(baseId, ids);
              },
              decide: (baseId, approvalId, decision) => {
                if (!kaji) throw new Error('The Kaji line is not running.');
                return kaji.decide(baseId, approvalId, decision);
              },
            },
          });
          await aoba.start().then(
            () => console.log('Aoba (Telegram): configured; listener started.'),
            (e) => console.error(`Aoba (Telegram) did not start: ${e instanceof Error ? e.message : 'error'}.`),
          );
        } else if (botToken)
          console.log(
            'Aoba (Telegram): token found, no chat linked yet. Send /start to your bot, then run telegram link.',
          );
        // B-013: once the channels listen, close what the previous run left half done and tell the owner.
        void runtime.closeInterrupted().then((n) => {
          if (n) console.log(`Closed ${n} sortie(s) a restart had interrupted.`);
        });
        // F-110-T05: off the Kaji line, no common settings: config.json alone is in force.
        if (!config.kaji?.root) clearSettingsInForce(home);
        if (config.kaji?.root) {
          // F-016-T16: the coordinator lease (renewal and self-fencing here, acks on a standby base).
          const lease = coordinatorLeaseService({
            home,
            databasePath: databasePath(home),
            baseId: config.base.id,
            root: config.kaji.root,
            ownPublicKey: own.publicKey,
            privateKey: own.privateKey,
          });
          stopLease = () => lease.stop();
          // F-110-T05: common settings from the main base and this base's overrides, in SQLite; in force through config.
          const commonDb = new DatabaseSync(databasePath(home));
          // A short wait: a write here (a rare settings change) runs on the service's event loop.
          commonDb.exec('PRAGMA busy_timeout = 1000');
          const common = new CommonSettings(
            commonDb,
            (line) => console.log(line),
            (overlay) => writeSettingsInForce(home, overlay),
          );
          writeSettingsInForce(home, common.overlay());
          const root = config.kaji.root;
          const commonTrust = async () => ({
            root,
            bases: await runtime.kaji.bases(),
            records: await runtime.kaji.records(),
          });
          stopCommon = () => commonDb.close();
          kaji = new KajiLink({
            settings: commonSettingsPort(common, commonTrust),
            ...lease.kajiOptions(),
            trust: { root: config.kaji.root, required: config.kaji.rootBinding === true },
            worker: runtime.worker,
            baseId: config.base.id,
            key: own.privateKey,
            publicKey: own.publicKey,
            registry: runtime.kaji,
            onAttack: (detail) => attackAlert('kaji-signature', detail),
            health: () => runtime.baseHealth(),
            onHealth: (id, h) => runtime.notePeerHealth(id, h),
            alive: () => runtime.deliveryAlive(),
            onReachable: (id, peers) => runtime.notePeerReachable(id, peers),
            channel: () => runtime.channelState(),
            onChannel: (id, c) => runtime.notePeerChannel(id, c),
            dashboard: () => runtime.dashboardOrigin(),
            onDashboard: (id, origin) => runtime.notePeerDashboard(id, origin),
            onBackup: async (from, date, copy) => {
              try {
                return storeReceived(home, live().backup, from, date, copy);
              } catch (e) {
                const code = e && typeof e === 'object' && 'code' in e ? String(e.code) : 'unexpected error';
                console.error(`Backup copy from ${from} for ${date} was not stored (${code}).`);
                return 'refused';
              }
            },
            // F-121-T04: a part another base sends to slice here, when `prints.accept` names that base.
            admitPartTransfer: (from, bytes) => admitPartTransfer(home, live().prints?.accept ?? [], from, bytes),
            onPartTransfer: async (from, body) =>
              receivePartTransfer(home, live().prints?.accept ?? [], from, body, {
                lanPrinter: Boolean(live().prints?.printer),
              }),
            // F-087-T11: how this base's printer is, for the bases it slices and prints for.
            onPrinterAsk: (from) => answerPrinterAsk(live().prints?.accept ?? [], from, () => readBasePrinter(home)),
            // F-087-T16: the owner's words from the main base; Runtime and the store check the sender and the words.
            onPrinterPause: (from, body) =>
              answerPrinterPause(body, (words, id) => runtime.pausePrinterFor(from, words, id)),
            ...createPeerHandlers({
              base: config.base,
              getAoba: () => aoba,
              bases: () => runtime.bases(),
              decide: (approvalId, decision, source) => runtime.decide(approvalId, decision, source),
              chat: (message, conversation, about) =>
                runtime.chat(message, conversation, about ? { about } : undefined),
              sortie: (sortieId) => runtime.sortie(sortieId),
              events: (sortieId, after, limit) => runtime.events(sortieId, after, limit),
            }),
            onPendingApprovals: (ids) => runtime.pendingApprovalIds(ids),
            // Dispatch, on the main base: a request asked on another base, with its own conversation per base and channel.
            // Slice 3b, on the base asked: only actions this base offers, once per id, through this base's own gate.
            offers: () => {
              const base = offersOn(live());
              return live().models.remote?.serve?.enabled && !base.includes('model.infer')
                ? [...base, 'model.infer']
                : base;
            },
            onOffers: (id, tools) => runtime.notePeerOffers(id, tools),
            onFeatures: (id, features) => runtime.notePeerFeatures(id, features),
            usage: () => readHostUsage(),
            pilots: () => runtime.offeredPilots(),
            onPilots: (id, pilots) => runtime.notePeerPilots(id, pilots),
            operator: () => runtime.ownOperatorEntry(),
            onOperator: (id, entry, bases) => runtime.notePeerOperator(id, entry, bases),
            // Phase 2, on the base asked: this base's Casper votes on the main base's action.
            onVerdict: (_from, ask) => runtime.peerVerdict(ask),
            // F-135-T02: on another base, the main base silent past the limit, and back, reach the owner's inbox once.
            watchMain: {
              limitMs: MAIN_SILENCE_MS,
              notify: (message, level) => runtime.notice(message, { level }),
              language: () => (live().language === 'it' ? 'it' : 'en'),
              timeZone: () => live().timeZone,
            },
          });
          runtime.setLinkMetricsProvider(() => kaji?.linkMetrics() ?? []);
          {
            const link = kaji;
            runtime.useCommonSettings(
              commonSettingsService({
                store: common,
                trust: commonTrust,
                signer: { baseId: config.base.id, privateKey: own.privateKey, publicKey: own.publicKey },
                push: (record) => link.pushSettings(record),
              }),
            );
          }
          if (kaji) {
            const link = kaji;
            // F-121-T04: a print request sends the part to the slicing base (`prints.slicer`) over this line.
            runtime.useRemotePrint((pending, content) =>
              completeRemotePrint(
                home,
                pending,
                (base, message) => link.sendPartTransfer(base, message),
                content,
                runtime.peerHasFeature(pending.base, PRINT_LABELS_FEATURE),
                runtime.peerHasFeature(pending.base, PRINT_COLOUR_FEATURE),
              ),
            );
            runtime.useRemotePrinter(
              (base) => askRemotePrinter(base, () => link.askPrinter(base)),
              (base, words, id) => askRemotePause(base, () => link.pausePrinter(base, words, id)),
            );
            runtime.setRemoteSortie(
              (baseId, sortieId) =>
                link.inspectSortie(baseId, sortieId) as Promise<{
                  base: { id: string; name: string };
                  sortie: SortieSummary & { detail: ActionDetail[] };
                  events: SortieEvent[];
                } | null>,
            );
          }
          // Phase 2, on the main base: every online base's Casper votes too, veto-only, shadow unless kaji seat BASE veto.
          if (kaji) runtime.usePeerSeats(kaji, () => live().kaji?.seats ?? {});
          if (config.seats?.length) runtime.useSeatPool(new SeatPool(config.seats, (id) => readSeatKey(home, id)));
          // Slice 3b, on the main base: actions queued by kaji.run go out over the line, each until it reached its base.
          if (kaji) {
            const link = kaji;
            if (link.workerLink) runtime.useWorkerLink(link.workerLink);
            runtime.startOutbox(
              (base, item, dispatching) => link.run(base, item, MODEL_TIMEOUT_MS * 2, dispatching),
              3000,
              (base, id, reason) => link.cancel(base, id, reason),
            );
          }
          // Dispatch, on the other bases: while the main base is online, requests go to its Misato (one planner, one memory).
          runtime.setDispatch(async (message, conversation, forwarding, about) => {
            const main = await runtime.mainBase();
            if (!main || main.self || !main.online || !kaji) return undefined;
            await forwarding({
              id: main.baseId,
              name: (await runtime.bases()).find((b) => b.baseId === main.baseId)?.name ?? main.baseId,
            });
            return (await kaji.chat(
              message,
              validChatConversation(conversation) ? conversation : undefined,
              MODEL_TIMEOUT_MS * MAX_STEPS * 2,
              about,
            )) as ChatReply | undefined;
          });
          void kaji.start();
          const leaseLink = kaji;
          lease.keeper((standbyBaseId, request) => leaseLink.renewLease(standbyBaseId, request)).start();
          // F-016-T20: while this base is the active main, each committed batch goes to the named standby.
          lease.shipper(leaseLink, { log: (line) => console.log(line) }).start();
        }
        const onSignal = onStopSignal(
          () => {
            console.log('NERV is stopping. Press Ctrl-C again to end it at once.');
            close();
          },
          () => {
            runtime.nervous.stopResumes(true);
            setTimeout(() => process.exit(130), 500);
          },
        );
        process.on('SIGINT', onSignal);
        process.on('SIGTERM', onSignal);
        break;
      }
      case 'quarantine': {
        const sub = args[0];
        if ((sub !== 'fetch' && sub !== 'report') || !args[1]) {
          throw new Error('Usage: nerv quarantine <fetch|report> <url> [--kind repo|page]');
        }
        const kindIdx = args.indexOf('--kind');
        const kind = kindIdx >= 0 ? (args[kindIdx + 1] as 'repo' | 'page' | undefined) : undefined;
        const result = await fetchIntoQuarantine(args[1], kind ? { kind } : {});
        if (sub === 'report') {
          console.log(JSON.stringify(buildProjectReport(result), null, 2));
          break;
        }
        console.log(
          JSON.stringify(
            {
              target: result.target,
              kind: result.kind,
              tainted: result.tainted,
              files: result.files.map((f) => f.path),
            },
            null,
            2,
          ),
        );
        break;
      }
      case 'headless-resume': {
        if (!args[0]) throw new Error('Usage: nerv headless-resume <targets.json>');
        const entries = JSON.parse(readFileSync(resolve(args[0]), 'utf8')) as Array<[string, HeadlessResumeTarget]>;
        const store = new Store(databasePath(home), readScrolls(home), { home });
        try {
          const res = await runResumeEngineTick(
            store.resumeIntents,
            createHeadlessResumeDeps(new Map(entries), {
              owner: 'cli',
              runs: store.resumeIntents,
              ...stopWithCommand(),
            }),
          );
          console.log(JSON.stringify(res, null, 2));
        } finally {
          store.close();
        }
        break;
      }
      case 'card-copy': {
        if (!args[0] || !args[1] || !args[2]) {
          throw new Error('Usage: nerv card-copy <mountRoot> <label> <rules.json>');
        }
        const rules = JSON.parse(readFileSync(resolve(args[2]), 'utf8')) as CopyRule[];
        console.log(JSON.stringify(runCardCopyRule(args[0], args[1], rules), null, 2));
        break;
      }
      case 'slice': {
        if (!args[0] || !args[1] || !args[2] || !args[3]) {
          throw new Error('Usage: nerv slice <input> <output.gcode.3mf> <profileName> <allowlist.json>');
        }
        const allowlist = JSON.parse(readFileSync(resolve(args[3]), 'utf8')) as SlicerProfile[];
        console.log(
          JSON.stringify(
            sliceModelWithProfile({ inputPath: args[0], outputPath: args[1], profileName: args[2] }, allowlist),
            null,
            2,
          ),
        );
        break;
      }
      case 'coding-job': {
        if (!args[0] || !args[1] || !args[2]) {
          throw new Error(
            'Usage: nerv coding-job <repoId> <jobId> <allowlist.json> [prompt] [--agent claude|codex|opencode] [--model M]',
          );
        }
        const allowlist = JSON.parse(readFileSync(resolve(args[2]), 'utf8')) as AllowedCodingRepo[];
        // F-090-T06: --agent claude|codex|opencode binds a real headless agent (docs/decisions/coding-jobs.md).
        const agent = flag('--agent');
        if (agent !== undefined && agent !== 'claude' && agent !== 'codex' && agent !== 'opencode') {
          throw new Error('--agent must be claude, codex or opencode');
        }
        const model = flag('--model');
        const res = await runCodingJobInWorktree(
          { repoId: args[0], jobId: args[1], prompt: args[3]?.startsWith('--') ? '' : (args[3] ?? '') },
          allowlist,
          agent
            ? createAgentRunner(agent, {
                timeoutMs: 30 * 60_000,
                maxBudgetUsd: claudeJobLimitUsd(readConfig(home).apiCredit),
                ...(model !== undefined ? { model } : {}),
              })
            : async () => ({
                testPassed: false,
                testSummary: 'No live coding-agent runner bound in CLI (use --agent).',
                tokens: 0,
                costUsd: 0,
              }),
        );
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case 'harness-job': {
        if (!args[0] || !args[1] || !args[2] || !args[3] || !args[4]) {
          throw new Error('Usage: nerv harness-job <repoId> <jobId> <templateRepo> <templateTag> <allowlist.json>');
        }
        const allowlist = JSON.parse(readFileSync(resolve(args[4]), 'utf8')) as AllowedCodingRepo[];
        const res = await runHarnessJobInWorktree(
          { repoId: args[0], jobId: args[1], templateRepo: args[2], templateTag: args[3] },
          allowlist,
          async () => ({
            testPassed: false,
            testSummary: 'No live coding-agent runner bound in CLI.',
            tokens: 0,
            costUsd: 0,
          }),
        );
        const proposal = buildHarnessPushProposal(res, { baseBranch: 'main' });
        console.log(JSON.stringify({ result: res, proposal }, null, 2));
        break;
      }
      case 'fpv-read-build': {
        const link = args.find((a) => !a.startsWith('--'));
        if (!link) throw new Error('Usage: nerv fpv-read-build <diyfpv.com build link>');
        assertDiyfpvBuildLink(link);
        const browser = config.browser;
        if (!browser?.allowedOrigins.includes(DIYFPV_BUILDER_ORIGIN)) {
          throw new Error(
            `Add "${DIYFPV_BUILDER_ORIGIN}" to browser.allowedOrigins in config.json and start the dedicated browser profile on browser.debugPort.`,
          );
        }
        const page = await createCdpPageReader({ port: browser.debugPort }).readPageTables(
          link,
          browser.allowedOrigins,
        );
        const build = parseDiyfpvBuild(page, link);
        console.log(JSON.stringify(local().fpvBuilds.importBuild(build), null, 2));
        break;
      }
      case 'browser-click': {
        const controlName = args.find((a) => !a.startsWith('--'));
        if (!controlName) throw new Error('Usage: nerv browser-click <control-name> [--approved]');
        const browser = readConfig(home).browser;
        if (!browser || browser.allowedOrigins.length === 0) {
          throw new Error(
            'No browser origins allowed. Add "browser": {"allowedOrigins": ["https://..."], "debugPort": 9222} to config.json and start the dedicated browser profile with that remote debugging port.',
          );
        }
        const res = await clickNamedControl(createCdpBrowserDriver({ port: browser.debugPort }), {
          controlName,
          allowedOrigins: browser.allowedOrigins,
          approved: args.includes('--approved'),
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case 'app-workflow': {
        const file = args.find((a) => !a.startsWith('--'));
        if (!file) throw new Error('Usage: nerv app-workflow <plan.json> [--approve=<plan-hash>] [--overwrite=<path>]');
        const plan = parseAppWorkflowPlan(JSON.parse(readFileSync(resolve(file), 'utf8')));
        const planHash = appWorkflowPlanHash(plan);
        const approve = args.find((a) => a.startsWith('--approve='))?.slice('--approve='.length);
        if (!approve) {
          // The one approval card: every step and the hash the owner approves the run with.
          console.log(JSON.stringify({ steps: plan.steps, planHash, approveWith: `--approve=${planHash}` }, null, 2));
          break;
        }
        if (process.platform !== 'darwin') throw new Error('App workflows have a live driver on macOS only.');
        const folders = readConfig(home).appWorkflow?.allowedFolders ?? [];
        if (folders.length === 0) {
          throw new Error(
            'No folders allowed. Add "appWorkflow": {"allowedFolders": ["/absolute/folder"]} to config.json.',
          );
        }
        const overwrite = args
          .filter((a) => a.startsWith('--overwrite='))
          .map((a) => resolve(a.slice('--overwrite='.length)));
        const res = await runAppWorkflow(createMacAppWorkflowDriver(), {
          plan,
          approval: { approved: true, planHash: approve },
          allowedFolders: folders,
          confirmOverwrite: (path) => overwrite.includes(path),
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case 'desktop-click': {
        const positional = args.filter((a) => !a.startsWith('--'));
        if (!positional[0] || !positional[1]) {
          throw new Error('Usage: nerv desktop-click <app-name> <control-name> [--window=<title>] [--approved]');
        }
        const windowTitle = args.find((a) => a.startsWith('--window='))?.slice('--window='.length);
        const res = await clickDesktopControl(desktopDriverFor(process.platform), {
          appName: positional[0],
          ...(windowTitle ? { windowTitle } : {}),
          controlName: positional[1],
          approved: args.includes('--approved'),
        });
        console.log(JSON.stringify(res, null, 2));
        break;
      }
      case 'circuits': {
        const sub = args[0] ?? 'list';
        const store = new Store(databasePath(home), readScrolls(home), { home });
        try {
          if (sub === 'list') {
            console.log(JSON.stringify(store.circuits.list(), null, 2));
          } else if (sub === 'rearm' && args[1]) {
            console.log(JSON.stringify(store.circuits.rearm(args[1], 'owner'), null, 2));
          } else {
            throw new Error('Usage: nerv circuits list | nerv circuits rearm <channel>');
          }
        } finally {
          store.close();
        }
        break;
      }
      default:
        throw new Error('Unknown command. Run help.');
    }
  }
} catch (e) {
  const said = databaseInUse(e, dataHome());
  console.error(said instanceof Error ? said.message : 'Command failed.');
  process.exitCode = 1;
} finally {
  if (!running) store?.close();
}
