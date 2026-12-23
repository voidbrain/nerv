import { notHere } from './subscription-config.ts';
import { createInterface } from 'node:readline/promises';
import { markOwnServer, ownServers, unmarkOwnServer } from './own-servers.ts';
import { parseQueueArg, queueName } from './queue-runs.ts';
import { batchPrWait, queueBatchText, REPORT_HEADINGS } from './queue-store.ts';
import { batchBrief } from './batch-brief.ts';
import { readSweepEvidence, sweepProposal, sweepProposalText } from './queue-sweep.ts';
import { countOpenPrs, ghList } from './open-prs.ts';
import { serveQueueMcp } from './mcp-queue-server.ts';
import { BLUEPRINTS_SERVER } from './blueprints-bom.ts';
import { assertNoPromotionInProgress } from './coordinator-promote.ts';
import { assertRootMigrationReady } from './root-migration.ts';
import { guardLocalService } from './node-lifecycle-execution.ts';
import { codingJobArgs } from './coding-job-start.ts';
import { isCodingAgent } from './coding-agents.ts';
import { ApiCreditSpend, apiCreditKeyStatus, writeApiCreditKey } from './claude-sdk-runner.ts';
import { writePrinterAccessCode } from './printer-lan.ts';
import { laneLine, Lanes } from './lanes.ts';
import { localDay } from './chronicle.ts';
import { localDayTimeToUtc } from './reminder-time.ts';
import {
  GMAIL_NOT_CONNECTED,
  connectGmail,
  disconnectGmail,
  gmailStatus,
  readClientFile,
  readGmailCredentials,
} from './gmail-auth.ts';
import { allowanceReadings } from './agy-usage.ts';
import { sessionLimits, sessionLimitsText } from './window-hold.ts';
import { pauseSession, pauseText, type HandoffNote } from './session-pause.ts';
import { listText, sessionPauseCommand } from './session-pauses.ts';
import { runResumeEngineTick, type CreateResumeIntentInput, type ResumeIntentStatus } from './resume-intent.ts';
import { ClaudeCodeResumeAdapter } from './claude-resume-adapter.ts';
import { stopWithCommand } from './headless-resume.ts';
import { createWebChatResumeDeps } from './web-chat-resume-adapter.ts';
import { decideHitlThroughPersona, explainClassificationThroughPersona, formatMisatoPendingHitl } from './persona.ts';
import { EVA_CLASS_SPECS, admitEvaJob, type EvaAdmissionRequest } from './eva-classes.ts';
import { runToolsProcessInEva03 } from './eva-runner.ts';
import { EvaPool, defaultEvaLimits } from './eva-pool.ts';
import { EvaJobs, runEva03Durably } from './eva-jobs.ts';
import { recordPromotion } from './milestones.ts';
import { SeatPool } from './seat-pool.ts';
import { parseFleetImport } from './fleet.ts';
import { printLibraryRoot, resolvePrintFile } from './print-library.ts';
import { readSlicerProfiles } from './slicer.ts';
import { formatBatteryStateLines, formatDueResistancePrompt, type OneMoreBatteryExport } from './batteries.ts';
import {
  detectVoiceLanguage,
  evaluateVoiceCorpus,
  parseVoiceCommandIntent,
  type VoiceCorpus,
  type VoiceLanguage,
} from './voice.ts';
import {
  activateSkillVersion,
  checkSkillPermissionEscalation,
  evaluateSkillVersion,
  listSkillPackages,
  loadSkillVersion,
  reconcileSkillsAfterModelChange,
  retireSkillPackage,
  rollbackSkillVersion,
  stageSkillPackage,
  type SkillEvaluationSuite,
  type SkillPackage,
} from './skills.ts';

import {
  engineReceiptPath,
  executeEngineLifecycle,
  planEngineLifecycle,
  reconcileEngineState,
  type EngineLifecycleAction,
  type EnginePlatform,
  type ManagedEngineSpec,
} from './engine-lifecycle.ts';

import { runtimeBom } from './bom.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { formatQueuedMessage } from './request-queue.ts';
import { requestLanguage } from './misato.ts';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readPrices } from './model-usage.ts';
import { DatabaseSync } from 'node:sqlite';
import { OWNER_SOURCE, Store } from './store.ts';
import { argsHash } from './ledger.ts';
import { formatDevices, matchDevice, type DeviceInfo } from './device-book.ts';
import { pairingBase, phoneBaseResolver, tailnetBase, terminalQr, type PhoneBase } from './pairing-qr.ts';

import {
  savePilots,
  saveTools,
  databasePath,
  isTelegramToken,
  telegramTokenPath,
  readConfig,
  setUpdatePolicy,
  readModelKey,
  readScrolls,
  readSeatKey,
  readTelegramToken,
  seatKeyPath,
  writeSeatKey,
  readToken,
  rotateCredential,
  credentialList,
  setBase,
  setLanguage,
  setting,
  setEvaJobUser,
  updateConfig,
} from './config.ts';
import { STAGES, addPilot, describePilots, setPilotFlag, updatePilot, type EvaClass, type Stage } from './pilots.ts';
import { DEFAULT_UPDATE_SCHEDULE, defaultAutoUpdatePolicy } from './update-policy.ts';
import { connectWithToken, mcpTokenStatus, removeMcpTokens, writeMcpToken } from './mcp-token.ts';
import {
  fingerprint as toolFingerprint,
  grantRefusal,
  isHttpServer,
  serverLabel,
  toolName,
  urlRefusal,
  type Eva,
  type McpTool,
} from './mcp.ts';
import { listModules, setModuleOn, type ServerListing } from './modules.ts';
import { appsTerminal, runApps } from './apps-cli.ts';
import { formatRegrantLines, parseServerTool, regrantChangedTools } from './tools-regrant.ts';
import { builtinPackRegistry } from './packs.ts';
import { effects, patternOf, defaultPolicy, type Effect } from './policy.ts';
import { TelegramApi, diagnoseNoStart, startChats, telegramBase } from './telegram.ts';

import { baseKey, fingerprint } from './kaji.ts';
import { builtinToolDescriptors } from './executors.ts';
import { cloudBudgetLine, monthStart, type CloudSpend } from './cloud-budget.ts';
import { cloudCategoriesReport } from './cloud-privacy.ts';
import { detectOllama, modelsReport, ollamaUrlOf, parseRoleSet, planModels, type ModelChange } from './model-setup.ts';
import { writeModels } from './model-setup-store.ts';
import { runPilotChoice } from './pilot-choice-cli.ts';
import { agentCommand } from './cli-agent.ts';
import { LandingRounds, landingText } from './landing-rounds.ts';
import { reviewCommand } from './cli-review.ts';

export interface CliCommandContext {
  readSecret: (prompt: string) => Promise<string>;
  openPage: (home: string, page: '/' | '/full' | '/dashboard/', print: boolean) => Promise<void>;
  reloadIfRunning: (homeDir: string, port: number) => Promise<string>;
  flag: (name: string) => string | undefined;
}

/**
 * B-128: the address a phone opens for a pairing QR, for both `nerv open --phone --qr` and Settings (serve): config
 * phone.url (read each time, so an edit needs no restart), else this machine's tailnet name, looked up at most once a
 * minute.
 */
export function phoneBaseFor(home: string, port: number): PhoneBase {
  return phoneBaseResolver({
    configured: () => readConfig(home).phone?.url,
    tailnet: () => tailnetBase(port),
  });
}

export async function tryRunCliCommand(
  command: string | undefined,
  args: string[],
  home: string,
  ctx: CliCommandContext,
): Promise<boolean> {
  if (command === 'landing') {
    const store = new Store(databasePath(home), readScrolls(home), { home });
    console.log(landingText(new LandingRounds(store.db).view()));
    store.close();
  } else if (command === 'engines') {
    const action = (args[0] ?? 'status') as EngineLifecycleAction | 'reconcile';
    const specFlag = args.indexOf('--spec');
    const specPath = specFlag >= 0 ? args[specFlag + 1] : undefined;
    if (!specPath) throw new Error('Usage: engines <status|start|stop|install|uninstall|reconcile> --spec FILE');
    const spec = JSON.parse(readFileSync(resolve(specPath), 'utf8')) as ManagedEngineSpec;
    const platform: EnginePlatform =
      process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
    const receiptPath = engineReceiptPath(platform, home, spec.id);
    if (action === 'reconcile') {
      const updated = reconcileEngineState(receiptPath, args.includes('--observed-stopped'));
      console.log(JSON.stringify({ ok: true, engineId: spec.id, receipt: updated }, null, 2));
    } else {
      const receipt = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) : null;
      const plan = planEngineLifecycle(spec, action, platform, home, {
        receipt,
        endpointReachable: false,
        pidAlive: false,
        serviceInstalled: false,
      });
      const outcome = await executeEngineLifecycle(plan, spec);
      console.log(JSON.stringify(outcome, null, 2));
      if (!outcome.ok) process.exitCode = 1;
    }
  } else if (command === 'skills') {
    const sub = args[0] ?? 'list';
    if (sub === 'list') {
      console.log(JSON.stringify(listSkillPackages(home), null, 2));
    } else if (sub === 'inspect') {
      if (!args[1] || !args[2]) throw new Error('Usage: skills inspect <id> <version>');
      console.log(JSON.stringify(loadSkillVersion(home, args[1], args[2]), null, 2));
    } else if (sub === 'stage') {
      if (!args[1]) throw new Error('Usage: skills stage <package.json>');
      const pkg = JSON.parse(readFileSync(resolve(args[1]), 'utf8')) as SkillPackage;
      console.log(JSON.stringify(stageSkillPackage(home, pkg), null, 2));
    } else if (sub === 'promote') {
      if (!args[1] || !args[2])
        throw new Error('Usage: skills promote <id> <version> --owner-approved [--model <model>]');
      const modelIdx = args.indexOf('--model');
      const model = modelIdx >= 0 ? args[modelIdx + 1] : undefined;
      console.log(
        JSON.stringify(
          activateSkillVersion(home, args[1], args[2], {
            ownerApproved: args.includes('--owner-approved'),
            ...(model ? { model, requireEvaluation: true } : {}),
          }),
          null,
          2,
        ),
      );
    } else if (sub === 'evaluate') {
      if (!args[1] || !args[2] || !args[3] || !args[4]) {
        throw new Error('Usage: skills evaluate <id> <version> <suite.json> <model>');
      }
      const suite = JSON.parse(readFileSync(resolve(args[3]), 'utf8')) as SkillEvaluationSuite;
      const pkg = loadSkillVersion(home, args[1], args[2]);
      const escalation = checkSkillPermissionEscalation(pkg, suite.allowedCapabilities);
      const report = evaluateSkillVersion(home, args[1], args[2], suite, { model: args[4] });
      console.log(JSON.stringify({ ...report, escalation }, null, 2));
      if (!report.eligibleForPromotion) process.exitCode = 1;
    } else if (sub === 'reconcile-model') {
      if (!args[1] || !args[2]) {
        throw new Error('Usage: skills reconcile-model <new-model> <suites.json> --owner-approved');
      }
      const suites = JSON.parse(readFileSync(resolve(args[2]), 'utf8')) as Record<
        string,
        { suite: SkillEvaluationSuite }
      >;
      console.log(
        JSON.stringify(
          reconcileSkillsAfterModelChange(home, args[1], suites, {
            ownerApproved: args.includes('--owner-approved'),
          }),
          null,
          2,
        ),
      );
    } else if (sub === 'rollback') {
      if (!args[1]) throw new Error('Usage: skills rollback <id> --owner-approved');
      console.log(
        JSON.stringify(
          rollbackSkillVersion(home, args[1], { ownerApproved: args.includes('--owner-approved') }),
          null,
          2,
        ),
      );
    } else if (sub === 'retire') {
      if (!args[1]) throw new Error('Usage: skills retire <id> --owner-approved');
      console.log(
        JSON.stringify(
          retireSkillPackage(home, args[1], { ownerApproved: args.includes('--owner-approved') }),
          null,
          2,
        ),
      );
    } else {
      throw new Error(
        'Usage: skills list | inspect <id> <version> | stage <file> | evaluate <id> <version> <suite> <model> | promote <id> <version> --owner-approved | reconcile-model <model> <suites> --owner-approved | rollback <id> --owner-approved | retire <id> --owner-approved',
      );
    }
  } else if (command === 'voice') {
    const sub = args[0];
    if (sub === 'parse' && args[1]) {
      const lang = args[2] === 'it' || args[2] === 'en' ? (args[2] as VoiceLanguage) : detectVoiceLanguage(args[1]);
      console.log(JSON.stringify(parseVoiceCommandIntent(args[1], lang), null, 2));
    } else if (sub === 'eval' && args[1]) {
      const corpus = JSON.parse(readFileSync(resolve(args[1]), 'utf8')) as VoiceCorpus;
      const report = evaluateVoiceCorpus(corpus);
      console.log(JSON.stringify(report, null, 2));
      if (report.failures.length > 0) process.exitCode = 1;
    } else {
      throw new Error('Usage: voice parse <transcript> [it|en] | voice eval <corpus.json>');
    }
  } else if (command === 'queue') {
    // F-185-T01: agents read their batch and write progress back, instead of editing a queue file.
    const usage =
      'Usage: queue N [--json] | queue N freeze STEP… [--note TEXT] [--brief STEP=TEXT]… | queue N done|skip|open STEP [--pr N] [--note TEXT]' +
      ' | queue N start STEP --runner R | queue N end' +
      ' | queue N sweep done|skip|open [--note TEXT] | queue N report --file PATH|- [--hours H [--context-out]] | queue N report --template' +
      ' | queue N sweep [--json] | queue N next | queue N brief | queue release STEP';
    const json = args.includes('--json');
    const rest = args.filter((a) => a !== '--json');
    const flag = (name: string) => {
      const i = rest.indexOf('--' + name);
      if (i < 0) return null;
      const v = rest[i + 1];
      if (v === undefined) throw new Error(usage);
      rest.splice(i, 2);
      return v;
    };
    const pr = flag('pr');
    const note = flag('note');
    const file = flag('file');
    const runner = flag('runner');
    // F-185-T17: the report's hours done and whether the agent's context ran out, for the batch budget.
    const hours = flag('hours');
    const contextOut = rest.includes('--context-out');
    if (contextOut) rest.splice(rest.indexOf('--context-out'), 1);
    if ((hours !== null || contextOut) && rest[1] !== 'report') throw new Error(usage);
    if (contextOut && hours === null) throw new Error('--context-out goes with --hours H.');
    if (hours !== null && !/^\d+(\.\d+)?$/.test(hours)) throw new Error('--hours is a number of hours, as 3.5.');
    // F-185-T07: a freeze's brief per step, --brief STEP=TEXT, as often as there are steps to brief.
    const briefs: Record<string, string> = {};
    for (let b = flag('brief'); b !== null; b = flag('brief')) {
      const at = b.indexOf('=');
      if (at < 1) throw new Error('--brief is STEP=TEXT.');
      briefs[b.slice(0, at)] = b.slice(at + 1);
    }
    const template = rest.includes('--template');
    if (template) rest.splice(rest.indexOf('--template'), 1);
    const [n, sub, ...steps] = rest;
    if (!n) throw new Error(usage);
    // B-516-T08: a step that finished work holds, let go; it belongs to no one queue.
    if (n === 'release') {
      if (!sub || steps.length) throw new Error(usage);
      const store = new Store(databasePath(home), readScrolls(home), { home });
      try {
        console.log(store.releaseStep(sub));
      } finally {
        store.close();
      }
      return true;
    }
    const queue = parseQueueArg(n);
    // F-185-T05: the report's headings, to fill in and pass back with --file.
    if (sub === 'report' && template && !steps.length && file === null) {
      console.log(REPORT_HEADINGS.map((h) => `## ${h}\n`).join('\n'));
      return true;
    }
    // F-185-T14: the service freezes the queue's next batch once its batch is closed (admin token, as `devices`).
    const next = async () => {
      const base = `http://127.0.0.1:${readConfig(home).port}`;
      const authorization = `Bearer ${readToken(home)}`;
      const response = await fetch(`${base}/api/queues/${queue}/next`, {
        method: 'POST',
        headers: { authorization },
      }).catch(async () => {
        // B-441-T09: a dropped or timed-out reply from a service that still answers is a freeze still running.
        const up = await fetch(`${base}/api/status`, { headers: { authorization } }).then(
          (r) => r.ok,
          () => false,
        );
        throw new Error(
          up
            ? `The freeze is still running: see it with queue ${queue} in a minute, or retry queue ${queue} next.`
            : 'NERV Agency is not running: start it with serve, launch or service start.',
        );
      });
      const text = await response.text();
      let value: { note?: string; error?: string };
      try {
        value = JSON.parse(text) as typeof value;
      } catch {
        throw new Error(
          `NERV Agency sent ${text ? 'an unreadable' : 'an empty'} reply (${response.status}): the freeze may still be running; retry queue ${queue} next.`,
        );
      }
      if (!response.ok) throw new Error(value.error ?? `Request failed (${response.status}).`);
      return value.note ?? '';
    };
    const store = new Store(databasePath(home), readScrolls(home), { home });
    try {
      const q = store.queues();
      let said: string | null = null;
      // F-185-T13: the sweep's proposal from evidence (gh); the agent turns it into the records-only PR.
      if (sub === 'sweep' && !steps.length && pr === null && note === null && file === null) {
        const b = q.current(queue);
        if (!b) throw new Error(`${queueName(queue)} has no batch.`);
        const items = sweepProposal(b, await readSweepEvidence(b));
        console.log(json ? JSON.stringify(items, null, 2) : sweepProposalText(queue, b.batch, items));
        return true;
      }
      // F-185-T09: the batch's opening instructions step, read before its first step.
      if (sub === 'brief' && !steps.length && pr === null && note === null && file === null && runner === null) {
        const b = q.current(queue);
        if (!b) throw new Error(`${queueName(queue)} has no batch.`);
        console.log(json ? JSON.stringify({ brief: batchBrief(b) }, null, 2) : batchBrief(b));
        return true;
      }
      // B-368-T02: an agent outside NERV's runner says when it starts, advances (start the next step) and ends.
      if (sub === 'start' || sub === 'end') {
        if (sub === 'start' ? steps.length !== 1 || runner === null : steps.length || runner !== null)
          throw new Error(usage);
        if (pr !== null || note !== null || file !== null) throw new Error(usage);
        if (sub === 'start') q.start(queue, steps[0]!, runner!);
        else q.end(queue);
      } else if (runner !== null) throw new Error(usage);
      else if (Object.keys(briefs).length && sub !== 'freeze') throw new Error(usage);
      else if (sub === 'freeze') q.freeze(queue, steps, new Date(), { note, briefs });
      else if ((sub === 'done' || sub === 'skip' || sub === 'open') && steps.length === 1)
        q.progress(queue, steps[0]!, {
          state: sub === 'skip' ? 'skipped' : sub,
          pr: pr === null ? null : Number(pr),
          note,
        });
      else if (sub === 'sweep' && steps.length === 1 && ['done', 'skip', 'open'].includes(steps[0]!) && pr === null)
        q.sweep(queue, steps[0] === 'skip' ? 'skipped' : (steps[0] as 'done' | 'open'), note);
      else if (sub === 'report' && !steps.length && file !== null && pr === null && note === null) {
        q.report(
          queue,
          readFileSync(file === '-' ? 0 : file, 'utf8'),
          new Date(),
          hours === null ? undefined : { hours: Number(hours), contextOut },
        );
        said = await next().catch((e: Error) => e.message);
      } else if (sub === 'next' && !steps.length && pr === null && note === null && file === null) said = await next();
      else if (sub !== undefined || pr !== null || note !== null || file !== null || template) throw new Error(usage);
      const b = q.current(queue);
      const closing = q.closing(queue);
      // F-185-T11: before an agent takes its next step, the open PRs of that step's repository.
      const wait = batchPrWait(b, countOpenPrs, readConfig(home).queueOpenPrLimit);
      if (said && !json) console.log(`Next batch: ${said}`);
      console.log(
        json
          ? JSON.stringify(b && { ...b, prWait: wait, closing, agent: q.agent(queue, b.batch) }, null, 2)
          : queueBatchText(b, queue, wait, closing, b && q.agent(queue, b.batch)),
      );
    } finally {
      store.close();
    }
  } else if (command === 'agent' || command === 'review') {
    let store: Store | undefined;
    const open = () => (store = new Store(databasePath(home)));
    try {
      if (command === 'agent') console.log(agentCommand(args, () => open().outsideAgents()));
      else console.log(reviewCommand(args, () => open().prThreads.reviews));
    } finally {
      store?.close();
    }
  } else if (command === 'mcp-queue') {
    // F-185-T08: the same batch and progress as `queue N`, over MCP on stdio, for an agent with no shell.
    const usage = 'Usage: mcp-queue --queue N [--step REPO:ID] [--home PATH]';
    const flag = (name: string) => {
      const i = args.indexOf('--' + name);
      return i < 0 ? null : (args[i + 1] ?? '');
    };
    const n = flag('queue');
    const step = flag('step');
    const known = new Set(['--queue', '--step', '--home', n, step, flag('home')]);
    if (!n || args.some((a) => !known.has(a))) throw new Error(usage);
    const at = flag('home') === null ? home : resolve(flag('home')!);
    if (!at) throw new Error(usage);
    await serveQueueMcp(process.stdin, process.stdout, {
      queue: parseQueueArg(n),
      ...(step ? { step } : {}),
      check: async () => {
        assertNoPromotionInProgress(at);
        assertRootMigrationReady(at);
        await guardLocalService(at);
      },
      open: () => {
        const store = new Store(databasePath(at), readScrolls(at), { home: at });
        return { queues: () => store.queues(), close: () => store.close() };
      },
      // Best effort within an MCP client's call timeout: a slow gh names why instead of blocking the call.
      openPrs: (repo) => countOpenPrs(repo, (a) => ghList(a, 5_000)),
      limit: readConfig(at).queueOpenPrLimit,
    });
  } else if (command === 'batteries') {
    const sub = args[0] ?? 'list';
    const store = new Store(databasePath(home), readScrolls(home), { home });
    try {
      const lang = ctx.flag('--lang') === 'it' ? 'it' : 'en';
      if (sub === 'list') {
        console.log(JSON.stringify(store.batteries.list(), null, 2));
      } else if (sub === 'status') {
        console.log(formatBatteryStateLines(store.batteries.list(), lang));
      } else if (sub === 'due') {
        console.log(formatDueResistancePrompt(store.batteries.dueResistanceChecks(), lang));
      } else if (sub === 'resistance' && args[1] && args[2]) {
        console.log(JSON.stringify(store.batteries.recordResistance(args[1], args.slice(2).join(' ')), null, 2));
      } else if (sub === 'chat' && args[1]) {
        console.log(JSON.stringify(store.batteries.applyChatPhrase(args.slice(1).join(' ')), null, 2));
      } else if (sub === 'add' && args[1]) {
        const packNumber = Number(args[1]);
        const series = ctx.flag('--series');
        const cellFlag = ctx.flag('--cells');
        const typeFlag = ctx.flag('--type');
        const cells = cellFlag ? Number(cellFlag) : Number(/(\d+)s/i.exec(typeFlag ?? '')?.[1] ?? 6);
        const batteryType = typeFlag ?? `LiPo ${cells}S`;
        const capacityMah = Number(ctx.flag('--mah') ?? 1300);
        const resFlag = ctx.flag('--resistance');
        const initialResistanceMohm = resFlag
          ? resFlag
              .split(',')
              .map((v) => Number(v.trim()))
              .filter(Number.isFinite)
          : undefined;
        const created = store.batteries.register({
          packNumber,
          ...(series ? { series, seriesColor: series } : {}),
          brand: ctx.flag('--brand') ?? 'Generic',
          batteryType,
          cellCount: cells,
          capacityMah,
          purchaseDate: ctx.flag('--date') ?? new Date().toISOString().slice(0, 10),
          ...(initialResistanceMohm ? { initialResistanceMohm } : { allowPendingResistance: true }),
        });
        console.log(JSON.stringify(created, null, 2));
      } else if (sub === 'import' && args[1]) {
        const payload = JSON.parse(readFileSync(resolve(args[1]), 'utf8')) as OneMoreBatteryExport;
        console.log(JSON.stringify(store.batteries.importOneMoreBattery(payload), null, 2));
      } else {
        throw new Error(
          'Usage: batteries list | batteries status [--lang it|en] | batteries due [--lang it|en] | batteries resistance <id> <v1,v2,...> | batteries chat <phrase> | batteries import <export.json>',
        );
      }
    } finally {
      store.close();
    }
  } else if (command === 'fleet') {
    const sub = args[0] ?? 'drones';
    const store = new Store(databasePath(home), readScrolls(home), { home });
    try {
      if (sub === 'drones') {
        console.log(JSON.stringify(store.fleet.listDrones(), null, 2));
      } else if (sub === 'parts' && args[1]) {
        console.log(JSON.stringify(store.fleet.listParts(args[1]), null, 2));
      } else if (sub === 'spares') {
        console.log(JSON.stringify(store.fleet.listSpares(args[1]), null, 2));
      } else if (sub === 'import' && args[1]) {
        let raw: unknown;
        try {
          raw = JSON.parse(readFileSync(resolve(args[1]), 'utf8'));
        } catch (error) {
          throw new Error(`${args[1]} is not readable JSON: ${(error as Error).message}`);
        }
        const slicerProfiles = readSlicerProfiles(home).map((profile) => profile.name);
        console.log(
          JSON.stringify(
            store.fleet.importFleet(parseFleetImport(raw, { slicerProfiles }), undefined, { slicerProfiles }),
            null,
            2,
          ),
        );
      } else if (sub === 'models') {
        console.log(
          JSON.stringify(
            store.fleet
              .listDroneModels()
              .map((model) => ({ ...model, parts: store.fleet.printedPartsForModel(model.name) })),
            null,
            2,
          ),
        );
      } else if (sub === 'prints' && args[1]) {
        // F-121-T01: a drone's inherited printed parts (or a model's), each with its library file checked.
        const parts = store.fleet.getDroneByName(args[1])
          ? store.fleet.printedPartsForDrone(args[1])
          : store.fleet.getDroneModel(args[1])
            ? store.fleet.printedPartsForModel(args[1])
            : undefined;
        if (!parts) throw new Error(`No drone or drone model named ${args[1]}.`);
        const root = printLibraryRoot(home);
        console.log(
          JSON.stringify(
            parts.map((part) => {
              const file = resolvePrintFile(root, part.file);
              return { ...part, fileStatus: file.status, ...(file.status === 'ok' ? {} : { fileNote: file.reason }) };
            }),
            null,
            2,
          ),
        );
      } else {
        throw new Error(
          'Usage: fleet drones | fleet parts <drone> | fleet spares [category] | fleet import <fleet.json> | fleet models | fleet prints <drone|model>',
        );
      }
    } finally {
      store.close();
    }
  } else if (command === 'session-limit') {
    // F-090-T04: record a coding session that stopped at its usage limit; `serve` resumes it once after the reset.
    const sub = args[0] ?? 'list';
    // F-272-T02: what a session may do now; it opens no database.
    if (sub === 'read') {
      console.log(sessionLimitsText(sessionLimits(allowanceReadings(home), Date.now())));
      return true;
    }
    const store = new Store(databasePath(home), readScrolls(home), { home });
    try {
      if (sub === 'list') {
        console.log(listText(store.sessionLimits.list(), store.sessionLimits.pauses));
      } else if (sub === 'record' && args[1] && args[2] && args[3] && args[4]) {
        const resetAt = Date.parse(args[4]);
        if (!/(Z|[+-]\d{2}:\d{2})$/.test(args[4]) || !Number.isFinite(resetAt))
          throw new Error('The reset time is an ISO time with its zone, e.g. 2026-11-23T15:00:00+01:00.');
        const prompt = ctx.flag('--prompt');
        const recorded = store.sessionLimits.record({
          sessionId: args[1],
          repoPath: resolve(args[2]),
          branch: args[3],
          resetAt,
          ...(prompt ? { prompt } : {}),
        });
        console.log(JSON.stringify(recorded, null, 2));
      } else if (sub === 'pause' && args[1] && args[2] && args[3] && args[4]) {
        // F-272-T03: the reset comes from the reading; the note (a JSON file) is kept in NERV's data, never in Git.
        const note = JSON.parse(readFileSync(resolve(args[4]), 'utf8')) as HandoffNote;
        const paused = pauseSession({
          home,
          sessionPauses: store.sessionLimits.pauses,
          limits: sessionLimits(allowanceReadings(home), Date.now()),
          note,
          sessionId: args[1],
          repoPath: resolve(args[2]),
          branch: args[3],
        });
        console.log(pauseText(paused));
      } else if ((sub === 'cancel' && args[1]) || (sub === 'wake' && args[1] && args[2])) {
        // F-272-T04: a paused session reads the limits, then takes its pause (exit code 1 unless it may go on).
        const limits = sessionLimits(allowanceReadings(home), Date.now());
        console.log(sessionPauseCommand(store.sessionLimits.pauses, limits, args));
      } else {
        throw new Error(
          'Usage: session-limit read | list | record SESSION REPO BRANCH "ISO reset time+zone" [--prompt TEXT] | pause SESSION REPO BRANCH NOTE.json | wake SESSION TAKER [--owner-answered] | cancel SESSION',
        );
      }
    } finally {
      store.close();
    }
  } else if (command === 'resume-intent') {
    const sub = args[0] ?? 'list';
    const store = new Store(databasePath(home), readScrolls(home), { home });
    try {
      if (sub === 'list') {
        const status = args[1] as ResumeIntentStatus | undefined;
        console.log(JSON.stringify(store.resumeIntents.list(status), null, 2));
      } else if (sub === 'create' && args[1]) {
        const input = JSON.parse(readFileSync(resolve(args[1]), 'utf8')) as CreateResumeIntentInput;
        console.log(JSON.stringify(store.resumeIntents.create(input), null, 2));
      } else if (sub === 'cancel' && args[1]) {
        console.log(JSON.stringify(store.resumeIntents.cancel(args[1], args[2]), null, 2));
      } else if (sub === 'tick') {
        const owner = ctx.flag('--owner') ?? 'cli';
        const deps = args.includes('--claude-code')
          ? new ClaudeCodeResumeAdapter({ runs: store.resumeIntents, ...stopWithCommand() }).toEngineDeps(owner)
          : args.includes('--web-chat')
            ? createWebChatResumeDeps({
                owner,
                allowedOrigins: [],
                driver: {
                  getActiveTab: async () => {
                    throw new Error('No live browser-worker driver bound in CLI tick.');
                  },
                  clickControl: async () => {
                    throw new Error('No live browser-worker driver bound in CLI tick.');
                  },
                },
              })
            : {
                owner,
                checkAvailability: () => ({ available: false, reason: 'Live adapter readiness probe required.' }),
                verifyIdentity: () => null,
                executeResume: () => ({ kind: 'failed' as const, reason: 'No live adapter bound in CLI tick.' }),
              };
        const res = await runResumeEngineTick(store.resumeIntents, deps);
        console.log(JSON.stringify(res, null, 2));
      } else {
        throw new Error('Usage: resume-intent list [status] | create <intent.json> | cancel <id> [reason] | tick');
      }
    } finally {
      store.close();
    }
  } else if (command === 'persona') {
    const sub = args[0];
    const action = args[1];
    const store = new Store(databasePath(home), readScrolls(home), { home });
    const persona = readConfig(home).personas;
    try {
      if (sub === 'hitl' && action === 'list') {
        console.log(formatMisatoPendingHitl(store.approvals(20), persona));
      } else if (sub === 'hitl' && action === 'decide' && args[2] && (args[3] === 'approve' || args[3] === 'reject')) {
        const res = await decideHitlThroughPersona(store, args[2], args[3], { persona, source: 'cli' });
        console.log(JSON.stringify(res, null, 2));
      } else if (sub === 'explain' && action) {
        const res = explainClassificationThroughPersona(store, action, persona);
        console.log(res.summary);
      } else {
        throw new Error(
          'Usage: persona hitl list | persona hitl decide <approvalId> approve|reject | persona explain <ref>',
        );
      }
    } finally {
      store.close();
    }
  } else if (command === 'eva') {
    const sub = args[0] ?? 'classes';
    if (sub === 'classes') {
      console.log(JSON.stringify(EVA_CLASS_SPECS, null, 2));
    } else if (sub === 'admit' && args[1]) {
      const req = JSON.parse(readFileSync(resolve(args[1]), 'utf8')) as EvaAdmissionRequest;
      const withPilots =
        req.pilotId && !req.pilots && !req.pilotRegistry ? { ...req, pilots: readConfig(home).pilots } : req;
      console.log(JSON.stringify(admitEvaJob(withPilots), null, 2));
    } else if (sub === 'limits') {
      // F-049-T06: what this machine gives EVA jobs (config.json eva.limits, or the defaults).
      console.log(JSON.stringify(readConfig(home).eva?.limits ?? defaultEvaLimits(), null, 2));
    } else if (sub === 'job-user') {
      // B-099-T02: EVA jobs run as a dedicated user once the owner set it up (docs/guides/eva-job-user.md).
      if (args[1] === 'off') {
        setEvaJobUser(home, null);
        console.log('EVA jobs run as you again.');
      } else if (args[1] && args[2]) {
        setEvaJobUser(home, { name: args[1], sharedRoot: args[2] });
        console.log(`EVA jobs run as ${args[1]} in ${args[2]}.`);
      } else {
        const u = readConfig(home).eva?.jobUser;
        console.log(u ? `EVA jobs run as ${u.name} in ${u.sharedRoot}.` : 'EVA jobs run as you (no job user set).');
      }
    } else if (sub === 'run-tools-03' || sub === 'jobs' || sub === 'reconcile') {
      // F-049-T13: EVA-03 jobs leave a durable receipt and their events on a sortie; an interrupted one is uncertain.
      const store = new Store(databasePath(home), readScrolls(home), { home });
      try {
        const jobs = new EvaJobs(store.db);
        const recovered = jobs.recover(store.ledger);
        if (recovered.length)
          console.error(
            `Interrupted EVA jobs, now uncertain (their processes may still be running): ${recovered.map((r) => r.id).join(', ')}. See nerv eva jobs; release one with nerv eva reconcile.`,
          );
        if (sub === 'jobs') {
          console.log(JSON.stringify(jobs.list(), null, 2));
        } else if (sub === 'reconcile') {
          if (!args[1] || !args[2])
            throw new Error('Usage: eva reconcile <jobId> <what you confirmed it did or did not do>');
          console.log(JSON.stringify(jobs.reconcile(store.ledger, args[1], args.slice(2).join(' ')), null, 2));
        } else {
          const jobId = `cli-${randomUUID()}`;
          const sortieId = store.ledger.openSortie(
            OWNER_SOURCE,
            'EVA-03: list tools (nerv eva run-tools-03)',
            'trusted',
          );
          let ok = false;
          try {
            const pool = new EvaPool(readConfig(home).eva?.limits ?? defaultEvaLimits());
            const result = await pool.run({ jobId, evaClass: 'eva-03' }, () =>
              runEva03Durably({
                jobs,
                ledger: store.ledger,
                sortieId,
                jobId,
                // Listing tools changes nothing outside the instance: no resource to hold for later jobs.
                key: `eva03:tools-process:${jobId}`,
                hash: argsHash({ command: 'run-tools-03' }),
                run: (onLedgerEvent) =>
                  runToolsProcessInEva03({
                    jobId,
                    home,
                    repoRoot: resolve(import.meta.dirname, '..'),
                    onLedgerEvent,
                    ...(readConfig(home).eva?.jobUser ? { jobUser: readConfig(home).eva!.jobUser! } : {}),
                  }),
              }),
            );
            ok = result.exitCode === 0 && !result.timedOut && !result.cancelled;
            console.log(JSON.stringify({ sortieId, ...result }, null, 2));
            if (!ok) process.exitCode = 1;
          } finally {
            // Whatever happened (refused, the runner threw, the job failed), the sortie does not stay open.
            store.ledger.close(sortieId, ok ? 'done' : 'failed');
          }
        }
      } finally {
        store.close();
      }
    } else {
      throw new Error(
        'Usage: eva classes | eva limits | eva job-user [<user> <folder> | off] | eva admit <request.json> | eva run-tools-03 | eva jobs | eva reconcile <jobId> <confirmed>',
      );
    }
  } else if (command === 'credentials') {
    if (args[0] === 'list') {
      for (const c of credentialList(home, webPushCreated(databasePath(home))))
        console.log(`${c.name.padEnd(9)} ${c.place}  ${c.when}`);
      return true;
    }
    if (args[0] !== 'rotate' || !['admin', 'telegram', 'cloud'].includes(args[1] ?? ''))
      throw new Error('Usage: credentials list | credentials rotate admin|telegram|cloud');
    const kind = args[1] as 'admin' | 'telegram' | 'cloud';
    if (kind === 'admin') {
      if (setting('TOKEN')) throw new Error('Unset NERV_TOKEN before rotating the file-backed admin credential.');
      rotateCredential(home, kind, randomBytes(32).toString('hex'));
      console.log('Admin credential rotated; the running service uses it now.');
    } else {
      const value = (
        await ctx.readSecret(`${kind === 'telegram' ? 'New BotFather token' : 'New cloud API key'} (not shown): `)
      ).trim();
      if (kind === 'telegram' ? !isTelegramToken(value) : value.length < 20 || /\s/.test(value))
        throw new Error(
          `That does not look like a ${kind === 'telegram' ? 'BotFather token' : 'cloud API key'}: nothing was saved.`,
        );
      rotateCredential(home, kind, value);
      console.log(`${kind === 'telegram' ? 'Telegram' : 'Cloud'} credential rotated; no secret was printed.`);
      if (kind === 'cloud') console.log(await ctx.reloadIfRunning(home, readConfig(home).port));
    }
  } else if (command === 'gmail') {
    // F-086-T05: the owner connects Gmail himself; the credential goes to a private file, never config.json or a log.
    const sub = args[0] ?? 'status';
    if (sub === 'status') console.log(gmailStatus(home));
    else if (sub === 'disconnect') console.log(await disconnectGmail(home));
    else if (sub === 'connect') {
      const compose = args.includes('--compose');
      const clientFile = ctx.flag('--client-file');
      let existing: ReturnType<typeof readGmailCredentials>;
      try {
        existing = readGmailCredentials(home);
      } catch {
        existing = undefined;
      }
      const client = clientFile
        ? readClientFile(clientFile)
        : existing
          ? { clientId: existing.clientId, clientSecret: existing.clientSecret }
          : {
              clientId: (await ctx.readSecret('Google OAuth client ID (Desktop app; not shown): ')).trim(),
              clientSecret: (await ctx.readSecret('Google OAuth client secret (not shown): ')).trim(),
            };
      if (!client.clientId || !client.clientSecret)
        throw new Error(`Both the client ID and the client secret are needed. ${GMAIL_NOT_CONNECTED}`);
      const { scopes } = await connectGmail({ home, ...client, compose, print: (line) => console.log(line) });
      console.log(
        `${gmailStatus(home)} Scopes: ${scopes.join(' ')}. The credential is in ${home} (mode 600); no secret was printed.`,
      );
      if (clientFile) console.log(`You can now delete the downloaded client file: ${clientFile}`);
    } else throw new Error('Usage: gmail connect [--compose] [--client-file FILE] | gmail status | gmail disconnect');
  } else if (command === 'telegram') {
    // telegram link [CHAT_ID]: binds Aoba to the private chat that sent /start to the bot.
    // telegram token: asks for the BotFather token without showing it, checks its format and saves it privately.
    if (args[0] === 'token') {
      const path = telegramTokenPath(home);
      const token = (
        await ctx.readSecret('Paste the bot token from @BotFather (it is not shown), then Enter: ')
      ).trim();
      if (!isTelegramToken(token))
        throw new Error(
          'That does not look like a BotFather token (digits, a colon, then letters and digits). Nothing was saved.',
        );
      mkdirSync(home, { recursive: true, mode: 0o700 });
      writeFileSync(path, token + '\n', { mode: 0o600 });
      chmodSync(path, 0o600);
      console.log(`Saved to ${path}. Now send /start to your bot in Telegram, then run: nerv telegram link`);
    } else {
      if (args[0] !== 'link') throw new Error('Usage: telegram token | telegram link [CHAT_ID]');
      const botToken = readTelegramToken(home);
      if (!botToken)
        throw new Error(
          `No Telegram bot token at ${telegramTokenPath(home)}. Run: nerv telegram token (it asks for the token from @BotFather and saves it there).`,
        );
      if (readConfig(home).telegram && !args.includes('--relink')) {
        console.log(
          `Already linked to chat ${readConfig(home).telegram!.chatId}: nothing to do. To link another chat, run: nerv telegram link --relink`,
        );
      } else {
        const api = new TelegramApi(botToken, telegramBase());
        const chats = await startChats(api);
        const wanted = args[1] && /^\d+$/.test(args[1]) ? Number(args[1]) : undefined;
        const pick =
          wanted !== undefined ? chats.find((c) => c.chatId === wanted) : chats.length === 1 ? chats[0] : undefined;
        if (!pick) {
          if (!chats.length) throw new Error(`No /start found. ${await diagnoseNoStart(api)}`);
          throw new Error(
            `Several chats sent /start; choose one: ${chats.map((c) => `telegram link ${c.chatId} (${c.name})`).join(' | ')}`,
          );
        }
        updateConfig(home, (current) => ({ ...current, telegram: { chatId: pick.chatId } }), {});
        readConfig(home);
        console.log(`Aoba linked to ${pick.name} (chat ${pick.chatId}). Restart the service to start it.`);
      }
    }
  } else if (command === 'open' && args.includes('--phone')) {
    // F-118: open --phone mints a one-use pairing code (5 minutes) that the installed phone app swaps for a device credential.
    // F-118-T05: --qr also shows a QR of the dashboard link with the code in its fragment (10 minutes): scanned, Safari
    // shows the code and how to install the app; the installed app takes it. --url is the address the phone opens,
    // otherwise config phone.url, else this machine's tailnet name (where tailscale serve answers): the same helper as
    // Settings (B-128).
    const config = readConfig(home);
    const qr = args.includes('--qr');
    let base: string | undefined;
    if (qr) {
      const given = ctx.flag('--url');
      base = given !== undefined ? pairingBase(given) : await phoneBaseFor(home, config.port)();
      if (given !== undefined && !base) throw new Error('--url takes the http(s) address the phone opens.');
      if (!base)
        throw new Error(
          'No address for the phone: give it with --url https://NAME.TAILNET.ts.net (where tailscale serve answers), or set "phone": {"url": …} in config.json.',
        );
    }
    const response = await fetch(`http://127.0.0.1:${config.port}/api/device/codes`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${readToken(home)}`,
        ...(base ? { 'content-type': 'application/json' } : {}),
      },
      body: base ? JSON.stringify({ base }) : undefined,
    }).catch(() => {
      throw new Error('NERV Agency is not running: start it with serve, launch or service start.');
    });
    const value = (await response.json()) as {
      code?: string;
      expiresInMs?: number;
      link?: string;
      qr?: string[];
      qrError?: string;
      error?: string;
    };
    if (!response.ok || !value.code) throw new Error(value.error ?? 'Could not create a pairing code.');
    const valid = `one use, valid ${Math.round((value.expiresInMs ?? 0) / 60_000)} minutes`;
    if (qr)
      console.log(
        (value.qr ? terminalQr(value.qr) + '\n' : `No QR: ${value.qrError ?? 'none returned'}\n`) +
          `Pairing code: ${value.code} (${valid})\n` +
          `Link: ${value.link}\n` +
          'Scan it with the phone: Safari opens the dashboard and shows the code (it never pairs). There, Share → Add to ' +
          'Home Screen, open NERV from the Home Screen and type the code. (iOS opens a scanned link in Safari, never in ' +
          'the installed app.)',
      );
    else
      console.log(
        `Pairing code: ${value.code} (${valid})\n` +
          `Link: http://127.0.0.1:${config.port}/ on this computer, or its address on your network (Tailscale).\n` +
          'On the phone, open NERV from the Home Screen and type the code. For a QR to scan: nerv open --phone --qr.',
      );
  } else if (command === 'open') {
    // open dashboard: the same sign-in, landing on the live dashboard instead of the workspace. open full (B-184): the
    // workspace's full dashboard; the sign-in lives in page memory, so typing /full afterwards would ask again.
    const page = args.includes('full') ? '/full' : args.includes('dashboard') ? '/dashboard/' : '/';
    await ctx.openPage(home, page, args.includes('--print'));
  } else if (command === 'base') {
    // base: show this machine's identity; base ID "Name": change it (restart the service to show it everywhere).
    if (args[0] === 'pubkey') {
      const k = baseKey(home);
      console.log(`${k.publicKey}\nFingerprint: ${fingerprint(k.publicKey)}`);
    } else if (args.length) {
      const b = setBase(home, { id: (args[0] ?? '').toUpperCase(), name: args.slice(1).join(' ') });
      console.log(`Base set: ${b.id} · ${b.name}. Restart the service to apply it.`);
    } else if (args.length === 0) {
      const b = readConfig(home).base;
      console.log(`${b.id} · ${b.name}`);
    }
  } else if (command === 'chat') {
    // A request to Misato through the running service. It plans, the gate reviews each action, and the reply comes back.
    const message = args.join(' ');
    if (!message) throw new Error('Usage: chat "what you want"');
    const config = readConfig(home);
    const token = readToken(home);
    const requestId = randomUUID();
    const lang = requestLanguage(message, [], config.language);
    let lastAhead = 0;
    const queuePoll = setInterval(() => {
      void fetch(`http://127.0.0.1:${config.port}/api/queue`, {
        headers: { authorization: `Bearer ${token}` },
      })
        .then((r) => (r.ok ? (r.json() as Promise<{ queued?: { id: string; ahead: number }[] }>) : null))
        .then((q) => {
          const item = q?.queued?.find((entry) => entry.id === requestId);
          if (item && item.ahead > 0 && item.ahead !== lastAhead) {
            lastAhead = item.ahead;
            console.log(formatQueuedMessage(item.ahead, lang));
          }
        })
        .catch(() => {});
    }, 200);
    queuePoll.unref();
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${config.port}/api/chat`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message, conversation: 'cli', requestId }),
      }).catch(() => {
        throw new Error('NERV Agency is not running: start it with serve or service start.');
      });
    } finally {
      clearInterval(queuePoll);
    }
    const value = (await response.json()) as {
      reply?: string;
      error?: string;
      sortieId?: string;
      steps?: { tool?: string; outcome: string; reason?: string; error?: string }[];
      waiting?: { approvalId: string; tool: string }[];
      base?: { id: string; name: string };
    };
    if (!response.ok) throw new Error(value.error ?? 'Chat failed.');
    for (const s of value.steps ?? [])
      console.log(
        `· ${s.tool ?? '(invalid reply)'} → ${s.outcome}${s.error ? ` · ${s.error}` : s.reason ? ` · ${s.reason}` : ''}`,
      );
    // Dispatched (F-036): the main base's Misato answered; its cards are decided there (Aoba or its dashboard).
    for (const w of value.waiting ?? [])
      console.log(
        value.base
          ? `⏸ ${w.tool} waits for you on ${value.base.name}: decide it on Aoba or on ${value.base.name}'s dashboard`
          : `⏸ ${w.tool} waits for you: approve ${w.approvalId} | reject ${w.approvalId}`,
      );
    console.log(value.reply ?? `[no reply: ${value.error}]`);
    console.log(
      value.base
        ? `— answered by ${value.base.name} (${value.base.id}), sortie ${value.sortieId} there`
        : `— sortie ${value.sortieId}`,
    );
    if (!value.reply) process.exitCode = 1;
  } else if (command === 'instrumentality') {
    // Runs tonight's consolidation now, through the running service (it needs the brain's model).
    const config = readConfig(home);
    const response = await fetch(`http://127.0.0.1:${config.port}/api/memory/consolidate`, {
      method: 'POST',
      headers: { authorization: `Bearer ${readToken(home)}` },
    }).catch(() => {
      throw new Error('NERV Agency is not running: start it with serve, launch or service start.');
    });
    const value = (await response.json()) as {
      summary?: string;
      exchanges?: number;
      proposed?: number;
      skipped?: number;
      error?: string;
    };
    if (!response.ok || value.error) throw new Error(value.error ?? 'Consolidation failed.');
    console.log(
      `${value.exchanges} exchange(s) consolidated · ${value.proposed} fact(s) proposed as cards · ${value.skipped} already known${value.summary ? `\n${value.summary}` : ''}`,
    );
  } else if (command === 'devices') {
    // F-118-T03: the paired phones (name, last use) and revoking one; its next request is refused and it asks to pair.
    const [sub = 'list', ...rest] = args;
    if (!(sub === 'list' && !rest.length) && !(sub === 'revoke' && rest.length))
      throw new Error('Usage: devices [list] | devices revoke NAME|ID');
    const config = readConfig(home);
    const call = async (path: string, method = 'GET') => {
      const response = await fetch(`http://127.0.0.1:${config.port}/api/${path}`, {
        method,
        headers: { authorization: `Bearer ${readToken(home)}` },
      }).catch(() => {
        throw new Error('NERV Agency is not running: start it with serve, launch or service start.');
      });
      const value = (await response.json()) as { devices?: DeviceInfo[]; error?: string };
      if (!response.ok) throw new Error(value.error ?? `Request failed (${response.status}).`);
      return value;
    };
    const list = (await call('devices')).devices ?? [];
    if (sub === 'list') console.log(formatDevices(list, Date.now()));
    else {
      const found = matchDevice(list, rest.join(' '));
      if ('error' in found) throw new Error(found.error);
      await call(`devices/${encodeURIComponent(found.device.id)}`, 'DELETE');
      console.log(
        `Revoked ${found.device.name} (${found.device.id}): its next request is refused and it asks to pair again (nerv open --phone).`,
      );
    }
  } else if (command === 'sessions') {
    // Ends every dashboard session (F-039): each open dashboard asks to sign in again; the admin token is unchanged.
    if (args[0] !== 'revoke') throw new Error('Usage: sessions revoke');
    const config = readConfig(home);
    const response = await fetch(`http://127.0.0.1:${config.port}/api/session/revoke`, {
      method: 'POST',
      headers: { authorization: `Bearer ${readToken(home)}` },
    }).catch(() => {
      throw new Error('NERV Agency is not running: start it with serve, launch or service start.');
    });
    const value = (await response.json()) as { revoked?: number; error?: string };
    if (!response.ok) throw new Error(value.error ?? 'Revoke failed.');
    console.log(`${value.revoked ?? 0} dashboard session(s) ended. Open the dashboard again with: open dashboard`);
  } else if (command === 'tools') {
    // F-021: MCP servers and their tools; deny by default: a tool is offered to Misato only once granted here.
    const [sub, target, ...rest] = args;
    const usage = `Usage: tools [--names] | tools add ID COMMAND [ARGS…] | tools add ID https://HOST/mcp | tools remove ID | tools token ID [status] | tools grant SERVER/TOOL [--effect ${effects.join('|')}] [--eva 00|01|02|03] [--allow-tainted] | tools revoke SERVER/TOOL | tools regrant | tools mine ID [off]`;
    if (sub === '--names') {
      if (target !== undefined) throw new Error(usage);
      let config: ReturnType<typeof readConfig>;
      try {
        config = readConfig(home);
      } catch {
        // F-159-T09: a parse or validation error can echo part of config.json (a URL, command, arg or path).
        throw new Error('Could not read config.json: it is invalid.');
      }
      const tools = config.tools ?? { mcp: [], grants: [] };
      const byText = (a: string, b: string) => a.localeCompare(b);
      const servers = tools.mcp
        .filter((s) => !s.off)
        .map((s) => ({
          id: s.id,
          tools: tools.grants
            .filter((g) => g.server === s.id)
            .map((g) => g.tool)
            .sort(byText),
        }))
        .sort((a, b) => byText(a.id, b.id));
      const codingRepos = (config.codingRepos ?? []).map((r) => r.id).sort(byText);
      console.log(JSON.stringify({ servers, codingRepos }, null, 2));
      return true;
    }
    const config = readConfig(home);
    const tools = config.tools ?? { mcp: [], grants: [] };
    const opt = (name: string, d: string) => {
      const i = rest.indexOf('--' + name);
      return i >= 0 ? (rest[i + 1] ?? d) : d;
    };
    const mine = ownServers(home, tools.mcp);
    const listOf = async (id: string) => {
      const s = tools.mcp.find((x) => x.id === id);
      if (!s) throw new Error(`No MCP server ${id}: nerv tools add ${id} COMMAND …`);
      if (s.off) throw new Error(`${id} is off: nerv modules on ${id}, then grant.`);
      const c = connectWithToken(home, s);
      try {
        return { list: await c.listTools(), name: c.serverName };
      } finally {
        c.close();
      }
    };
    if (!sub) {
      console.log(`NERV · ${builtinToolDescriptors.length} built-in tool(s)`);
      // F-176-T01: NERV's own first, then the servers by name; tools by name within each.
      const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
      for (const descriptor of [...builtinToolDescriptors].sort(byName))
        console.log(`   ${descriptor.name} · ${descriptor.effect} · version ${descriptor.version}`);
      if (!tools.mcp.length) {
        console.log(
          'No MCP servers yet. Add one, for example: nerv tools add files npx -y @modelcontextprotocol/server-filesystem ~/NERV-files',
        );
      }
      for (const s of [...tools.mcp].sort((a, b) => a.id.localeCompare(b.id))) {
        if (s.off) {
          const kept = tools.grants.filter((g) => g.server === s.id).length;
          console.log(`${s.id} · ${serverLabel(s)} · off, not asked: nerv modules on ${s.id} · ${kept} grant(s) kept`);
          continue;
        }
        let list: McpTool[];
        try {
          ({ list } = await listOf(s.id));
        } catch (e) {
          console.log(
            `${s.id} · ${serverLabel(s)}\n   could not list its tools: ${e instanceof Error ? e.message : 'unknown error'}`,
          );
          continue;
        }
        console.log(`${s.id} · ${serverLabel(s)} · ${list.length} tool(s)${mine.has(s.id) ? ' · yours' : ''}`);
        for (const t of [...list].sort(byName)) {
          const g = tools.grants.find((x) => x.server === s.id && x.tool === t.name);
          const fp = toolFingerprint(t);
          const state = !g
            ? 'not granted'
            : g.fingerprint !== fp
              ? 'SUSPENDED: changed since granted, grant it again'
              : `granted ${g.effect} · EVA-${g.eva}${g.allowTainted ? ' · runs after tool results' : ''}`;
          const hint =
            t.annotations?.destructiveHint === true
              ? ' · destructive'
              : t.annotations?.readOnlyHint === true
                ? ' · read-only'
                : '';
          console.log(
            `   ${toolName(s.id, t.name)}${hint} · ${state}\n      ${(t.description ?? '').split('\n')[0]!.slice(0, 140)}`,
          );
        }
      }
    } else if (sub === 'add') {
      const command = rest[0];
      if (!target || !command) throw new Error(usage);
      // F-123: a URL is a server already running elsewhere (a hub on the tailnet), reached over streamable HTTP.
      const remote = /^[a-z]+:\/\//i.test(command);
      if (remote && rest.length > 1) throw new Error(usage);
      const why = remote ? urlRefusal(command) : undefined;
      if (why) throw new Error(`MCP server ${target}: ${why}.`);
      saveTools(home, {
        ...tools,
        mcp: [
          ...tools.mcp.filter((x) => x.id !== target),
          remote ? { id: target, url: command } : { id: target, command, args: rest.slice(1) },
        ],
        // A server replaced under the same id keeps no grant made for the old one.
        grants: tools.grants.filter((g) => g.server !== target),
      });
      unmarkOwnServer(home, target);
      console.log(
        `MCP server ${target} added. Its tools are not offered to Misato until you grant them: nerv tools${remote ? '\nNothing is sent to it until NERV lists or calls its tools.' : ''}`,
      );
    } else if (sub === 'token') {
      // F-229: a url server's bearer token, typed at a hidden prompt into the private key store; status says only
      // whether it is set.
      const s = tools.mcp.find((x) => x.id === target);
      const extra = rest.filter((a) => a !== '--stdin');
      if (!s || !isHttpServer(s) || extra.length > 1 || (extra[0] !== undefined && extra[0] !== 'status'))
        throw new Error(`${usage}\ntools token ID is for a server added by URL.`);
      if (extra[0] === 'status') console.log(mcpTokenStatus(home, s));
      else {
        writeMcpToken(home, s, await ctx.readSecret(`Token for ${s.id} (not shown): `));
        console.log(
          `Saved to NERV's private key store (readable only by you), sent only to ${new URL(s.url).host}. ${mcpTokenStatus(home, s)}.`,
        );
      }
    } else if (sub === 'remove') {
      if (!target || !tools.mcp.some((x) => x.id === target)) throw new Error(usage);
      saveTools(home, {
        mcp: tools.mcp.filter((x) => x.id !== target),
        grants: tools.grants.filter((g) => g.server !== target),
      });
      removeMcpTokens(home, target);
      unmarkOwnServer(home, target);
      console.log(`MCP server ${target} removed, with its grants and token.`);
    } else if (sub === 'mine') {
      // B-585: only the owner, in a terminal: no tool, message, job or API route marks a server.
      if (!target || rest.length > 1 || (rest[0] !== undefined && rest[0] !== 'off')) throw new Error(usage);
      if (rest[0] === 'off')
        console.log(
          unmarkOwnServer(home, target)
            ? `${target} is no longer marked as yours: after reading from it, NERV asks before each change.`
            : `${target} was not marked as yours.`,
        );
      else {
        await markOwnServer(home, target, {
          interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
          ask: async (question) => {
            const lines = createInterface({ input: process.stdin, output: process.stdout });
            try {
              return await lines.question(question);
            } finally {
              lines.close();
            }
          },
        });
        console.log(
          `${target} is marked as yours at this address. A mail, a web page or another server beside it still asks. Back: nerv tools mine ${target} off`,
        );
      }
    } else if (sub === 'regrant') {
      if (target) throw new Error(usage);
      const res = await regrantChangedTools({
        home,
        listTools: async (srv) => {
          const c = connectWithToken(home, srv);
          try {
            return await c.listTools();
          } finally {
            c.close();
          }
        },
      });
      for (const line of formatRegrantLines(res)) console.log(line);
    } else if (sub === 'grant' || sub === 'revoke') {
      const parsed = parseServerTool(target);
      if (!parsed) throw new Error(usage);
      const { server, tool } = parsed;
      if (sub === 'revoke') {
        saveTools(home, { ...tools, grants: tools.grants.filter((g) => !(g.server === server && g.tool === tool)) });
        console.log(`${toolName(server, tool)} revoked: Misato no longer sees it.`);
      } else {
        const { list, name } = await listOf(server);
        const t = list.find((x) => x.name === tool);
        if (!t) throw new Error(`${server} has no tool ${tool}: nerv tools lists them.`);
        // A change runs in EVA-01 (bounded) by default: EVA-00 is shadow work and refuses every outside effect.
        const effect = opt('effect', 'read'),
          eva = opt('eva', effect === 'read' ? '00' : '01');
        const srv = tools.mcp.find((x) => x.id === server)!;
        // A server that names itself blueprints is guarded as Blueprints under any id.
        const no = grantRefusal(t, effect, eva, isHttpServer(srv), name === BLUEPRINTS_SERVER ? name : server);
        if (no) throw new Error(`${toolName(server, tool)} not granted: ${no}.`);
        // B-175-T06: the stage 2 opt-in; granting again without the flag turns it off. validateTools refuses it
        // on anything but a read on a command server or a tailnet url server.
        const allowTainted = rest.includes('--allow-tainted');
        saveTools(home, {
          ...tools,
          grants: [
            ...tools.grants.filter((g) => !(g.server === server && g.tool === tool)),
            {
              server,
              tool,
              effect: effect as Effect,
              eva: eva as Eva,
              fingerprint: toolFingerprint(t),
              ...(allowTainted ? { allowTainted: true as const } : {}),
            },
          ],
        });
        // The Pattern the gate gives it with trusted context and no Scrolls of its own (untrusted input raises it).
        const pattern = patternOf(effect as Effect, 'trusted', toolName(server, tool), defaultPolicy);
        const how =
          pattern === 'green'
            ? 'Pattern Green'
            : pattern === 'orange'
              ? 'Pattern Orange: the MAGI vote on each call, Blue after untrusted input'
              : 'Pattern Blue: you approve each call on a card';
        console.log(
          `${toolName(server, tool)} granted as ${effect === 'read' ? 'a read' : effect} (${how}), EVA-${eva}${eva === '03' ? ': it will not run until EVAs exist' : ''}. Pinned to its current description: if the server changes it, the grant is suspended.${allowTainted ? ' It also runs in a conversation that saw a tool result; grant it again without --allow-tainted to stop that.' : ''}`,
        );
      }
    } else throw new Error(usage);
  } else if (command === 'modules') {
    // F-159: one switch per MCP server and built-in pack. Off keeps grants and data; `tools remove` drops a server.
    const [sub, id] = args;
    const usage = 'Usage: modules | modules on NAME | modules off NAME';
    if (!sub) {
      const config = readConfig(home);
      const listing: ServerListing = [];
      for (const s of config.tools?.mcp ?? []) {
        if (s.off) continue;
        let c: ReturnType<typeof connectWithToken> | undefined;
        try {
          c = connectWithToken(home, s);
          await c.listTools();
          listing.push({ server: s.id });
        } catch (e) {
          listing.push({ server: s.id, error: e instanceof Error ? e.message : 'could not list its tools' });
        } finally {
          c?.close();
        }
      }
      for (const m of listModules(config, builtinPackRegistry, listing)) {
        const reach = !m.on
          ? 'not asked while off'
          : m.reachable === false
            ? `not reachable: ${m.why ?? 'unknown'}`
            : 'reachable';
        console.log(`${m.name} (${m.id}) · ${m.on ? 'on' : 'off'} · ${reach} · ${m.tools} tool(s)`);
      }
    } else if ((sub === 'on' || sub === 'off') && id && args.length === 2) {
      const m = setModuleOn(home, id, sub === 'on');
      const grants = (readConfig(home).tools?.grants ?? []).filter((g) => m.servers.includes(g.server)).length;
      console.log(
        sub === 'off'
          ? `${m.name} is off: Misato is offered none of its tools, its dashboard cards hide and nothing calls it; its ${grants} grant(s) and its data are kept. Turn it back on: nerv modules on ${m.id}`
          : `${m.name} is on: its tools are offered again as granted, no new grant needed.`,
      );
    } else throw new Error(usage);
  } else if (command === 'apps') {
    // F-265-T03: the apps the owner registered (docs/decisions/app-contract.md).
    await runApps(args, appsTerminal(home));
  } else if (command === 'pilots') {
    // F-045: the owner's permanent agents. Slice 1: they advise Misato before it plans, by domain keywords.
    const [sub, id, ...rest] = args;
    const config = readConfig(home);
    const roster = config.pilots ?? [];
    const opt = (name: string) => {
      const i = rest.indexOf('--' + name);
      return i >= 0 ? rest[i + 1] : undefined;
    };
    const find = () => {
      const p = roster.find((x) => x.id === id);
      if (!p) throw new Error(`No pilot ${id ?? ''}: nerv pilots lists them.`);
      return p;
    };
    const checkModel = async (model: string) => {
      const found = await detectOllama(setting('OLLAMA') ?? ollamaUrlOf(config.models));
      if (found.reachable && !found.models.some((m) => m.name === model))
        throw new Error(`Ollama has no model ${model}: ollama pull ${model} first, or pick one from nerv models.`);
    };
    const usage =
      'Usage: pilots | pilots generic MODEL|off | pilots add ID --name NAME --domain "WHAT IT KNOWS" --keywords a,b,c --model MODEL [--role ROLE] [--skills a,b] [--tools a,b] [--memory-scope SCOPE] [--eva-class eva-00|eva-01|eva-02|eva-03] [--stage prototype|test|production] [--parent ID] [--pack GAUNTLET-PACK] | pilots set ID [--name …] [--role …] [--domain …] [--keywords …] [--skills …] [--tools …] [--model …] [--memory-scope …] [--eva-class …] [--stage …] [--pack …] | pilots rename ID NAME | pilots pin|unpin|retire|restore ID';
    const list = (v: string | undefined) =>
      v === undefined
        ? undefined
        : v
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean);
    if (!sub) {
      console.log(describePilots(roster, config.models.roles?.consultant?.model ?? null));
    } else if (sub === 'generic') {
      // The generic pilot is the consultant role (F-025): `pilots generic MODEL|off` is `models set consultant MODEL|off`.
      if (!id) throw new Error('Usage: pilots generic MODEL | pilots generic off');
      const found = await detectOllama(setting('OLLAMA') ?? ollamaUrlOf(config.models));
      writeModels(
        home,
        planModels(
          config.models,
          { consultant: id === 'off' ? null : { model: id } },
          found.reachable ? found.models.map((m) => m.name) : undefined,
        ),
      );
      console.log(
        `Generic pilot ${id === 'off' ? 'off' : `on ${id}`}. ${await ctx.reloadIfRunning(home, config.port)}`,
      );
    } else if (sub === 'add') {
      if (!id || !opt('name') || !opt('domain') || !opt('keywords') || !opt('model')) throw new Error(usage);
      await checkModel(opt('model')!);
      savePilots(
        home,
        addPilot(roster, {
          id,
          name: opt('name')!,
          ...(opt('role') !== undefined ? { role: opt('role')! } : {}),
          domain: opt('domain')!,
          keywords: list(opt('keywords'))!,
          ...(opt('skills') !== undefined ? { skills: list(opt('skills'))! } : {}),
          ...(opt('tools') !== undefined ? { tools: list(opt('tools'))! } : {}),
          model: opt('model')!,
          ...(opt('memory-scope') !== undefined ? { memoryScope: opt('memory-scope')! } : {}),
          ...(opt('eva-class') !== undefined ? { evaClass: opt('eva-class') as EvaClass } : {}),
          stage: (opt('stage') ?? 'prototype') as Stage,
          parent: opt('parent') ?? 'generic',
          ...(opt('pack') !== undefined ? { pack: opt('pack')! } : {}),
        }),
      );
      console.log(`Pilot ${id} added (prototype unless set). It advises Misato on requests with its keywords.`);
    } else if (sub === 'rename') {
      const p = find();
      const newName = rest[0];
      if (!newName || newName.startsWith('--')) throw new Error('Usage: pilots rename ID NAME');
      savePilots(home, updatePilot(roster, p.id, { name: newName }));
      console.log(`Pilot ${p.id} renamed to ${newName.trim()}.`);
    } else if (sub === 'set') {
      const p = find();
      const model = opt('model');
      if (model) await checkModel(model);
      savePilots(
        home,
        updatePilot(roster, p.id, {
          ...(opt('name') ? { name: opt('name')! } : {}),
          ...(opt('role') !== undefined ? { role: opt('role')! } : {}),
          ...(opt('domain') ? { domain: opt('domain')! } : {}),
          ...(opt('keywords') ? { keywords: list(opt('keywords'))! } : {}),
          ...(opt('skills') !== undefined ? { skills: list(opt('skills'))! } : {}),
          ...(opt('tools') !== undefined ? { tools: list(opt('tools'))! } : {}),
          ...(model ? { model } : {}),
          ...(opt('memory-scope') !== undefined ? { memoryScope: opt('memory-scope')! } : {}),
          ...(opt('eva-class') !== undefined ? { evaClass: opt('eva-class') as EvaClass } : {}),
          ...(opt('stage') ? { stage: opt('stage') as Stage } : {}),
          ...(opt('pack') !== undefined ? { pack: opt('pack')! } : {}),
        }),
      );
      // F-054-T04: a move to a later stage is a promotion, kept for the chronicle (append-only; the config edit stays).
      const stage = opt('stage');
      let promoted = '';
      if (stage && STAGES.indexOf(stage as Stage) > STAGES.indexOf(p.stage)) {
        try {
          const s = new Store(databasePath(home), readScrolls(home), { home });
          try {
            recordPromotion(s.db, p, p.stage, stage, new Date().toISOString());
            promoted = ` Promoted from ${p.stage} to ${stage}: in the chronicle.`;
          } finally {
            s.db.close();
          }
        } catch {
          promoted = ' The promotion could not be recorded in the chronicle.';
        }
      }
      console.log(`Pilot ${p.id} changed.${promoted}`);
    } else if (['pin', 'unpin', 'retire', 'restore'].includes(sub)) {
      const p = find();
      const on = sub === 'pin' || sub === 'retire';
      const field = sub === 'pin' || sub === 'unpin' ? 'pinned' : 'retired';
      savePilots(home, setPilotFlag(roster, p.id, field, on));
      console.log(
        `Pilot ${p.id} ${sub === 'pin' ? 'pinned: chosen first when its keywords match' : sub === 'unpin' ? 'unpinned' : sub === 'retire' ? 'retired: never chosen, kept in the roster' : 'restored'}.`,
      );
    } else throw new Error(usage);
  } else if (command === 'models') {
    // F-038: see the routes and what Ollama has; pick Misato's and Casper's model; the cloud route on or off; its key.
    const [sub, a1, a2] = args;
    const config = readConfig(home);
    if (!sub) {
      const found = await detectOllama(setting('OLLAMA') ?? ollamaUrlOf(config.models));
      let key: boolean;
      try {
        key = !!readModelKey(home);
      } catch {
        key = false;
      }
      // F-156: the month's estimated cloud spend, read from this machine's usage records.
      const store = new Store(databasePath(home), readScrolls(home), { home });
      let spend: CloudSpend;
      let unpriced: string[];
      try {
        const since = monthStart(new Date());
        const prices = readPrices(home);
        spend = store.usage.cloudSpend(since, prices);
        unpriced = store.usage.unpricedCloudModels(since, prices);
      } finally {
        store.close();
      }
      console.log(modelsReport(config.models, key, found, cloudBudgetLine(config.models.cloud, spend, unpriced)));
    } else if (sub === 'cloud' && a1 === 'categories' && !a2) {
      console.log(cloudCategoriesReport(config.models.cloud));
    } else if (sub === 'pilot-choice') {
      // F-155-T02: propose the cheapest passing model per pilot from the Gauntlet ledger; it applies nothing.
      const opts = Object.fromEntries(args.slice(1).map((f) => f.split('=')));
      const { text } = runPilotChoice({
        pricesPath: join(home, 'model-prices.json'),
        map: opts['map'] ?? '',
        // B-274-T01: with no map, every active pilot of the roster, each graded on the pack stored with it.
        pilots: (config.pilots ?? [])
          .filter((p) => !p.retired)
          .map((p) => ({ id: p.id, does: p.role ?? p.domain, ...(p.pack ? { pack: p.pack } : {}) })),
        threshold: opts['threshold'] ?? '0.9',
        maxAgeDays: opts['max-age-days'] ?? '30',
        now: new Date().toISOString(),
        ...(opts['previous'] ? { previous: opts['previous'] } : {}),
      });
      console.log(text);
    } else if (sub === 'key') {
      const value = (await ctx.readSecret('Claude API key (not shown): ')).trim();
      if (value.length < 20 || /\s/.test(value))
        throw new Error('That does not look like an API key: nothing was saved.');
      const file = join(home, 'anthropic-key');
      writeFileSync(file, value + '\n', { mode: 0o600 });
      chmodSync(file, 0o600);
      console.log(`Saved to ${file} (readable only by you). Turn the route on with: models cloud on`);
      console.log(await ctx.reloadIfRunning(home, config.port));
    } else {
      const change: ModelChange =
        sub === 'set' && (a1 === 'misato' || a1 === 'casper' || a1 === 'consultant')
          ? parseRoleSet(a1, args.slice(2), config.models.short)
          : sub === 'short' && a1 && a2 && !args[3]
            ? { short: { name: a1, model: a2 } }
            : sub === 'cloud' && (a1 === 'on' || a1 === 'off')
              ? { cloud: { enabled: a1 === 'on', ...(a2 ? { model: a2 } : {}) } }
              : sub === 'subscription' && (a1 === 'on' || a1 === 'off') && !a2
                ? { subscription: { enabled: a1 === 'on' } }
                : sub === 'cloud' && (a1 === 'allow' || a1 === 'deny') && a2 && !args[3]
                  ? { cloud: { enabled: !!config.models.cloud?.enabled, categories: { [a2]: a1 } } }
                  : sub === 'cloud' && (a1 === 'limit' || a1 === 'rate') && a2 && !args[3]
                    ? {
                        cloud: {
                          enabled: !!config.models.cloud?.enabled,
                          [a1 === 'limit' ? 'monthlyLimitEur' : 'eurPerUsd']: Number(a2),
                        },
                      }
                    : (() => {
                        throw new Error(
                          'Usage: models | models set misato|consultant local MODEL | cloud [haiku|sonnet|opus] | models set casper MODEL | models set consultant off | models short haiku|sonnet|opus MODEL | models cloud on|off [MODEL] | models subscription on|off | models set misato subscription [haiku|sonnet|opus] | models cloud limit EUROS | models cloud rate EUR_PER_USD | models pilot-choice [map=PILOT:PACK,...] [threshold=0.9] [max-age-days=30] [previous=FILE] | models key',
                        );
                      })();
      const refused = notHere(change);
      if (refused) throw new Error(refused);
      const found = await detectOllama(setting('OLLAMA') ?? ollamaUrlOf(config.models));
      writeModels(
        home,
        planModels(config.models, change, found.reachable ? found.models.map((m) => m.name) : undefined),
      );
      console.log(`Saved. ${await ctx.reloadIfRunning(home, config.port)}`);
    }
  } else if (command === 'printer') {
    // F-087-T08: the LAN printer's access code, typed at a hidden prompt, into the private key store; never shown.
    if (args[0] !== 'code' || args[1] !== undefined) throw new Error('Usage: printer code');
    writePrinterAccessCode(home, await ctx.readSecret("The printer's LAN access code (not shown): "));
    console.log("Saved to NERV's private key store (readable only by you).");
  } else if (command === 'seats') {
    const config = readConfig(home);
    const sub = args[0] ?? 'check';
    if (sub === 'key') {
      const id = args[1];
      if (!id) throw new Error('Usage: seats key <seat-id>');
      const entry = (config.seats ?? []).find((s) => s.id === id);
      if (!entry) throw new Error(`Unknown seat ${id}: configure it under seats in config.json first.`);
      const value = (await ctx.readSecret(`API key for seat ${id} (not shown): `)).trim();
      writeSeatKey(home, id, value);
      console.log(`Saved to ${seatKeyPath(home, id)} (readable only by you).`);
    } else if (sub === 'check' || sub === 'list') {
      const seats = config.seats ?? [];
      if (!seats.length) {
        console.log('No extra cloud seats configured.');
      } else {
        const pool = new SeatPool(seats, (id) => readSeatKey(home, id));
        const states = await pool.checkAll();
        for (const s of states) {
          console.log(`${s.id.padEnd(20)} ${s.provider}/${s.model}  ${s.status}${s.reason ? ` (${s.reason})` : ''}`);
        }
      }
    } else {
      throw new Error('Usage: seats [check | key <seat-id>]');
    }
  } else if (command === 'reload') {
    // The running brain re-reads config.json and anthropic-key; a broken file keeps the last working settings.
    const config = readConfig(home);
    const response = await fetch(`http://127.0.0.1:${config.port}/api/models/reload`, {
      method: 'POST',
      headers: { authorization: `Bearer ${readToken(home)}` },
    }).catch(() => {
      throw new Error('NERV Agency is not running: start it with serve or service start.');
    });
    const value = (await response.json()) as { error?: string; kept?: boolean; models?: unknown };
    if (!response.ok)
      throw new Error(
        `${value.error ?? 'Reload failed.'}${value.kept ? ' The previous model settings stay in use.' : ''}`,
      );
    console.log(JSON.stringify(value.models, null, 2));
  } else if (command === 'job') {
    // F-090-T08: the service creates the coding.start_job card and, once approved, runs the job; this process never does.
    const [sub, repoId, stepId] = args;
    // F-213-T02: the API-credit key claude-sdk jobs use, typed at a hidden prompt; status says only whether it is set.
    if (sub === 'key') {
      if (repoId === 'status') console.log(apiCreditKeyStatus(home));
      else if (repoId === undefined) {
        writeApiCreditKey(home, await ctx.readSecret('Console API key for API-credit jobs (not shown): '));
        console.log(`Saved to NERV's private key store (readable only by you). ${apiCreditKeyStatus(home)}.`);
      } else throw new Error('Usage: job key | job key status');
      return true;
    }
    const agent = args.find((a) => a.startsWith('--agent='))?.slice(8) ?? args[args.indexOf('--agent') + 1];
    const model =
      args.find((a) => a.startsWith('--model='))?.slice(8) ??
      (args.includes('--model') ? args[args.indexOf('--model') + 1] : undefined);
    if (sub !== 'start' || !repoId || !stepId || !agent || !isCodingAgent(agent))
      throw new Error(
        'Usage: job start <repo> <step-id> --agent claude|claude-sdk|codex|opencode [--model M] | job key | job key status',
      );
    const config = readConfig(home);
    const response = await fetch(`http://127.0.0.1:${config.port}/api/actions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${readToken(home)}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        request: `Start ${stepId} in ${repoId} with ${agent}`,
        tool: 'coding.start_job',
        args: codingJobArgs({
          repoId,
          stepId,
          agent,
          ...((model ?? (agent === 'opencode' ? config.models.local?.model : undefined))
            ? { model: (model ?? config.models.local?.model)! }
            : {}),
        }),
      }),
    }).catch(() => {
      throw new Error('NERV Agency is not running: start it with serve or service start.');
    });
    const value = (await response.json()) as { error?: string };
    if (!response.ok) throw new Error(value.error ?? 'The job could not be proposed.');
    console.log(JSON.stringify(value, null, 2));
  } else if (command === 'lane') {
    // F-223-T05: proposes a lane (only a Telegram tap turns it on (F-223-T09)), lists and revokes lanes.
    const [sub, ...rest] = args;
    if (sub === 'propose') {
      const value = (name: string) => {
        const i = rest.indexOf(name);
        return i >= 0 ? rest[i + 1] : rest.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
      };
      const refs = rest.filter((a, i) => !a.startsWith('--') && !rest[i - 1]?.startsWith('--'));
      const model = value('--model');
      const cap = value('--cap-usd');
      const until = value('--until');
      const runner = value('--agent');
      const jobs = value('--jobs');
      // F-223-T08: the next N steps of a category in Workshop order, resolved by the service and frozen.
      const next = value('--next');
      const category = value('--category');
      const nextRepo = value('--repo');
      const config = readConfig(home);
      // F-223-T07: a local (opencode) lane gives a job count instead of a dollar cap; the service checks which.
      if (
        (next === undefined
          ? !refs.length || category !== undefined || nextRepo !== undefined
          : refs.length > 0 || category === undefined) ||
        !model ||
        (cap === undefined) === (jobs === undefined)
      )
        throw new Error(
          'Usage: lane propose <repo:STEP-ID>... --model sonnet|haiku --cap-usd N [--until HH:MM]\n' +
            '   or: lane propose --next N --category code [--repo R] --model sonnet|haiku --cap-usd N [--until HH:MM]\n' +
            '   or: lane propose <repo:STEP-ID>... --agent opencode --model LOCAL-MODEL --jobs N [--until HH:MM]',
        );
      let untilIso: string | undefined;
      if (until !== undefined) {
        if (!/^\d{2}:\d{2}$/.test(until)) throw new Error('--until is HH:MM, your local time today.');
        untilIso = localDayTimeToUtc(
          localDay(new Date().toISOString(), config.timeZone),
          until,
          config.timeZone,
        ).toISOString();
      }
      const response = await fetch(`http://127.0.0.1:${config.port}/api/lanes`, {
        method: 'POST',
        headers: { authorization: `Bearer ${readToken(home)}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ...(next !== undefined
            ? { next: { count: Number(next), category, ...(nextRepo !== undefined ? { repo: nextRepo } : {}) } }
            : { refs }),
          ...(runner ? { runner } : {}),
          model,
          ...(cap !== undefined ? { capUsd: Number(cap) } : {}),
          ...(jobs !== undefined ? { jobs: Number(jobs) } : {}),
          ...(untilIso ? { until: untilIso } : {}),
        }),
      }).catch(() => {
        throw new Error('NERV Agency is not running: start it with serve or service start.');
      });
      const reply = (await response.json()) as {
        error?: string;
        approvalId?: string;
        outcome?: string;
        reason?: string;
        steps?: string[];
      };
      if (!response.ok) throw new Error(reply.error ?? 'The lane could not be proposed.');
      if (next !== undefined && reply.steps) console.log(`Steps frozen in Workshop order:\n${reply.steps.join('\n')}`);
      console.log(
        reply.approvalId
          ? 'Lane proposed. It turns on only when you approve its card in Telegram (the dashboard can only reject it).'
          : `The lane's card was not made: ${reply.reason ?? reply.outcome ?? 'no reason given'}.`,
      );
      console.log(JSON.stringify(reply, null, 2));
    } else if (sub === 'list' || sub === 'revoke') {
      // B-126: wait for the service's transaction instead of failing with "database is locked".
      const db = new DatabaseSync(databasePath(home), { timeout: 5000 });
      try {
        const lanes = new Lanes(db);
        const spend = new ApiCreditSpend(db);
        if (sub === 'list') {
          const all = lanes.list();
          if (!all.length) console.log('No lanes.');
          for (const lane of all) console.log(laneLine(lane, spend.laneUsed(lane.id)));
        } else {
          const id = rest[0];
          if (!id) throw new Error('Usage: lane revoke <lane-id>');
          const lane = lanes.revoke(id);
          console.log(`${laneLine(lane, spend.laneUsed(lane.id))}\nNo new job starts; a running job finishes.`);
        }
      } finally {
        db.close();
      }
    } else
      throw new Error(
        'Usage: lane propose <repo:STEP-ID>... --model M (--cap-usd N | --agent opencode --jobs N) [--until HH:MM] | lane list | lane revoke <id>',
      );
  } else if (command === 'act') {
    // Through the running service, like ask: the gate, Casper and the executors live there.
    const [request, tool, json] = args;
    if (!request || !tool) throw new Error('Usage: act "what you want" TOOL [\'{"arg":"value"}\']');
    let toolArgs: unknown;
    try {
      toolArgs = JSON.parse(json ?? '{}');
    } catch {
      throw new Error('Tool arguments must be a JSON object.');
    }
    const config = readConfig(home);
    const response = await fetch(`http://127.0.0.1:${config.port}/api/actions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${readToken(home)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ request, tool, args: toolArgs }),
    }).catch(() => {
      throw new Error('NERV Agency is not running: start it with serve or service start.');
    });
    const value = (await response.json()) as { error?: string };
    if (!response.ok) throw new Error(value.error ?? 'Action failed.');
    console.log(JSON.stringify(value, null, 2));
  } else if (command === 'bom') {
    if (args.length) throw new Error('Usage: bom');
    const config = readConfig(home);
    const found = config.models.local
      ? await detectOllama(ollamaUrlOf(config.models))
      : { reachable: false, models: [] };
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    console.log(JSON.stringify(runtimeBom(config, found, pkg.version), null, 2));
  } else if (command === 'ask') {
    // Goes through the running service so only one brain and one scheduler exist. Local-only unless --cloud.
    const cloud = args[0] === '--cloud';
    const prompt = (cloud ? args.slice(1) : args).join(' ');
    if (!prompt) throw new Error('Usage: ask [--cloud] "text"');
    const config = readConfig(home);
    const response = await fetch(`http://127.0.0.1:${config.port}/api/ask`, {
      method: 'POST',
      headers: { authorization: `Bearer ${readToken(home)}`, 'content-type': 'application/json' },
      body: JSON.stringify(cloud ? { prompt, privacy: 'any', route: 'cloud' } : { prompt, privacy: 'local-only' }),
    }).catch(() => {
      throw new Error('NERV Agency is not running: start it with serve or service start.');
    });
    const value = (await response.json()) as {
      text?: string;
      route?: string;
      model?: string;
      truncated?: boolean;
      error?: string;
    };
    if (!response.ok) throw new Error(value.error ?? 'Ask failed.');
    console.log(value.text + (value.truncated ? '\n[reply truncated]' : '') + `\n— ${value.route} · ${value.model}`);
  } else if (command === 'update-policy') {
    // F-102-T02: the owner's switch for the scheduled automatic update (F-102-T01: 20:00 check, 03:00 apply unless
    // "aspetta"). Saved in config.json; a running `serve` reads it within a minute.
    const mode = args[0] ?? 'status';
    const config = readConfig(home);
    const current = config.updatePolicy ?? defaultAutoUpdatePolicy();
    if (mode === 'status') {
      console.log(JSON.stringify(current, null, 2));
    } else if (mode === 'on' || mode === 'off') {
      const channel = ctx.flag('--channel') ?? current.channels[0] ?? 'main';
      const target = ctx.flag('--target') ?? current.targets.find((t) => !t.includes(':')) ?? config.base.id;
      const next = setUpdatePolicy(home, {
        enabled: mode === 'on',
        channels: mode === 'on' ? [channel] : current.channels,
        targets: mode === 'on' ? [target, ...current.targets.filter((t) => t.includes(':'))] : current.targets,
        ...(mode === 'on' ? { acceptedAt: current.acceptedAt ?? new Date().toISOString() } : {}),
        ...(current.schedule ? { schedule: current.schedule } : {}),
      });
      const sched = next.schedule ?? DEFAULT_UPDATE_SCHEDULE;
      const hh = (h: number) => String(h).padStart(2, '0') + ':00';
      console.log(JSON.stringify(next, null, 2));
      console.log(
        mode === 'on'
          ? sched.mode === 'notify'
            ? `Automatic updates on for ${target} (${channel}): checked at ${hh(sched.checkHour)}; notify only, never applied automatically.`
            : `Automatic updates on for ${target} (${channel}): checked at ${hh(sched.checkHour)}, applied at ${hh(sched.applyHour)} unless you say "aspetta"; never between ${hh(sched.quietFrom)} and ${hh(sched.quietUntil)}.`
          : 'Automatic updates off; nothing is scheduled.',
      );
    } else {
      throw new Error('Usage: update-policy <on|off|status> [--channel main] [--target BASE-ID]');
    }
  } else if (command === 'config') {
    const [action, key, value, ...rest] = args;
    if (action === 'get' && key === 'language' && value === undefined) {
      console.log(readConfig(home).language);
    } else if (action === 'set' && key === 'language' && value !== undefined && !rest.length) {
      const { now } = setLanguage(home, value);
      console.log(`Language set to ${now} (${now === 'it' ? 'Italian' : 'English'}).`);
    } else {
      throw new Error('Usage: config get language | config set language it|en');
    }
  } else {
    return false;
  }
  return true;
}

/** F-138-T01: when the Web Push key was created, read without opening the store (which would create the key). */
function webPushCreated(path: string): string | null {
  if (!existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("SELECT created FROM push_vapid WHERE id='vapid'").get() as { created: string } | undefined;
    return row?.created ?? null;
  } catch {
    return null; // a database from before push keys has no push_vapid table
  } finally {
    db.close();
  }
}
