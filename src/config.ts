import { ACCENTS, isAccent, type Accent } from './dashboard-theme.ts';
import { keyIdentity } from './kaji.ts';
import { validateNotices, type NoticeSetting } from './notice-levels.ts';
import { validateWatch, type WatchConfig } from './watch.ts';
import { validatePilots, type Pilot } from './pilots.ts';
import { OFFER_NAME, validateTools, type ToolsConfig } from './mcp.ts';
import {
  existsSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  renameSync,
  rmSync,
  openSync,
  closeSync,
  writeSync,
  linkSync,
} from 'node:fs';
import type { ApiCreditGrant } from './usage-allowance.ts';
import { homedir } from 'node:os';
import { join, posix, resolve, win32 } from 'node:path';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { validateModels, type Models } from './model.ts';
import { defaultPolicy, validatePolicy, type Policy } from './policy.ts';
import { validateHealthThresholds, type HealthThresholds } from './health-samples.ts';
import {
  validateAutoUpdatePolicy,
  validateUpdateSchedule,
  type AutoUpdatePolicy,
  type UpdateSchedule,
} from './update-policy.ts';
import { validateSeatPool, type SeatPoolEntry } from './seat-pool.ts';
import { validateOperatorConfig, type OperatorConfig } from './operator-directory.ts';
import { validateEvaLimits, type EvaLimits } from './eva-pool.ts';
import { validatePacksConfig, type PacksConfig } from './packs.ts';
import { validateJobUser, type EvaJobUser } from './eva-job-user.ts';
import { validateBackup, type BackupConfig } from './offhost.ts';
import { validatePrintsConfig, type PrintsConfig } from './print-transfer.ts';
import { validatePersonas, type PersonaConfig } from './persona.ts';
import { validateBrowserConfig, type BrowserConfig } from './browser-control.ts';
import { validateAppWorkflowConfig, type AppWorkflowConfig } from './app-workflow.ts';
import { validateSolutionConfig, type SolutionConfig } from './solution-order-job.ts';
import { validateVapidSubject } from './push.ts';
import { validateAlertsConfig, type AlertsConfig } from './alerts.ts';
import { validateQuickCommands, type QuickCommand } from './quick-commands.ts';
import { isLoopbackBase, pairingBase } from './pairing-address.ts';
import { validateQueueRunner, type RunnerChoice } from './queue-runs.ts';
import { validateCodingContextWindows, type CodingContextWindows } from './coding-route-window.ts';
/** telegram.chatId: the one private chat (the owner's) the Aoba bot answers; set by `telegram link`. */
export interface Config {
  port: number;
  language: 'it' | 'en';
  timeZone: string;
  nativePort?: number;
  /** F-011-T08: opens the panel listener on the home network (src/panel-server.ts); absent: nothing listens there. */
  panel?: { port: number };
  models: Models;
  telegram?: { chatId: number };
  brief?: { at: string };
  /** F-249-T02: the lowest level of notice sent to the phone and Telegram at once (default `important`). */
  notices?: { telegramLevel: NoticeSetting };
  instrumentality?: { at: string } | { when: 'idle' };
  base: Base;
  /** B-134: the VAPID subject Web Push sends (default: the project URL). */
  push?: { subject: string };
  kaji?: { root: string; rootBinding?: true; offers?: string[]; seats?: Record<string, 'shadow' | 'veto' | 'off'> };
  /** F-090-T07: repositories a coding job may run in (each in its own worktree). */
  codingRepos?: { id: string; localPath: string; defaultBranch: string }[];
  /** F-228-T03: npm packages (`name@1.2.3`) a coding job may get without the owner's tap. */
  codingPackages?: string[];
  /** F-128-T04: a coding route's context window per agent and model; it wins over the model's reported length. */
  codingContextWindows?: CodingContextWindows;
  /** F-213-T02: cost caps of claude-sdk jobs on the owner's Console API credit (default DEFAULT_API_CREDIT_CAPS). */
  apiCredit?: ApiCreditCaps;
  pilots?: Pilot[];
  tools?: ToolsConfig;
  watch?: WatchConfig;
  updatePolicy?: AutoUpdatePolicy;
  health?: { thresholds: HealthThresholds };
  seats?: SeatPoolEntry[];
  operator?: OperatorConfig;
  /** F-049-T06: how many EVA instances, how much memory and how many model slots this machine gives EVA jobs. */
  eva?: { limits: EvaLimits; jobUser?: EvaJobUser };
  backup?: BackupConfig;
  /** F-121-T04: the base that slices printed parts (`slicer`), or the bases this one slices for (`accept`). */
  prints?: PrintsConfig;
  personas?: PersonaConfig;
  packs?: PacksConfig;
  /** F-089-T04: origins the browser adapter may act on and the dedicated profile's debugging port. */
  browser?: BrowserConfig;
  /** F-094-T02: folders app workflows may open from and save to. */
  appWorkflow?: AppWorkflowConfig;
  /** F-150: the coordinator checkout the solution-order reorder job runs against. */
  solution?: SolutionConfig;
  /** B-128: the address a phone opens for pairing QR codes, when this machine's tailnet name is not the one. */
  phone?: { url: string };
  /** F-110-T04: how long a Telegram route check counts as fresh, in seconds (default 90). */
  channelFreshSeconds?: number;
  /** F-122-T04: the alert producers NERV reads (registered MCP servers and their granted alerts tool). */
  alerts?: AlertsConfig;
  /** F-131-T01: buttons that each run one granted MCP read with fixed arguments, through the gate. */
  quickCommands?: QuickCommand[];
  /** F-185-T11: a queue takes no new step while its repository has more open PRs than this (default 10). */
  queueOpenPrLimit?: number;
  /** F-239-T02: how many coding jobs may run in one repository at once (1 to 8, default 3; 1: one after the other). */
  codingJobsPerRepo?: number;
  /** F-239-T02: files that two jobs may both change, since they are only added to (default: src/job-rules.ts). */
  codingAddOnlyFiles?: string[];
  /** F-260-T01: no queue takes a new step while more check jobs than this wait on GitHub (default 40; 0: off). */
  queueWaitingChecksLimit?: number;
  /**
   * F-191-T11: green, reviewed PRs whose push the owner approved land on their own (default true). False stops only this:
   * a queue that waits on its limit of open PRs (`queueOpenPrLimit`) still lands the green, reviewed ones.
   */
  autoLand?: boolean;
  /** F-185-T04: the runner a queue job takes when neither the step nor its queue names one (default claude). */
  queueRunner?: RunnerChoice;
}
function validatePanel(value: unknown, taken: number[]): { port: number } {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const port = v.port as number;
  if (
    Object.keys(v).join() !== 'port' ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    taken.includes(port)
  )
    throw new Error('Invalid panel: {"port": 4320}, 1024 to 65535 and neither the web nor the native port.');
  return { port };
}
/** Every setting by name; the type keeps the list complete. */
const SETTINGS: Record<keyof Config, true> = {
  port: true,
  language: true,
  timeZone: true,
  nativePort: true,
  panel: true,
  models: true,
  telegram: true,
  brief: true,
  notices: true,
  instrumentality: true,
  base: true,
  push: true,
  kaji: true,
  codingRepos: true,
  codingPackages: true,
  codingJobsPerRepo: true,
  codingAddOnlyFiles: true,
  codingContextWindows: true,
  apiCredit: true,
  pilots: true,
  tools: true,
  watch: true,
  updatePolicy: true,
  health: true,
  seats: true,
  operator: true,
  eva: true,
  backup: true,
  prints: true,
  personas: true,
  packs: true,
  browser: true,
  appWorkflow: true,
  solution: true,
  phone: true,
  channelFreshSeconds: true,
  alerts: true,
  quickCommands: true,
  queueOpenPrLimit: true,
  queueWaitingChecksLimit: true,
  autoLand: true,
  queueRunner: true,
};
export const isSetting = (name: string): boolean => Object.hasOwn(SETTINGS, name);
/** This machine's identity in the NERV mesh: an id (NERV-01) and a name (Neo Tokyo-3), shown in the dashboard, doctor and brief. */
export interface Base {
  id: string;
  name: string;
  /** F-163-T07: its dashboards' colour until a browser chooses one; absent: the one of its id (`baseAccent`). */
  accent?: Accent;
}
export const defaultBase: Base = { id: 'NERV-01', name: 'Neo Tokyo-3' };
export function validateBase(value: unknown): Base {
  const b = value as Record<string, unknown>;
  if (
    !b ||
    typeof b !== 'object' ||
    Array.isArray(b) ||
    Object.keys(b).some((k) => !['id', 'name', 'accent'].includes(k)) ||
    typeof b.id !== 'string' ||
    !/^[A-Z0-9][A-Z0-9-]{1,15}$/.test(b.id) ||
    typeof b.name !== 'string' ||
    !b.name.trim() ||
    b.name.length > 40 ||
    /[\u0000-\u001f<>]/.test(b.name) ||
    (b.accent !== undefined && !isAccent(b.accent))
  )
    throw new Error(
      `Invalid base: {"id": "NERV-01" (capitals, digits, dashes), "name": up to 40 characters, "accent": optional, ${Object.keys(ACCENTS).join(', ')}}.`,
    );
  return { id: b.id, name: b.name.trim(), ...(b.accent ? { accent: b.accent } : {}) };
}
/** B-128: phone.url is an http(s) origin a phone can open (not loopback), kept as its origin. */
export function validatePhone(value: unknown): { url: string } {
  const p = value as Record<string, unknown>;
  const url =
    p && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).every((k) => k === 'url')
      ? pairingBase(p.url)
      : undefined;
  if (!url || isLoopbackBase(url))
    throw new Error(
      'Invalid phone: {"url": "https://NAME.TAILNET.ts.net"}, an address the phone opens (not 127.0.0.1).',
    );
  return { url };
}
export const defaults: Omit<Config, 'models' | 'base'> = { port: 4317, language: 'en', timeZone: 'Europe/Rome' };
/** NERV_* settings; the pre-rename NODO_* names are still read as a fallback. */
export function setting(name: 'HOME' | 'PORT' | 'TOKEN' | 'OLLAMA'): string | undefined {
  return process.env['NERV_' + name] ?? process.env['NODO_' + name];
}
/** ~/.nerv, or the pre-rename ~/.nodo when only that exists. Nothing is moved automatically. */
export function dataHome(): string {
  const explicit = setting('HOME');
  const home = resolve(explicit ?? join(homedir(), '.nerv')),
    previous = resolve(join(homedir(), '.nodo'));
  const checkout = resolve('.nodo');
  if (!explicit && checkout !== previous && existsSync(join(checkout, 'nodo.sqlite')))
    throw new Error(
      'Legacy project database found. Set NERV_HOME to its absolute .nodo path, or migrate it with NERV Agency stopped.',
    );
  if (!explicit && !existsSync(home) && existsSync(previous)) return previous;
  return home;
}
/** nerv.sqlite, or the pre-rename nodo.sqlite when only that exists in the data home. */
export function databasePath(home: string): string {
  const current = join(home, 'nerv.sqlite'),
    previous = join(home, 'nodo.sqlite');
  return !existsSync(current) && existsSync(previous) ? previous : current;
}
/** B-168: the owner's language, the fallback when a request and its earlier exchanges do not tell it (no home: the default). */
export function ownerLanguage(home?: string): 'it' | 'en' {
  return home ? readConfig(home).language : defaults.language;
}
// B-177: readConfig runs several times a second (the nervous scheduler tick); each new Intl.DateTimeFormat holds ICU
// memory outside the V8 heap, so a timezone is checked once per process.
const checkedTimeZones = new Set<string>();
/** B-556: a coding repository's folder is an absolute path of the base's own platform. */
export const isRepoPath = (path: string, platform: NodeJS.Platform = process.platform): boolean =>
  (platform === 'win32' ? win32 : posix).isAbsolute(path);

export function readConfig(home: string): Config {
  const path = join(home, 'config.json');
  const value: unknown = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid config.json.');
  const raw = { ...defaults, ...value };
  const config: Config = {
    port: Number(setting('PORT') ?? raw.port),
    language: raw.language,
    timeZone: raw.timeZone,
    models: validateModels((raw as Record<string, unknown>).models, true),
    base: 'base' in raw ? validateBase((raw as Record<string, unknown>).base) : defaultBase,
  };
  if ('nativePort' in raw) {
    const native = Number(raw.nativePort);
    if (!Number.isInteger(native) || native < 1 || native > 65535 || native === config.port)
      throw new Error('Invalid native port.');
    config.nativePort = native;
  }
  if ('personas' in raw) config.personas = validatePersonas(raw.personas);
  if ('packs' in raw) config.packs = validatePacksConfig(raw.packs);
  if ('browser' in raw) config.browser = validateBrowserConfig(raw.browser);
  if ('appWorkflow' in raw) config.appWorkflow = validateAppWorkflowConfig(raw.appWorkflow);
  if ('solution' in raw) config.solution = validateSolutionConfig(raw.solution);
  if ('phone' in raw) config.phone = validatePhone(raw.phone);
  if ('alerts' in raw) config.alerts = validateAlertsConfig(raw.alerts);
  if ('quickCommands' in raw) config.quickCommands = validateQuickCommands(raw.quickCommands);
  if ('channelFreshSeconds' in raw) config.channelFreshSeconds = validateChannelFresh(raw.channelFreshSeconds);
  if ('queueOpenPrLimit' in raw) {
    const limit = (raw as Record<string, unknown>).queueOpenPrLimit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw new Error('The open PR limit is a whole number from 1 to 1000.');
    config.queueOpenPrLimit = limit;
  }
  if ('codingJobsPerRepo' in raw) {
    const jobs = (raw as Record<string, unknown>).codingJobsPerRepo;
    if (typeof jobs !== 'number' || !Number.isInteger(jobs) || jobs < 1 || jobs > 8)
      throw new Error('The coding jobs at once in one repository are a whole number from 1 to 8.');
    config.codingJobsPerRepo = jobs;
  }
  if ('codingAddOnlyFiles' in raw) {
    const files = (raw as Record<string, unknown>).codingAddOnlyFiles;
    if (!Array.isArray(files) || files.length > 100 || files.some((x) => typeof x !== 'string' || !x || x.length > 200))
      throw new Error('codingAddOnlyFiles is a list of at most 100 file paths.');
    config.codingAddOnlyFiles = files as string[];
  }
  if ('queueWaitingChecksLimit' in raw) {
    const limit = (raw as Record<string, unknown>).queueWaitingChecksLimit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0 || limit > 1000)
      throw new Error('The waiting checks limit is a whole number from 0 (off) to 1000.');
    config.queueWaitingChecksLimit = limit;
  }
  if ('autoLand' in raw) {
    if (typeof raw.autoLand !== 'boolean') throw new Error('Invalid autoLand: true or false.');
    config.autoLand = raw.autoLand;
  }
  if ('queueRunner' in raw) config.queueRunner = validateQueueRunner((raw as Record<string, unknown>).queueRunner);
  if ('telegram' in raw) {
    const t = raw.telegram as Record<string, unknown>;
    if (
      !t ||
      typeof t !== 'object' ||
      Array.isArray(t) ||
      Object.keys(t).some((k) => k !== 'chatId') ||
      !Number.isSafeInteger(t.chatId) ||
      (t.chatId as number) <= 0
    )
      throw new Error('Invalid telegram: only chatId, a private chat id (run telegram link).');
    config.telegram = { chatId: t.chatId as number };
  }
  if ('instrumentality' in raw) {
    const b = raw.instrumentality as Record<string, unknown>;
    const keys = b && typeof b === 'object' && !Array.isArray(b) ? Object.keys(b) : [];
    if (keys.length === 1 && keys[0] === 'when' && b.when === 'idle') config.instrumentality = { when: 'idle' };
    else if (
      keys.length === 1 &&
      keys[0] === 'at' &&
      typeof b.at === 'string' &&
      /^([01]\d|2[0-3]):[0-5]\d$/.test(b.at)
    )
      config.instrumentality = { at: b.at };
    else throw new Error('Invalid instrumentality: {"at": "HH:MM"} in your time zone, or {"when": "idle"}.');
  }
  if ('push' in raw) {
    const p = raw.push as Record<string, unknown>;
    if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).some((k) => k !== 'subject'))
      throw new Error('Invalid push: only subject, an https URL or mailto with a real domain.');
    config.push = { subject: validateVapidSubject(p.subject) };
  }
  if ('kaji' in raw) {
    const k = raw.kaji as Record<string, unknown>;
    if (
      !k ||
      typeof k !== 'object' ||
      Array.isArray(k) ||
      Object.keys(k).some((x) => !['root', 'offers', 'seats', 'rootBinding'].includes(x)) ||
      typeof k.root !== 'string' ||
      !/^[A-Za-z0-9+/=]{40,120}$/.test(k.root)
    )
      throw new Error('Invalid kaji: {"root": the root public key} (set by key init or kaji import).');
    // F-036 slice 3b: the actions this base lets the main base run here (none unless listed); each still passes this base's gate.
    if (
      k.offers !== undefined &&
      (!Array.isArray(k.offers) ||
        k.offers.length > 20 ||
        k.offers.some((o) => typeof o !== 'string' || !OFFER_NAME.test(o)))
    )
      throw new Error(
        'Invalid kaji.offers: a list of action names such as "reminders.add" or a granted MCP tool "notes.read_note" (set with kaji offer).',
      );
    // F-036 phase 2: how the other bases' Casper votes on this base's actions; a base not listed is a shadow seat.
    if (
      k.seats !== undefined &&
      (!k.seats ||
        typeof k.seats !== 'object' ||
        Array.isArray(k.seats) ||
        Object.entries(k.seats).some(
          ([id, m]) => !/^[A-Z0-9-]{2,16}$/.test(id) || !['shadow', 'veto', 'off'].includes(m as string),
        ))
    )
      throw new Error('Invalid kaji.seats: {"BASE-ID": "shadow" | "veto" | "off"} (set with kaji seat).');
    if (k.rootBinding === true && keyIdentity(k.root) !== k.root)
      throw new Error('Root-bound trust requires canonical root encoding.');
    if (k.rootBinding !== undefined && k.rootBinding !== true)
      throw new Error('Invalid kaji.rootBinding: migrated trust requires true.');
    config.kaji = {
      root: k.root,
      ...(k.rootBinding === true ? { rootBinding: true as const } : {}),
      ...(Array.isArray(k.offers) && k.offers.length ? { offers: [...new Set(k.offers as string[])] } : {}),
      ...(k.seats && Object.keys(k.seats).length
        ? { seats: k.seats as Record<string, 'shadow' | 'veto' | 'off'> }
        : {}),
    };
  }
  if ('codingRepos' in raw) {
    const list = raw.codingRepos;
    const ok = (r: unknown): r is { id: string; localPath: string; defaultBranch: string } =>
      !!r &&
      typeof r === 'object' &&
      !Array.isArray(r) &&
      Object.keys(r).every((k) => k === 'id' || k === 'localPath' || k === 'defaultBranch') &&
      typeof (r as Record<string, unknown>).id === 'string' &&
      /^[a-z0-9][a-z0-9-]{0,39}$/.test((r as Record<string, string>).id) &&
      typeof (r as Record<string, unknown>).localPath === 'string' &&
      isRepoPath((r as Record<string, string>).localPath) &&
      typeof (r as Record<string, unknown>).defaultBranch === 'string' &&
      /^[A-Za-z0-9._/-]{1,100}$/.test((r as Record<string, string>).defaultBranch);
    if (!Array.isArray(list) || !list.every(ok) || new Set(list.map((r) => r.id)).size !== list.length)
      throw new Error(
        'Invalid codingRepos: a list of {"id": short lowercase name, "localPath": absolute path, "defaultBranch": "main"} with unique ids.',
      );
    config.codingRepos = list.map((r) => ({ id: r.id, localPath: r.localPath, defaultBranch: r.defaultBranch }));
  }
  if ('codingPackages' in raw) {
    const list = raw.codingPackages;
    const ok = (p: unknown) =>
      typeof p === 'string' &&
      /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(p);
    if (!Array.isArray(list) || !list.every(ok))
      throw new Error('Invalid codingPackages: a list of npm packages at an exact version, like "left-pad@1.3.0".');
    config.codingPackages = [...list] as string[];
  }
  if ('codingContextWindows' in raw)
    config.codingContextWindows = validateCodingContextWindows(raw.codingContextWindows);
  if ('apiCredit' in raw) config.apiCredit = validateApiCredit(raw.apiCredit);
  if ('brief' in raw) {
    const b = raw.brief as Record<string, unknown>;
    if (
      !b ||
      typeof b !== 'object' ||
      Array.isArray(b) ||
      Object.keys(b).some((k) => k !== 'at') ||
      typeof b.at !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.at)
    )
      throw new Error('Invalid brief: {"at": "HH:MM"} in your time zone.');
    config.brief = { at: b.at };
  }
  if ('notices' in raw) config.notices = validateNotices(raw.notices);
  if ('backup' in raw) config.backup = validateBackup((raw as Record<string, unknown>).backup, home);
  if ('prints' in raw) config.prints = validatePrintsConfig((raw as Record<string, unknown>).prints);
  if ('tools' in raw) {
    const t = validateTools((raw as Record<string, unknown>).tools);
    if (t.mcp.length || t.grants.length) config.tools = t;
  }
  if ('watch' in raw) config.watch = validateWatch((raw as Record<string, unknown>).watch);
  if ('updatePolicy' in raw)
    config.updatePolicy = validateAutoUpdatePolicy((raw as Record<string, unknown>).updatePolicy);
  if ('health' in raw) {
    const h = (raw as Record<string, unknown>).health;
    if (!h || typeof h !== 'object' || Array.isArray(h) || Object.keys(h).some((k) => k !== 'thresholds')) {
      throw new Error('Invalid health: {"thresholds": {...}}.');
    }
    config.health = { thresholds: validateHealthThresholds((h as Record<string, unknown>).thresholds) };
  }
  if ('pilots' in raw) {
    const list = validatePilots((raw as Record<string, unknown>).pilots);
    if (list.length) config.pilots = list;
  }
  if ('seats' in raw) {
    const list = validateSeatPool((raw as Record<string, unknown>).seats);
    if (list.length) config.seats = list;
  }
  if ('operator' in raw) {
    config.operator = validateOperatorConfig((raw as Record<string, unknown>).operator);
  }
  if ('eva' in raw) {
    const e = (raw as Record<string, unknown>).eva;
    if (
      !e ||
      typeof e !== 'object' ||
      Array.isArray(e) ||
      Object.keys(e).some((k) => k !== 'limits' && k !== 'jobUser')
    )
      throw new Error('Invalid eva: {"limits": {...}, "jobUser": {...}}.');
    const jobUser = validateJobUser((e as Record<string, unknown>).jobUser);
    config.eva = { limits: validateEvaLimits((e as Record<string, unknown>).limits), ...(jobUser ? { jobUser } : {}) };
  }
  if ('panel' in raw) config.panel = validatePanel(raw.panel, [config.port, config.nativePort ?? 4319]);
  if (config.port === (config.nativePort ?? 4319)) throw new Error('Web and native ports must differ.');
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    throw new Error('Invalid NERV Agency port.');
  if (!['it', 'en'].includes(config.language)) throw new Error('Invalid language: use it or en.');
  if (typeof config.timeZone !== 'string') throw new Error('Invalid timezone.');
  validateTimeZone(config.timeZone);
  return withOverlay(home, config);
}
/** F-110-T05: the common settings and this base's overrides in force, already validated (src/common-settings.ts). */
export interface SettingsOverlay {
  'updatePolicy.schedule'?: UpdateSchedule;
  'brief.at'?: string;
  timeZone?: string;
  channelFreshSeconds?: number;
}
/**
 * F-110-T05: the values in force, written by the running service whenever its common settings or overrides change
 * (state in SQLite; this file is its copy for every process: the service, the model process, the CLI). Replaced whole
 * by rename, so a reader never sees half a file.
 */
export const SETTINGS_IN_FORCE_FILE = 'settings-in-force.json';
export function writeSettingsInForce(home: string, overlay: SettingsOverlay): void {
  const path = join(home, SETTINGS_IN_FORCE_FILE),
    temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(overlay, null, 2) + '\n', { mode: 0o600 });
  renameSync(temp, path);
}
/** F-110-T05: a base no longer on the Kaji line runs on config.json alone again. */
export function clearSettingsInForce(home: string): void {
  rmSync(join(home, SETTINGS_IN_FORCE_FILE), { force: true });
}
function readSettingsInForce(home: string): SettingsOverlay {
  const path = join(home, SETTINGS_IN_FORCE_FILE);
  if (!existsSync(path)) return {};
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`Invalid ${SETTINGS_IN_FORCE_FILE}.`);
  const o = raw as Record<string, unknown>,
    out: SettingsOverlay = {};
  for (const key of Object.keys(o))
    if (!['updatePolicy.schedule', 'brief.at', 'timeZone', 'channelFreshSeconds'].includes(key))
      throw new Error(`Invalid ${SETTINGS_IN_FORCE_FILE}: ${key.slice(0, 40)} is not a common setting.`);
  if (o.timeZone !== undefined) out.timeZone = validateTimeZone(o.timeZone);
  if (o.channelFreshSeconds !== undefined) out.channelFreshSeconds = validateChannelFresh(o.channelFreshSeconds);
  if (o['updatePolicy.schedule'] !== undefined)
    out['updatePolicy.schedule'] = validateUpdateSchedule(o['updatePolicy.schedule']);
  if (o['brief.at'] !== undefined) {
    const at = o['brief.at'];
    if (typeof at !== 'string' || (at !== 'off' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)))
      throw new Error(`Invalid ${SETTINGS_IN_FORCE_FILE}: brief.at is HH:MM or off.`);
    out['brief.at'] = at;
  }
  return out;
}
function withOverlay(home: string, config: Config): Config {
  const o = readSettingsInForce(home);
  if (o.timeZone !== undefined) config.timeZone = o.timeZone;
  if (o.channelFreshSeconds !== undefined) config.channelFreshSeconds = o.channelFreshSeconds;
  if (o['brief.at'] === 'off') delete config.brief;
  else if (o['brief.at'] !== undefined) config.brief = { at: o['brief.at'] };
  // The on/off switch, channels and targets stay this base's own; only the schedule may be common.
  if (o['updatePolicy.schedule'])
    config.updatePolicy = {
      ...(config.updatePolicy ?? { enabled: false, channels: [], targets: [] }),
      schedule: o['updatePolicy.schedule'],
    };
  return config;
}
/** An IANA time zone name, checked once per process (B-177). */
export function validateTimeZone(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new Error('Invalid IANA timezone.');
  if (!checkedTimeZones.has(value)) {
    try {
      new Intl.DateTimeFormat('it', { timeZone: value }).format();
    } catch {
      throw new Error('Invalid IANA timezone.');
    }
    checkedTimeZones.add(value);
  }
  return value;
}
/** F-110-T04: the settings saved through PUT /api/settings/schedule. */
export interface ScheduleSettings {
  brief: string;
  timeZone: string;
  channelFreshSeconds: number;
}
/** The Telegram route check's freshness window when config.json names none (F-110-T01: 90 s). */
export const DEFAULT_CHANNEL_FRESH_SECONDS = 90;
export function validateChannelFresh(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 30 || value > 3600)
    throw new Error('Telegram freshness is a whole number of seconds, 30 to 3600.');
  return value;
}
export function readToken(home: string): string {
  const file = join(home, 'token');
  const token = setting('TOKEN') ?? (existsSync(file) ? readFileSync(file, 'utf8').trim() : '');
  if (token.length < 24 || /[\r\n]/.test(token))
    throw new Error('Run init first, or set NERV_TOKEN to at least 24 characters.');
  return token;
}
export type CredentialKind = 'admin' | 'telegram' | 'cloud';
const credentialFile = (home: string, kind: CredentialKind) =>
  join(home, kind === 'admin' ? 'token' : kind === 'telegram' ? 'telegram-token' : 'anthropic-key');
/** Atomically replaces one private credential. The value is never returned or logged. */
export function rotateCredential(home: string, kind: CredentialKind, value: string): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const target = credentialFile(home, kind);
  const temporary = join(home, `.credential-${kind}-${randomBytes(8).toString('hex')}`);
  try {
    writeFileSync(temporary, value + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temporary, target);
    chmodSync(target, 0o600);
  } finally {
    rmSync(temporary, { force: true });
  }
}
/**
 * Credential health is age only: never a value, prefix, hash or identifier. `gmail` is the Gmail connector's
 * credential (F-086-T05), replaced by `nerv gmail connect` rather than `credentials rotate`.
 */
export function credentialAges(
  home: string,
  now = Date.now(),
): Record<CredentialKind | 'gmail', { ageSeconds: number } | null> {
  const age = (file: string) => {
    if (!existsSync(file)) return null;
    return { ageSeconds: Math.max(0, Math.floor((now - statSync(file).mtimeMs) / 1000)) };
  };
  return {
    admin: age(credentialFile(home, 'admin')),
    telegram: age(credentialFile(home, 'telegram')),
    cloud: age(credentialFile(home, 'cloud')),
    gmail: age(join(home, 'gmail-credentials.json')),
  };
}
/**
 * F-138-T01: each credential by name, where it lives and when it was last rotated (its file's change time, or the Web
 * Push key's creation in the database); never a value, prefix, hash or identifier.
 */
export function credentialList(
  home: string,
  webPushCreated: string | null,
): { name: string; place: string; when: string }[] {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const file = (name: string, path: string) => ({
    name,
    place: path,
    when: existsSync(path) ? `rotated ${day(statSync(path).mtimeMs)}` : 'not set',
  });
  return [
    setting('TOKEN')
      ? { name: 'admin', place: 'NERV_TOKEN (environment)', when: 'rotation unknown' }
      : file('admin', credentialFile(home, 'admin')),
    file('telegram', credentialFile(home, 'telegram')),
    file('cloud', credentialFile(home, 'cloud')),
    file('gmail', join(home, 'gmail-credentials.json')),
    {
      name: 'web-push',
      place: `${databasePath(home)} (push_vapid)`,
      when: webPushCreated ? `created ${webPushCreated.slice(0, 10)}` : 'not set',
    },
  ];
}
/**
 * A secret or rule file is private enough when no group/other permission bits in `mask` are set. Windows has no such
 * bits (Node reports 0o666): there the user profile's ACLs keep the data home private, so the check is the folder's.
 */
export function privateEnough(file: string, mask: number, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' || (statSync(file).mode & mask) === 0;
}
/** Cloud route key: a private file in the data home, never an environment variable, argv or config.json. */
export function readModelKey(home: string): string | undefined {
  const file = join(home, 'anthropic-key');
  if (!existsSync(file)) return undefined;
  if (!privateEnough(file, 0o077)) throw new Error('anthropic-key must be private: chmod 600.');
  const key = readFileSync(file, 'utf8').trim();
  if (key.length < 20 || /[\s]/.test(key)) throw new Error('Invalid anthropic-key file.');
  return key;
}
export interface ApiCreditCaps {
  jobUsd: number;
  dayUsd: number;
  grants?: ApiCreditGrant[];
}

const GRANT_KEYS = new Set(['name', 'usd', 'expires', 'usedUsd', 'asOf']);
function validGrant(g: unknown): g is ApiCreditGrant {
  if (!g || typeof g !== 'object' || Array.isArray(g)) return false;
  const v = g as Record<string, unknown>;
  const money = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100000;
  return (
    Object.keys(v).every((k) => GRANT_KEYS.has(k)) &&
    typeof v.name === 'string' &&
    v.name.length > 0 &&
    v.name.length <= 80 &&
    money(v.usd) &&
    (v.usd as number) > 0 &&
    typeof v.expires === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(v.expires) &&
    Number.isFinite(Date.parse(v.expires)) &&
    (v.usedUsd === undefined || (money(v.usedUsd) && (v.usedUsd as number) <= (v.usd as number))) &&
    (v.asOf === undefined || (typeof v.asOf === 'string' && Number.isFinite(Date.parse(v.asOf))))
  );
}
/** F-213-T02: small by default: the owner raises them in config.json (apiCredit). */
export const DEFAULT_API_CREDIT_CAPS: ApiCreditCaps = { jobUsd: 1, dayUsd: 5 };

/**
 * B-582 (owner 2026-12-23): one limit per job for every claude job, the API-credit job cap; on a subscription it is the
 * list price of what the job used, not money paid. 3 dollars when none is set: past jobs used up to about 2 (an
 * API-credit job then keeps DEFAULT_API_CREDIT_CAPS).
 */
export const claudeJobLimitUsd = (caps: ApiCreditCaps | undefined): number => caps?.jobUsd ?? 3;

/** config.json `apiCredit`: {"jobUsd": n, "dayUsd": n}, each above 0, the job cap within the day cap, at most $100. */
export function validateApiCredit(value: unknown): ApiCreditCaps {
  const v = value as Record<string, unknown>;
  const usd = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 100;
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => k !== 'jobUsd' && k !== 'dayUsd' && k !== 'grants') ||
    !usd(v.jobUsd) ||
    !usd(v.dayUsd) ||
    (v.jobUsd as number) > (v.dayUsd as number) ||
    (v.grants !== undefined && (!Array.isArray(v.grants) || v.grants.length > 20 || !v.grants.every(validGrant)))
  )
    throw new Error(
      'Invalid apiCredit: {"jobUsd": dollars per job, "dayUsd": dollars per day}, each above 0 and at most 100, jobUsd not above dayUsd; optional "grants": [{"name", "usd", "expires": "YYYY-MM-DD", "usedUsd", "asOf"}].',
    );
  return {
    jobUsd: v.jobUsd as number,
    dayUsd: v.dayUsd as number,
    ...(v.grants ? { grants: v.grants as ApiCreditGrant[] } : {}),
  };
}

/** Private per-seat API key file under `seat-keys/` (F-025-T02). */
export function seatKeyPath(home: string, id: string): string {
  return join(home, 'seat-keys', id.replace(/[^a-zA-Z0-9._-]/g, '_'));
}
export function readSeatKey(home: string, id: string): string | undefined {
  const file = seatKeyPath(home, id);
  if (!existsSync(file)) return undefined;
  if (!privateEnough(file, 0o077)) throw new Error(`Seat key ${id} must be private: chmod 600.`);
  const key = readFileSync(file, 'utf8').trim();
  if (!key || /[\s]/.test(key)) throw new Error(`Invalid seat key for ${id}.`);
  return key;
}
export function writeSeatKey(home: string, id: string, key: string): void {
  const clean = key.trim();
  if (!clean || /[\s]/.test(clean)) throw new Error('Invalid seat key.');
  const dir = join(home, 'seat-keys');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = seatKeyPath(home, id);
  // An existing file keeps its mode on write: make it private before the key goes in.
  if (existsSync(file)) chmodSync(file, 0o600);
  writeFileSync(file, clean + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
}
export interface Scrolls {
  policy: Policy;
  source: 'default' | 'scrolls.json';
}
/** The Scrolls (F-017): the owner's gate rules in scrolls.json. Missing means the defaults; an invalid or tamperable file stops startup rather than relaxing a rule. */
export function readScrolls(home: string): Scrolls {
  const file = join(home, 'scrolls.json');
  if (!existsSync(file)) return { policy: defaultPolicy, source: 'default' };
  if (!privateEnough(file, 0o022)) throw new Error('scrolls.json must not be writable by others: chmod 600.');
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Invalid scrolls.json: not JSON.');
  }
  try {
    return { policy: validatePolicy(value), source: 'scrolls.json' };
  } catch (e) {
    throw new Error(`Invalid scrolls.json: ${e instanceof Error ? e.message : 'invalid policy'}`);
  }
}
/** BotFather's format: digits, a colon, then 30–64 URL-safe characters. */
export const isTelegramToken = (token: string) => /^\d{5,15}:[A-Za-z0-9_-]{30,64}$/.test(token);
export const telegramTokenPath = (home: string) => join(home, 'telegram-token');
/** Aoba's Telegram bot token: a private file in the data home, like the cloud key. */
export function readTelegramToken(home: string): string | undefined {
  const file = join(home, 'telegram-token');
  if (!existsSync(file)) return undefined;
  if (!privateEnough(file, 0o077)) throw new Error('telegram-token must be private: chmod 600.');
  const token = readFileSync(file, 'utf8').trim();
  if (!isTelegramToken(token))
    throw new Error(`Invalid token in ${file}: run nerv telegram token and paste the token BotFather gave you.`);
  return token;
}
/** How long a save waits for another process's save; a save takes milliseconds, and the wait blocks its thread. */
const CONFIG_LOCK_WAIT_MS = 3_000;
/** A lock older than this was left by a process that stopped mid-save, even if its process id is in use again. */
const CONFIG_LOCK_STALE_MS = 30_000;
/** B-557: what Windows answers to an open of the lock while its holder is deleting it. */
const LOCK_DELETING = new Set(['EPERM', 'EACCES', 'EBUSY']);
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
/**
 * B-557-T02: Windows refuses to delete a file another process has open for a moment: try again a few times. Never an
 * error, as the save it follows is already written or has its own error; a lock that stays is taken over once stale.
 */
function removeLock(path: string): void {
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      return rmSync(path, { force: true });
    } catch {
      pause(20);
    }
  }
}
/**
 * B-422-T01 review: a lock whose process is gone, or older than any save, is moved aside under a name of its own
 * before it is removed, so two waiters never both break it. The caller tries to take the lock again either way.
 */
function breakStaleLock(lock: string): void {
  let seen: ReturnType<typeof statSync>, pid: number;
  try {
    seen = statSync(lock);
    pid = Number(readFileSync(lock, 'utf8'));
  } catch {
    return; // released meanwhile
  }
  const dead = Number.isInteger(pid) && pid > 0 && !processAlive(pid);
  if (!dead && Date.now() - seen.mtimeMs <= CONFIG_LOCK_STALE_MS) return;
  const aside = `${lock}.stale-${randomBytes(6).toString('hex')}`;
  try {
    renameSync(lock, aside);
  } catch {
    return; // another waiter moved it first, or Windows refused the move
  }
  // Between the check and the move another waiter may have broken it and taken a lock of its own: put that one back.
  if (statSync(aside).ino !== seen.ino)
    try {
      linkSync(aside, lock);
    } catch {
      // a third process holds the lock now
    }
  removeLock(aside);
}
/** Windows refuses a rename over a file another process has open for a moment: try again a few times. */
function renameOver(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      return renameSync(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY')) throw e;
      pause(20);
    }
  }
}
/**
 * B-422-T01: runs `fn` holding config.json.lock (its holder's process id inside), so no two NERV processes (the
 * service, its child processes, a CLI command, a root migration) change config.json at once. A lock left by a process
 * that is gone is taken over; a live holder is waited for at most {@link CONFIG_LOCK_WAIT_MS}. On Windows a lock being
 * deleted is waited for the same way (B-557), then its own error is thrown.
 */
export function withConfigLock<T>(home: string, fn: () => T): T {
  const lock = join(home, 'config.json.lock');
  for (const until = Date.now() + CONFIG_LOCK_WAIT_MS; ;) {
    let fd: number;
    try {
      fd = openSync(lock, 'wx', 0o600);
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      const deleting = process.platform === 'win32' && LOCK_DELETING.has(code ?? '');
      if (code !== 'EEXIST' && !deleting) throw e;
      if (!deleting) breakStaleLock(lock);
      if (Date.now() > until)
        throw deleting ? e : new Error('config.json is being saved by another NERV process: try again.');
      pause(10);
      continue;
    }
    try {
      writeSync(fd, String(process.pid));
    } finally {
      closeSync(fd);
    }
    break;
  }
  try {
    return fn();
  } finally {
    removeLock(lock);
  }
}
/**
 * B-422-T01: every change to config.json reads it, changes it and replaces it under {@link withConfigLock}, so two
 * processes saving different keys at once never lose one. The new text goes to a file of its own first and is renamed
 * over config.json, so a crash mid-write leaves config.json whole. `missing` is what a missing file reads as; null
 * keeps the read's error. `change` may throw: nothing is written.
 */
export function updateConfig(
  home: string,
  change: (current: Record<string, unknown>) => Record<string, unknown>,
  missing: Record<string, unknown> | null = defaults,
): void {
  const path = join(home, 'config.json');
  withConfigLock(home, () => {
    const current =
      missing && !existsSync(path)
        ? { ...missing }
        : (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>);
    const text = JSON.stringify(change(current), null, 2) + '\n';
    const temporary = join(home, `.tmp-${randomBytes(8).toString('hex')}-config.json`);
    try {
      writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 });
      renameOver(temporary, path);
      chmodSync(path, 0o600);
    } finally {
      rmSync(temporary, { force: true });
    }
  });
}
/** Sets this machine's base identity in config.json, keeping every other setting. */
export function setBase(home: string, base: Base): Base {
  const valid = validateBase(base);
  updateConfig(home, (current) => ({ ...current, base: valid }));
  readConfig(home);
  return valid;
}
/** Persists the opt-in automatic update policy in config.json, keeping every other setting. */
export function setUpdatePolicy(home: string, policy: unknown): AutoUpdatePolicy {
  const valid = validateAutoUpdatePolicy(policy);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  updateConfig(home, (current) => ({ ...current, updatePolicy: valid }));
  readConfig(home);
  return valid;
}
/** Persists health threshold settings in config.json, keeping every other setting. */
export function setHealthThresholds(home: string, thresholds: unknown): HealthThresholds {
  const valid = validateHealthThresholds(thresholds);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  updateConfig(home, (current) => ({ ...current, health: { thresholds: valid } }));
  readConfig(home);
  return valid;
}
/** Pins the owner's root public key on this base: every registry record must verify against it. */
export function pinKajiRoot(home: string, root: string, rootBinding = false): void {
  updateConfig(home, (current) => {
    const previous = current.kaji as Record<string, unknown> | undefined;
    if (previous?.root && keyIdentity(String(previous.root)) !== keyIdentity(root))
      throw new Error('Existing root cannot be repinned; use the reviewed root-migration workflow.');
    return {
      ...current,
      kaji: { ...(current.kaji as object | undefined), root, ...(rootBinding ? { rootBinding: true } : {}) },
    };
  });
  readConfig(home);
}
/** The actions this base offers to the main base (F-036 slice 3b); an empty list offers nothing. */
/** B-099-T02: EVA jobs run as this user in this shared folder (docs/guides/eva-job-user.md), or as the owner (null). */
export function setEvaJobUser(home: string, jobUser: { name: string; sharedRoot: string } | null): void {
  updateConfig(
    home,
    (current) => {
      const eva = { ...((current.eva as Record<string, unknown> | undefined) ?? {}) };
      if (jobUser) eva.jobUser = jobUser;
      else delete eva.jobUser;
      const next: Record<string, unknown> = { ...current, eva };
      if (!Object.keys(eva).length) delete next.eva;
      validateJobUser(jobUser ?? undefined);
      return next;
    },
    {},
  );
  readConfig(home);
}
export function setKajiOffers(home: string, offers: string[]): void {
  updateConfig(
    home,
    (current) => {
      const k = current.kaji as Record<string, unknown> | undefined;
      if (!k?.root) throw new Error('No root pinned on this base yet: kaji import --root FINGERPRINT first.');
      const next = {
        ...current,
        kaji: { ...k, root: k.root, ...(offers.length ? { offers } : { offers: undefined }) },
      };
      if (!offers.length) delete (next.kaji as Record<string, unknown>).offers;
      validateKajiOffersOnly(next);
      return next;
    },
    null,
  );
  readConfig(home);
}
/** How another base's Casper votes on this base's actions (F-036 phase 2): shadow (logged), veto (may stop it) or off. */
export function setKajiSeat(home: string, baseId: string, mode: 'shadow' | 'veto' | 'off'): void {
  updateConfig(
    home,
    (current) => {
      const k = current.kaji as Record<string, unknown> | undefined;
      if (!k?.root) throw new Error('No root pinned on this base yet.');
      const seats = { ...(k.seats as Record<string, string> | undefined), [baseId]: mode };
      return { ...current, kaji: { ...k, seats } };
    },
    null,
  );
  readConfig(home);
}
function validateKajiOffersOnly(c: Record<string, unknown>) {
  const o = (c.kaji as { offers?: unknown }).offers;
  if (o !== undefined && (!Array.isArray(o) || o.some((x) => typeof x !== 'string' || !OFFER_NAME.test(x))))
    throw new Error('Invalid action names.');
}
/** Writes the pilot roster (F-045); validated first, so a bad change leaves config.json as it was. */
export function savePilots(home: string, pilots: Pilot[]): void {
  const list = validatePilots(pilots);
  updateConfig(home, (current) => {
    const next: Record<string, unknown> = { ...current, pilots: list };
    if (!list.length) delete next.pilots;
    return next;
  });
  readConfig(home);
}
/** Writes the tools section (F-021); validated first, so a bad change leaves config.json as it was. */
export function saveTools(home: string, tools: ToolsConfig): void {
  const t = validateTools(tools);
  updateConfig(home, (current) => {
    const next: Record<string, unknown> = { ...current, tools: t };
    if (!t.mcp.length && !t.grants.length) delete next.tools;
    return next;
  });
  readConfig(home);
}
/** F-131-T01: writes the quick commands; validated first, so a bad list leaves config.json as it was. */
export function saveQuickCommands(home: string, list: QuickCommand[]): void {
  const quickCommands = validateQuickCommands(list);
  updateConfig(home, (current) => {
    const next: Record<string, unknown> = { ...current, quickCommands };
    if (!list.length) delete next.quickCommands;
    return next;
  });
  readConfig(home);
}
/** F-159: the packs switches (`packs.<id>: false` turns a pack off); an empty map leaves no `packs` key. */
export function savePacks(home: string, packs: PacksConfig): void {
  const valid = validatePacksConfig(packs);
  updateConfig(home, (current) => {
    const next: Record<string, unknown> = { ...current, packs: valid };
    if (!Object.keys(packs).length) delete next.packs;
    return next;
  });
  readConfig(home);
}
export type ScheduleValue = string | null;
/** The two schedules the owner may change by talking to Misato (F-003): times, "idle" or off. Nothing security-relevant. */
export function readSchedule(home: string): { brief: string; instrumentality: string } {
  const c = readConfig(home);
  return {
    brief: c.brief?.at ?? 'off',
    instrumentality: !c.instrumentality ? 'off' : 'when' in c.instrumentality ? 'idle' : c.instrumentality.at,
  };
}
export function setSchedule(
  home: string,
  patch: { brief?: string; instrumentality?: string },
): { previous: { brief: string; instrumentality: string }; now: { brief: string; instrumentality: string } } {
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  const previous = readSchedule(home);
  if (patch.brief !== undefined && patch.brief !== 'off' && !time.test(patch.brief))
    throw new Error('brief is HH:MM or off.');
  if (
    patch.instrumentality !== undefined &&
    !['off', 'idle'].includes(patch.instrumentality) &&
    !time.test(patch.instrumentality)
  )
    throw new Error('instrumentality is HH:MM, idle or off.');
  updateConfig(home, (current) => {
    if (patch.brief !== undefined) {
      if (patch.brief === 'off') delete current.brief;
      else current.brief = { at: patch.brief };
    }
    if (patch.instrumentality !== undefined) {
      if (patch.instrumentality === 'off') delete current.instrumentality;
      else
        current.instrumentality = patch.instrumentality === 'idle' ? { when: 'idle' } : { at: patch.instrumentality };
    }
    return current;
  });
  readConfig(home);
  return { previous, now: readSchedule(home) };
}
/** Writes one validated config.json field, keeping every other field; nothing is written when the value is invalid. */
function setField(home: string, key: 'timeZone' | 'channelFreshSeconds', value: string | number): void {
  updateConfig(home, (current) => ({ ...current, [key]: value }));
  readConfig(home);
}
/** F-110-T04: the fallback time zone (brief, dates), an IANA name. */
export function setTimeZone(home: string, value: unknown): { previous: string; now: string } {
  const now = validateTimeZone(value);
  const previous = readConfig(home).timeZone;
  setField(home, 'timeZone', now);
  return { previous, now };
}
/** F-110-T04: the Telegram freshness window, in seconds. */
export function setChannelFresh(home: string, value: unknown): { previous: number; now: number } {
  const now = validateChannelFresh(value);
  const previous = readConfig(home).channelFreshSeconds ?? DEFAULT_CHANNEL_FRESH_SECONDS;
  setField(home, 'channelFreshSeconds', now);
  return { previous, now };
}
export type LanguageCode = 'it' | 'en';
export function validateLanguage(value: unknown): LanguageCode {
  if (value !== 'it' && value !== 'en') throw new Error('Invalid language: use it or en.');
  return value;
}
/** F-162: persists the owner's configured language (`it` or `en`) in config.json, keeping every other field. */
export function setLanguage(home: string, value: unknown): { previous: LanguageCode; now: LanguageCode } {
  const language = validateLanguage(value);
  const previous = readConfig(home).language;
  updateConfig(home, (current) => ({ ...current, language }));
  readConfig(home);
  return { previous, now: language };
}
/** F-249-T02: persists the lowest level of notice sent at once, keeping every other field. */
export function setNoticeLevel(home: string, telegramLevel: NoticeSetting): void {
  const notices = validateNotices({ telegramLevel });
  updateConfig(home, (current) => ({ ...current, notices }));
  readConfig(home);
}
export function initialize(home: string, base?: Base, fresh = false): void {
  if (fresh && existsSync(home) && readdirSync(home).length)
    throw new Error('Fresh initialization needs a new empty data directory.');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const config = join(home, 'config.json'),
    token = join(home, 'token');
  if (fresh || !existsSync(config))
    writeFileSync(
      config,
      JSON.stringify({ ...defaults, ...(base ? { base: validateBase(base) } : {}) }, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
  else if (base) setBase(home, base);
  if (fresh || !existsSync(token))
    writeFileSync(token, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
  chmodSync(config, 0o600);
  chmodSync(token, 0o600);
  readConfig(home);
  readToken(home);
}
