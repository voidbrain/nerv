import { createHash, randomBytes, createPrivateKey, createPublicKey } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  writeFileSync,
  readlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { databasePath, readConfig, readToken } from './config.ts';
import { canonical, keyIdentity } from './kaji.ts';
import { lastingNode, renderService } from './service.ts';
import { NODE_FLAGS } from './process-client.ts';
import { UPGRADE_CONTRACT } from './upgrade-contract.ts';
import { READER_ENTRY, type RehearsalReport } from './upgrade-rehearsal.ts';
import { macServiceHost } from './node-lifecycle-mac.ts';
import { linuxServiceHost } from './node-lifecycle-linux.ts';
import { windowsServiceHost } from './node-lifecycle-windows.ts';
import { leaveUncertain, processAlive, releaseUntouched } from './node-lifecycle-apply.ts';
import { isRemoteGitArgs, runRemoteGitAsync } from './remote-git.ts';
import { transaction } from './sqlite-transaction.ts';

export const SERVICE_LIFECYCLE_PROTOCOL = 1;
export const SERVICE_READER_SCHEMA = UPGRADE_CONTRACT.readerSchema;
export type Action = 'install' | 'start' | 'stop' | 'update' | 'uninstall';
export type State = 'running' | 'completed' | 'uncertain' | 'released' | 'refused';
export type ServiceKind = 'mac-service' | 'linux-service' | 'windows-service';
export interface ServiceContext {
  userHome: string;
  home: string;
  source: string;
  node: string;
  uid: number;
}
export interface ServicePrerequisites {
  ok: boolean;
  nodeVersion: string | null;
  requiredNode: string;
  executableOk: boolean;
  nonInteractiveOk: boolean;
  issues: string[];
}
export interface DoctorUnanswered {
  outcome: 'timeout' | 'http' | 'busy' | 'error';
  status?: number;
  ms: number;
  attempts: number;
  timeoutMs: number;
}
export interface DoctorIdentity {
  base: string | null;
  commit: string | null;
  /** The pid of the service's nervous process: a service started again has another one, on every platform. */
  nervousPid?: number;
}
export interface ServiceObservation {
  revision: string;
  schema: number;
  profile: string;
  definition: 'absent' | 'owned' | 'foreign';
  registration: 'absent' | 'owned' | 'foreign';
  runtime: 'stopped' | 'owned' | 'unknown';
  /** B-135: set when processes run but the doctor did not answer OK; the runtime then stays `unknown`. */
  doctor?: DoctorUnanswered;
  /** B-589: who answered the doctor, when it answered OK. */
  answer?: DoctorIdentity;
  pids: number[];
  /** B-270-T01: the pid the service manager reports for the service; the process group it leads is the service's own. */
  servicePid?: number;
  session: boolean;
  clean: boolean;
  legacy: boolean;
  pending: boolean;
  /** B-270-T01: running coding-agent (EVA) jobs, set only when there are some. */
  agentJobs?: string[];
  built: boolean;
  prerequisites?: ServicePrerequisites;
  /** B-367-T01: the definition runs another Node than this command: both paths and the command to run instead. */
  nodeMismatch?: NodeMismatch;
  /** F-117-T03: dist/web is older than the checkout's commit (pulled without a rebuild): a start rebuilds it. */
  stale?: boolean;
  /** B-289-T01: NERV servers running in the foreground outside the service manager's tree, each with its folder. */
  foreground?: ForegroundRoot[];
}
export interface NodeMismatch {
  definition: string;
  cli: string;
  command: string;
  /** B-539: the definition's Node no longer exists; `command` reinstalls the service with the present one. */
  gone?: true;
}
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** B-367-T01: the CLI run with the definition's Node, its flags and the install's cli.ts, then `args`. */
export function withDefinitionNode(node: string, source: string, args: readonly string[]): string {
  return [shellQuote(node), ...NODE_FLAGS, shellQuote(join(source, 'src/cli.ts')), ...args].join(' ');
}
/** B-539: removes the definition and writes a new one, both with a Node that exists. */
const reinstall = (node: string, source: string): string =>
  ['uninstall', 'install'].map((action) => withDefinitionNode(node, source, ['service', action])).join(' && ');
/**
 * B-539 (`nerv doctor`): the installed definition runs a Node that is gone, or a version folder Homebrew removes on an
 * upgrade, so the next start fails; undefined when there is nothing to do, on Windows, and for a service of another data home.
 */
export function serviceNodeWarning(
  platform: string,
  c: Pick<ServiceContext, 'userHome' | 'home' | 'source'>,
): { warning: string; fix: string } | undefined {
  const path = definition(c, platform === 'linux' ? 'linux-service' : 'mac-service');
  if (platform === 'win32' || !existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  if (!text.includes(c.home)) return;
  const unit = text.match(/^ExecStart="((?:[^"\\]|\\.)*)"/m)?.[1];
  const node = unit === undefined ? plistNode(text) : unit.replace(/\\(.)|%(%)|\$(\$)/g, '$1$2$3');
  if (!node) return;
  const gone = !existsSync(node);
  if (!gone && lastingNode(node) === node) return;
  return {
    warning: `The service runs Node ${node}, which ${gone ? 'is gone' : 'Homebrew removes on an upgrade'}: its next start ${gone ? 'fails' : 'after that fails'}. The fix stops and reinstalls the service; data is kept.`,
    fix: reinstall(lastingNode(process.execPath), c.source),
  };
}
/** The Node a macOS definition runs: its first ProgramArguments item. */
function plistNode(plist: string): string | undefined {
  return plist
    .match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/)?.[1]
    ?.replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}
/**
 * B-367-T01: the Node a macOS definition runs when it is not this command's Node; undefined when it is the same or
 * cannot be read.
 */
export function definitionNodeMismatch(
  plist: string,
  c: ServiceContext,
  args: readonly string[],
): NodeMismatch | undefined {
  const node = plistNode(plist);
  if (!node || node === c.node) return;
  if (!existsSync(node)) return { definition: node, cli: c.node, command: reinstall(c.node, c.source), gone: true };
  return { definition: node, cli: c.node, command: withDefinitionNode(node, c.source, args) };
}
export interface ServicePlan {
  version: 1;
  kind: ServiceKind;
  action: Action;
  context: ServiceContext;
  before: ServiceObservation;
  nextRevision?: string;
  handler: string;
  nonce: string;
  created: string;
  blockers: string[];
  digest: string;
}
export interface ServiceHealthCheck {
  ok: boolean;
  checkedAt: string;
  commit: string | null;
  baseId: string | null;
  database: string | null;
  nervous: boolean;
  brain: boolean;
  failures: string[];
  /** B-589: the nervous process that answered; the final look must find the same one (older receipts lack it). */
  nervousPid?: number;
  /** How long the check waited for a healthy answer (B-364; receipts written before it lack it). */
  waitedMs: number;
}
export interface ServiceReceipt {
  digest: string;
  resource: string;
  fence: number;
  nonce: string;
  pid: number;
  identity: string;
  state: State;
  steps: string[];
  rehearsal?: Pick<RehearsalReport, 'source' | 'result' | 'blockers'>;
  health?: ServiceHealthCheck;
  recovery?: string[];
  /** B-589-T02: the owner closed an uncertain update with `nerv update --confirm-running` after this fresh health check. */
  confirmed?: {
    at: string;
    health: ServiceHealthCheck;
    /** Settings changed since the update began, by name. */
    changed?: string[];
  };
  restoredBackup?: { digest: string; schema: number; revision: string };
  /** B-290-T01: a stop's processes, each with its identity (start time and arguments) when it was read before the stop. */
  planned?: { pid: number; identity?: string }[];
  /** F-117-T03: what went wrong without stopping the operation (a failed rebuild before a start). */
  warnings?: string[];
  /** B-555-T02: why an update ended `refused` before the installed code changed (a failed backup, fetch, trial or checkout). */
  refusal?: string;
}
/** Trusted adapter injection is for tests; no manifest or CLI input can select an adapter or command text. */
export interface ServiceHost {
  readonly kind?: ServiceKind;
  readonly definitionPath?: string;
  context: ServiceContext;
  inspect(): Promise<ServiceObservation>;
  command(
    step: 'register' | 'unregister' | 'fetch' | 'checkout' | 'dependencies' | 'build',
    plan: ServicePlan,
  ): Promise<void>;
  compatible(revision: string): Promise<boolean>;
  backup(path: string): Promise<void>;
  rehearse(plan: ServicePlan, backup: string): Promise<RehearsalReport>;
  health?(plan: ServicePlan): Promise<ServiceHealthCheck>;
  /** B-589: the bound of the final look, for tests. */
  finalCheck?: { deadlineMs: number; intervalMs: number };
  authorizedStart?(plan: ServicePlan): Promise<boolean>;
  /** The identity of a process, asked through the adapter's own runner (B-073); without it the handler asks directly. */
  identity?(pid: number): Promise<string | undefined>;
}
export const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
/** The handler identity covers this file, the rehearsal comparison it gates updates on and the reader contract, so a plan made under other code or bounds is refused. */
export const handler = () =>
  hash(
    Buffer.concat([
      readFileSync(fileURLToPath(import.meta.url)),
      readFileSync(fileURLToPath(new URL('./upgrade-rehearsal.ts', import.meta.url))),
      Buffer.from(canonical(UPGRADE_CONTRACT)),
    ]),
  );
export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const hostKind = (host: ServiceHost): ServiceKind => host.kind ?? 'mac-service';
export const platformOf = (kind: ServiceKind): 'darwin' | 'linux' | 'win32' =>
  kind === 'windows-service' ? 'win32' : kind === 'linux-service' ? 'linux' : 'darwin';
export const definition = (
  c: Pick<ServiceContext, 'userHome' | 'home'>,
  kind: ServiceKind = 'mac-service',
  overridePath?: string,
) =>
  overridePath ??
  (kind === 'windows-service'
    ? join(c.home, 'nerv-task.xml')
    : kind === 'linux-service'
      ? join(process.env.XDG_CONFIG_HOME || join(c.userHome, '.config'), 'systemd/user/nerv.service')
      : join(c.userHome, 'Library/LaunchAgents/io.nerv.agent.plist'));
export const windowsLauncherPath = (c: ServiceContext) => join(c.home, 'nerv-service.vbs');
export const expectedDefinition = (c: ServiceContext, kind: ServiceKind = 'mac-service'): string | Buffer =>
  kind === 'windows-service'
    ? Buffer.from('\ufeff' + renderService('win32', c.home, c.source, c.node), 'utf16le')
    : renderService(platformOf(kind), c.home, c.source, c.node);
export const area = (c: ServiceContext) => join(c.userHome, '.nerv-lifecycle');
export const resource = (c: ServiceContext, kind: ServiceKind = 'mac-service') =>
  'user-service:' + c.uid + ':' + platformOf(kind);
export function safe(path: string, uid: number, privateMode = false): void {
  const stat = lstatSync(path);
  if (
    stat.isSymbolicLink() ||
    (process.platform !== 'win32' &&
      ((stat.uid !== uid && stat.uid !== 0) ||
        stat.mode & 0o022 ||
        (privateMode && (stat.uid !== uid || !!(stat.mode & 0o077)))))
  )
    throw Error('Service path ownership, permissions or symlink requires review.');
  const actual = realpathSync(path);
  if (actual !== resolve(path)) throw Error('Service paths must be canonical and symlink-free.');
}
export function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return false;
    throw e;
  }
}
export function syncDirectory(path: string): void {
  if (process.platform === 'win32') return;
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
export function fileHash(path: string): string {
  const fd = openSync(path, 'r'),
    digest = createHash('sha256'),
    bytes = Buffer.alloc(65536);
  try {
    let n: number;
    while ((n = readSync(fd, bytes, 0, bytes.length, null)) > 0) digest.update(bytes.subarray(0, n));
    return digest.digest('hex');
  } finally {
    closeSync(fd);
  }
}
export function exclusive(path: string, bytes: string | Buffer): void {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  syncDirectory(dirname(path));
}
export function journal(c: ServiceContext, write = false): DatabaseSync | undefined {
  const root = area(c),
    marker = join(root, 'owner.json'),
    file = join(root, 'journal.sqlite'),
    created = !present(root);
  if (created) {
    if (!write) return;
    mkdirSync(root, { mode: 0o700 });
    const db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    db.close();
    exclusive(marker, JSON.stringify({ version: 1, kind: 'nerv-lifecycle' }));
  }
  safe(root, c.uid, true);
  safe(marker, c.uid, true);
  safe(file, c.uid, true);
  if (readFileSync(marker, 'utf8') !== JSON.stringify({ version: 1, kind: 'nerv-lifecycle' }))
    throw Error('Unknown lifecycle journal; do not reset ownership.');
  const db = new DatabaseSync(file, { readOnly: !write });
  db.exec('PRAGMA busy_timeout=5000');
  if (write) {
    db.exec('PRAGMA synchronous=FULL');
    db.exec('PRAGMA journal_mode=TRUNCATE');
  }
  if (created)
    db.exec(
      "CREATE TABLE IF NOT EXISTS operations(digest TEXT PRIMARY KEY,plan TEXT NOT NULL,receipt TEXT NOT NULL);CREATE TABLE IF NOT EXISTS resource(id INTEGER PRIMARY KEY CHECK(id=1),digest TEXT NOT NULL,fence INTEGER NOT NULL,nonce TEXT NOT NULL,pid INTEGER NOT NULL);CREATE TABLE IF NOT EXISTS clock(id INTEGER PRIMARY KEY CHECK(id=1),value INTEGER NOT NULL);INSERT OR IGNORE INTO clock VALUES(1,0);CREATE TABLE IF NOT EXISTS releases(id INTEGER PRIMARY KEY,digest TEXT NOT NULL,reason TEXT NOT NULL,created TEXT NOT NULL);CREATE TRIGGER IF NOT EXISTS operations_no_delete BEFORE DELETE ON operations BEGIN SELECT RAISE(ABORT,'lifecycle history is retained');END;",
    );
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((r) => r.name);
  if (!['operations', 'resource', 'clock', 'releases'].every((name) => tables.includes(name))) {
    db.close();
    throw Error('Lifecycle journal is incomplete; never reset its clock.');
  }
  const clock = db.prepare('SELECT value FROM clock WHERE id=1').get(),
    max = db.prepare("SELECT max(json_extract(receipt,'$.fence')) AS value FROM operations").get();
  if (!clock || !Number.isSafeInteger(clock.value) || Number(clock.value) < Number(max?.value ?? 0)) {
    db.close();
    throw Error('Lifecycle fencing history is missing or rolled back.');
  }
  return db;
}

/**
 * B-091: open the live NERV database from a lifecycle handler with a busy handler. A stop polls it while the stopped
 * `serve` releases it; without a timeout the read failed at once ("database is locked", or on Windows after
 * `taskkill /F` a WAL "disk I/O error"), and the stop ended uncertain at `stop:started`.
 */
export function liveDatabase(path: string, readOnly = true): DatabaseSync {
  return new DatabaseSync(path, { readOnly, timeout: 5000 });
}
/** How the refusal below begins: the updater recognises it and drains instead (F-226). */
export const AGENT_JOBS_RUNNING = 'Coding-agent (EVA) jobs are running';
/** The refusal while coding-agent jobs run: at plan time and again in the stop step, just before unregistering. */
export const agentJobsRunning = (ids: string[], language: 'en' | 'it' = 'en'): string =>
  language === 'it'
    ? `Ci sono job di coding (EVA) in corso: ${ids.join(', ')}. Un aggiornamento non ferma mai il lavoro di un agente: aspetta che finiscano (\`nerv eva jobs\` li elenca e segna come interrotto quello il cui processo si è fermato), poi ripeti \`nerv update\`.`
    : `${AGENT_JOBS_RUNNING}: ${ids.join(', ')}. An update never stops running agent work: wait for them to finish (\`nerv eva jobs\` lists them and marks one whose runner stopped as interrupted), then run \`nerv update\` again.`;
/**
 * B-270-T01: the coding-agent (EVA) jobs still running, by id. An update never stops running agent work (owner
 * 2026-12-09, "Wait for the jobs"), so a stop, update or uninstall is refused while any is listed.
 */
export function runningAgentJobs(db: DatabaseSync): string[] {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='eva_jobs'").get()) return [];
  return (
    db.prepare("SELECT id FROM eva_jobs WHERE state='running' ORDER BY started LIMIT 10").all() as { id: string }[]
  ).map((r) => r.id);
}

function transientJournalError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: unknown; errcode?: unknown; message?: unknown };
  if (typeof e.errcode === 'number') {
    const base = e.errcode & 0xff;
    if (base === 5 || base === 10) return true; // SQLITE_BUSY (5) or SQLITE_IOERR (10)
  }
  const msg = typeof e.message === 'string' ? e.message : '';
  return /disk i\/o error|database is locked|database table is locked/i.test(msg);
}

/**
 * Run a lifecycle journal transaction, retrying transient SQLite I/O or lock errors
 * (for example Windows Defender/process-exit contention on journal.sqlite).
 */
export function journalTransaction<T>(
  db: DatabaseSync,
  work: () => T,
  options?: { delaysMs?: number[]; sleep?: (ms: number) => void },
): T {
  const delays = options?.delaysMs ?? [50, 150, 350, 750, 1500, 2500, 4000, 6000];
  const sleep = options?.sleep ?? ((ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms));
  let attempt = 0;
  for (;;) {
    try {
      return transaction(db, work);
    } catch (error) {
      if (!transientJournalError(error) || attempt >= delays.length) throw error;
      sleep(delays[attempt++]!);
    }
  }
}
export function stored(db: DatabaseSync | undefined, digest: string): ServiceReceipt | undefined {
  if (!db || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='operations'").get()) return;
  const row = db.prepare('SELECT receipt FROM operations WHERE digest=?').get(digest) as
    { receipt: string } | undefined;
  return row ? (JSON.parse(row.receipt) as ServiceReceipt) : undefined;
}
export function held(db: DatabaseSync | undefined): boolean {
  return (
    !!db?.prepare("SELECT 1 FROM sqlite_master WHERE name='resource'").get() &&
    !!db.prepare('SELECT 1 FROM resource').get()
  );
}
/**
 * A NERV runtime in a process list: the CLI entry run with `serve` or `launch`, by path (`…/src/cli.ts`) or through the
 * global `nerv` command, whose link shows as `…/bin/nerv` (B-122: a foreground `nerv launch` was not found).
 */
export const FOREGROUND_ENTRY = /(?:src\/cli\.ts|(?:^|[\s/])nerv)\s+(?:serve|launch)(?:\s|$)/;
const OWNERSHIP_UNKNOWN = 'Service or runtime ownership is unknown or belongs elsewhere.';
/**
 * B-122: the service is not registered but NERV answers: a foreground `nerv launch` or `nerv serve`, often through the
 * global `nerv` link from another checkout. The lifecycle never stops a process the service manager did not start, so
 * the owner is told which process it is and what to do instead of the generic ownership refusal.
 */
export const foregroundRuntime = (pids: number[]): string =>
  `NERV is running in the foreground (\`nerv launch\` or \`nerv serve\`, pid ${pids.join(', ')}), not as the installed service, and an update never stops a process the service manager did not start. Stop it (Ctrl-C in its terminal), then run \`nerv update\`: it updates the install folder and starts the service.`;
/** How long the observation waits for NERV's own doctor, and how often it asks (B-135). */
export interface DoctorProbeOptions {
  timeoutMs: number;
  attempts: number;
}
/** B-135: 1.5 s once was refused as an ownership problem on a busy Mac (load 25–40); 5 s, asked twice. */
export const DOCTOR_PROBE: DoctorProbeOptions = { timeoutMs: 5000, attempts: 2 };
/** How long the post-start health check asks the started service's doctor, each try bounded, and how often (B-364). */
export interface StartupHealthOptions {
  deadlineMs: number;
  timeoutMs: number;
  intervalMs: number;
}
/** B-364: one 5 s try read a service still warming up its local model as uncertain; it answered within minutes. */
export const STARTUP_HEALTH: StartupHealthOptions = { deadlineMs: 90000, timeoutMs: 5000, intervalMs: 1000 };
/** B-589: how long the final look is repeated while a busy NERV misses only its doctor; no look starts after it. */
export const FINAL_CHECK = { deadlineMs: 90000, intervalMs: 1000 };
export type DoctorAnswer = {
  base?: { id: string };
  build?: { commit: string };
  processes?: { nervous?: number };
};
/** Whatever answers the port may end up in a message for the terminal, so only well-formed values are kept. */
export const doctorIdentity = (body: DoctorAnswer): DoctorIdentity => {
  const pid = body.processes?.nervous,
    wellFormed = (v: unknown, form: RegExp) => (typeof v === 'string' && form.test(v) ? v : null);
  return {
    base: wellFormed(body.base?.id, /^[\w .-]{1,64}$/),
    commit: wellFormed(body.build?.commit, /^[a-f0-9]{40}$/),
    ...(Number.isSafeInteger(pid) && pid! > 0 ? { nervousPid: pid } : {}),
  };
};
/**
 * Ask the running NERV for its doctor at most `attempts` times. Returns the answer, or what happened instead: a
 * timeout, an HTTP status or a connection error, with the time measured over all attempts.
 */
export async function probeDoctor(
  port: number,
  token: string,
  options: DoctorProbeOptions = DOCTOR_PROBE,
): Promise<{ ok: true; body: DoctorAnswer } | { ok: false; unanswered: DoctorUnanswered }> {
  const started = Date.now();
  let last: Omit<DoctorUnanswered, 'ms' | 'attempts' | 'timeoutMs'> = { outcome: 'error' };
  for (let i = 0; i < options.attempts; i++) {
    try {
      const r = await fetch('http://127.0.0.1:' + port + '/api/doctor', {
        headers: { authorization: 'Bearer ' + token },
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      if (r.ok) return { ok: true, body: (await r.json()) as DoctorAnswer };
      // B-589-T02: NERV's own 503 with `waiting` (server.ts: its queue is full, or an internal call was late).
      const busy =
        r.status === 503 && ((await r.json().catch(() => null)) as { waiting?: unknown } | null)?.waiting === true;
      if (!r.bodyUsed) await r.body?.cancel();
      last = { outcome: busy ? 'busy' : 'http', status: r.status };
    } catch (e) {
      last = { outcome: e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'error' };
    }
  }
  return {
    ok: false,
    unanswered: { ...last, ms: Date.now() - started, attempts: options.attempts, timeoutMs: options.timeoutMs },
  };
}
export const seconds = (ms: number) => (ms / 1000).toFixed(1) + ' s';
/** How a refusal for an unanswered health check ends (F-267: `nerv update` says it first, in plain words). */
export const DOCTOR_UNANSWERED =
  'so the running service could not be confirmed as this install. Nothing was stopped; try again in a minute.';
/**
 * B-135: NERV's processes are there but its doctor did not answer. That is not an ownership finding: the owner is told
 * what happened, the time it took, and that nothing was stopped.
 */
export const doctorUnanswered = (d: DoctorUnanswered): string =>
  (d.outcome === 'http'
    ? `NERV answered its health check with HTTP ${d.status} (${d.attempts} attempts, ${seconds(d.ms)} in all)`
    : d.outcome === 'busy'
      ? `NERV answered its health check that it is busy (${d.attempts} attempts, ${seconds(d.ms)} in all)`
      : d.outcome === 'timeout'
        ? `NERV did not answer its health check within ${seconds(d.timeoutMs)} (${d.attempts} attempts, ${seconds(d.ms)} in all; the machine may be busy)`
        : `NERV's health check could not be reached (${d.attempts} attempts, ${seconds(d.ms)} in all)`) +
  `, ${DOCTOR_UNANSWERED}`;
export function blockers(action: Action, o: ServiceObservation, next?: string): string[] {
  const out: string[] = [];
  if (o.schema < UPGRADE_CONTRACT.minimumServiceSchema || o.schema > SERVICE_READER_SCHEMA)
    out.push('The selected database schema is unsupported.');
  if (!o.session) out.push('The selected GUI user session is unavailable.');
  if (!o.clean) out.push('The source checkout must be clean.');
  if (o.legacy) out.push('Legacy service ownership requires a separate review.');
  if (o.pending) out.push('Reconcile pending or uncertain work first.');
  if (o.agentJobs?.length && ['stop', 'update', 'uninstall'].includes(action)) out.push(agentJobsRunning(o.agentJobs));
  if (o.foreground?.length && ['stop', 'update', 'uninstall'].includes(action))
    out.push(
      `A NERV server runs in the foreground outside the service (${o.foreground.map((f) => `pid ${f.pid} in ${f.folder}`).join('; ')}). Stop it first (Ctrl-C in its terminal), then plan again; nothing was stopped.`,
    );
  if (!o.built && action !== 'uninstall') out.push('Build the selected source first.');
  if (o.nodeMismatch)
    out.push(
      o.nodeMismatch.gone
        ? `The service definition runs Node ${o.nodeMismatch.definition}, which is gone. Reinstall the service with the present Node: ${o.nodeMismatch.command}`
        : `The service definition runs Node ${o.nodeMismatch.definition}, but this command runs Node ${o.nodeMismatch.cli}. Run it with the definition's Node: ${o.nodeMismatch.command}`,
    );
  if ((o.definition === 'foreign' && !o.nodeMismatch) || o.registration === 'foreign') out.push(OWNERSHIP_UNKNOWN);
  else if (o.runtime === 'unknown')
    out.push(
      o.registration === 'absent' && o.pids.length
        ? foregroundRuntime(o.pids)
        : o.doctor
          ? doctorUnanswered(o.doctor)
          : OWNERSHIP_UNKNOWN,
    );
  if (action === 'install' && (o.definition !== 'absent' || o.registration !== 'absent' || o.runtime !== 'stopped'))
    out.push('Install requires absent definition/registration and stopped runtime.');
  if (action !== 'install' && o.definition !== 'owned' && !o.nodeMismatch)
    out.push('The definition must exactly match this profile, source and Node.');
  if (['start', 'update', 'uninstall'].includes(action) && (o.registration !== 'absent' || o.runtime !== 'stopped'))
    out.push('Stop the selected service and descendants first.');
  if (action === 'stop' && o.registration === 'absent' && o.runtime !== 'stopped')
    out.push('A foreground runtime must be stopped separately.');
  if (action === 'update' && (!next || next === o.revision))
    out.push('Select a distinct reviewed compatible revision.');
  if (['install', 'start', 'update'].includes(action) && o.prerequisites && !o.prerequisites.ok) {
    if (o.prerequisites.issues.length) out.push(...o.prerequisites.issues);
    else out.push('Service prerequisites are not satisfied.');
  }
  return out;
}
export async function planService(host: ServiceHost, action: Action, nextRevision?: string): Promise<ServicePlan> {
  requireServiceFiles(host.context.home);
  if (
    !['install', 'start', 'stop', 'update', 'uninstall'].includes(action) ||
    (nextRevision !== undefined && !/^[a-f0-9]{40}$/.test(nextRevision)) ||
    (action !== 'update' && nextRevision !== undefined)
  )
    throw Error('Invalid service action or pinned revision.');
  const before = await host.inspect(),
    db = journal(host.context);
  let pending: boolean;
  try {
    pending = held(db);
  } finally {
    db?.close();
  }
  const issues = blockers(action, before, nextRevision);
  if (pending) issues.push('A lifecycle operation owns this user service.');
  if (action === 'update' && nextRevision && !(await host.compatible(nextRevision)))
    issues.push(
      'This revision is not admitted: beyond documentation it must descend from the installed revision, carry the upgrade reader entry and declare a Node range this runtime meets, with a supported actual schema.',
    );
  const body = {
    version: SERVICE_LIFECYCLE_PROTOCOL as 1,
    kind: hostKind(host),
    action,
    context: host.context,
    before,
    ...(nextRevision ? { nextRevision } : {}),
    handler: handler(),
    nonce: randomBytes(16).toString('hex'),
    created: new Date().toISOString(),
    blockers: issues,
  };
  return { ...body, digest: hash(canonical(body)) };
}
export function planOf(raw: unknown, host: ServiceHost): ServicePlan {
  if (
    !object(raw) ||
    raw.version !== SERVICE_LIFECYCLE_PROTOCOL ||
    raw.kind !== hostKind(host) ||
    typeof raw.digest !== 'string' ||
    !['install', 'start', 'stop', 'update', 'uninstall'].includes(String(raw.action)) ||
    canonical(raw.context) !== canonical(host.context) ||
    !object(raw.before) ||
    typeof raw.handler !== 'string' ||
    !Array.isArray(raw.blockers)
  )
    throw Error('Invalid local service plan.');
  const { digest, ...body } = raw;
  if (hash(canonical(body)) !== digest) throw Error('Service plan digest differs.');
  return structuredClone(raw) as unknown as ServicePlan;
}
export function serviceReceipt(host: ServiceHost, digest: string): ServiceReceipt | { state: 'absent' } {
  const db = journal(host.context);
  try {
    return stored(db, digest) ?? { state: 'absent' };
  } finally {
    db?.close();
  }
}
/** A cold PowerShell start on a loaded Windows machine took longer than the 15 s command bound (B-073, CI 2026-11-18);
 * the query only reads, so a longer bound costs nothing when it is fast. */
export const WINDOWS_IDENTITY_TIMEOUT_MS = 60000;
export async function processIdentity(
  pid: number,
  run: typeof command = command,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  if (!Number.isInteger(pid) || pid <= 0) return undefined;
  if (platform === 'win32') {
    const r = await run(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `try { $p = [Diagnostics.Process]::GetProcessById(${pid}); "$($p.StartTime.ToFileTimeUtc())|$($p.MainModule.FileName)" } catch { exit 1 }`,
      ],
      undefined,
      WINDOWS_IDENTITY_TIMEOUT_MS,
    );
    return r.status === 0 && r.out.trim() ? hash(r.out.trim()) : undefined;
  }
  const r = await run('ps', ['-p', String(pid), '-o', 'lstart=', '-o', 'args=']);
  return r.status === 0 && r.out.trim() ? hash(r.out.trim()) : undefined;
}
/** The running handler's identity never changes, so it is queried once per process (a cold PowerShell start on Windows
 * can approach the command bound; B-073). A failed query is not kept, so the next operation asks again. */
export function ownIdentity(query: (pid: number) => Promise<string | undefined> = processIdentity) {
  let known: string | undefined;
  return async () => (known ??= await query(process.pid));
}
export const handlerIdentity = ownIdentity();
/** B-589-T03, B-555-T05: NERV started again while an update is held under `fence`: on which version. */
export interface HeldStart {
  version: 'checked' | 'before';
  fence: number;
}
/** The steps of an update that change neither code, data nor service. */
const NOTHING_CHANGED = /^(backup|fetch|rehearse):/;
/** An unfinished operation that got no further than those; one just accepted counts too. */
export const changedNothing = (r: ServiceReceipt): boolean =>
  ['running', 'uncertain'].includes(r.state) && r.steps.every((s) => NOTHING_CHANGED.test(s));
const mayBeHeldStart = (r: ServiceReceipt): boolean =>
  changedNothing(r) || (['running', 'uncertain'].includes(r.state) && r.steps.at(-1)!.startsWith('verify:'));
/**
 * The two starts the owner allows while an update is held whose own start is over (2026-12-31): the new version once its
 * health check passed, and the old one when the updater ended before the checkout. Undefined for every other state.
 */
async function heldStart(host: ServiceHost, r: ServiceReceipt, plan: ServicePlan): Promise<HeldStart | undefined> {
  if (plan.action !== 'update' || !mayBeHeldStart(r)) return undefined;
  if (!changedNothing(r))
    return r.health?.ok === true && r.health.commit === plan.nextRevision
      ? { version: 'checked', fence: r.fence }
      : undefined;
  // A pid the system gave to another program counts as gone; one whose identity cannot be read counts as the updater.
  if (processAlive(r.pid)) {
    const now = await (host.identity ?? processIdentity)(r.pid);
    if (!now || now === r.identity) return undefined;
  }
  return { version: 'before', fence: r.fence };
}
/** The start is the service manager's own, on that version, with the code, settings and database layout it had then. */
async function mayStartHeld(host: ServiceHost, start: HeldStart, r: ServiceReceipt, plan: ServicePlan) {
  const { nextRevision: _next, ...old } = plan;
  const before = start.version === 'before';
  const db = liveDatabase(join(host.context.home, 'nerv.sqlite'));
  try {
    const schema = Number(db.prepare('PRAGMA user_version').get()!.user_version);
    if (schema !== (before ? plan.before.schema : (r.rehearsal?.result?.schema ?? plan.before.schema))) return false;
  } finally {
    db.close();
  }
  return host.authorizedStart!(before ? old : plan);
}
/**
 * A retained resource fences ordinary startup. Only the exact manager-owned start already recorded by its live handler
 * can pass, and the two of `heldStart`, which it returns.
 */
export async function assertServiceStartup(host: ServiceHost, managedStart = false): Promise<HeldStart | undefined> {
  const db = journal(host.context);
  if (!db) return undefined;
  let snapshot: ServiceReceipt | undefined, plan: ServicePlan | undefined, again: HeldStart | undefined;
  try {
    if (!held(db)) return undefined;
    const owner = db.prepare('SELECT * FROM resource WHERE id=1').get()!;
    snapshot = stored(db, String(owner.digest));
    if (!snapshot || snapshot.fence !== owner.fence || snapshot.nonce !== owner.nonce || snapshot.pid !== owner.pid)
      throw Error('Lifecycle ownership requires reconciliation.');
    const unresolved = 'Lifecycle operation is unresolved; inspect its receipt before startup.';
    const starting = snapshot.state === 'running' && snapshot.steps.at(-1) === 'start:started';
    if (!managedStart || !host.authorizedStart || !(starting || mayBeHeldStart(snapshot))) throw Error(unresolved);
    const row = db.prepare('SELECT plan FROM operations WHERE digest=?').get(snapshot.digest) as { plan: string };
    plan = planOf(JSON.parse(row.plan), host);
    if (!starting) {
      again = await heldStart(host, snapshot, plan);
      if (!again) throw Error(unresolved);
    }
  } finally {
    db.close();
  }
  if (
    !snapshot ||
    !plan ||
    // An update starts the candidate revision, whose lifecycle files may differ from the installed code that made the
    // plan; the live applying handler (identity below) checked its own handler at apply time and owns this start.
    (plan.action !== 'update' && plan.handler !== handler()) ||
    (again
      ? !(await mayStartHeld(host, again, snapshot, plan))
      : (await (host.identity ?? processIdentity)(snapshot.pid)) !== snapshot.identity ||
        !(await host.authorizedStart!(plan)))
  )
    throw Error('Lifecycle startup is not authorized by the live selected operation.');
  const check = journal(host.context)!;
  try {
    const owner = check.prepare('SELECT * FROM resource WHERE id=1').get();
    if (!owner) return undefined;
    const current = stored(check, snapshot.digest);
    if (
      !current ||
      canonical(current) !== canonical(snapshot) ||
      owner.digest !== snapshot.digest ||
      owner.fence !== snapshot.fence ||
      owner.nonce !== snapshot.nonce ||
      owner.pid !== snapshot.pid
    )
      throw Error('Lifecycle startup ownership changed.');
  } finally {
    check.close();
  }
  return again;
}
/** The OS service manages only the user's default data folder (every lifecycle host refuses another profile), so a
 * command on another folder, such as a test's temporary home, never reads the service journal (B-365, B-273: an
 * unresolved live update failed every local CLI test). The folder is compared by identity, so a symlink or another
 * case of ~/.nerv stays fenced; `actsOnService` keeps the fence for the legacy `nerv service` actions, which drive the
 * one OS service whatever folder they are given. `passes` lets the command through that resolves what is held (B-488). */
export async function guardLocalService(
  home: string,
  managedStart = false,
  actsOnService = false,
  passes?: (host: ServiceHost) => boolean,
  /** B-555-T05: NERV itself may not start: called before the refusal. */
  refused?: (host: ServiceHost) => Promise<void>,
  /** B-589-T03: NERV starts although an update is held. */
  started?: (host: ServiceHost, start: HeldStart) => void,
): Promise<void> {
  const serviceHome = resolve(join(homedir(), '.nerv'));
  if (process.platform !== 'darwin' && process.platform !== 'linux' && process.platform !== 'win32') return;
  const own = sameFolder(home, serviceHome);
  if ((!own && !actsOnService) || !present(join(homedir(), '.nerv-lifecycle'))) return;
  const host =
    process.platform === 'win32'
      ? windowsServiceHost(serviceHome)
      : process.platform === 'linux'
        ? linuxServiceHost(serviceHome)
        : macServiceHost(serviceHome);
  if (passes?.(host)) return;
  const start = await assertServiceStartup(host, managedStart && own).catch(async (error: unknown) => {
    if (managedStart && own) await refused?.(host);
    throw error;
  });
  if (start?.version === 'before') releaseUntouched(host, start.fence);
  if (start?.version === 'checked') leaveUncertain(host, start.fence);
  if (start) started?.(host, start);
}
function sameFolder(a: string, b: string): boolean {
  if (resolve(a) === resolve(b)) return true;
  try {
    const x = statSync(a),
      y = statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch (e) {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return false;
    throw e;
  }
}
export async function waitFor(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw Error('Service outcome is unconfirmed; inspect the retained receipt.');
}

/** Node's folder first on the child's PATH, joined with the platform separator: ':' on Windows broke the first entry,
 * so schtasks was not found and every lifecycle command failed there (B-080). */
export function childPath(
  nodeDir: string,
  path: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string {
  const separator = platform === 'win32' ? ';' : ':';
  return path ? nodeDir + separator + path : nodeDir;
}
/** The environment a lifecycle command gets: a short allowlist, plus the user session bus that `systemctl --user` needs
 * (without XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS it found no bus on a real Linux host, B-085), Node first on PATH. */
export function childEnv(
  source: Record<string, string | undefined>,
  nodeDir: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = Object.fromEntries(
    ['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG', 'LC_ALL', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']
      .filter((k) => source[k] !== undefined)
      .map((k) => [k, source[k]]),
  );
  env.PATH = childPath(nodeDir, env.PATH, platform);
  return env;
}
export interface Result {
  status: number | null;
  out: string;
  err: string;
}
const OUTPUT_BOUND = 1048576;
/** B-555-T02: the command was given up on, so it may still be running and changing files. */
export class CommandUnfinished extends Error {}
/** Stopped at its time limit, as a command on a busy machine. */
export class CommandTimedOut extends CommandUnfinished {}
/**
 * Run a lifecycle command with a time and output bound. `line`, when given, reduces each line of standard output as it
 * arrives, and only what it keeps counts against the bound (B-362).
 */
export async function command(
  program: string,
  args: string[],
  cwd?: string,
  timeout = 15000,
  extra: Record<string, string> = {},
  line?: (line: string) => string,
): Promise<Result> {
  const env: Record<string, string | undefined> = {
    ...childEnv(process.env, dirname(process.execPath)),
    ...extra,
  };
  if (program === 'git' && isRemoteGitArgs(args)) {
    const r = await runRemoteGitAsync(args, {
      cwd,
      env,
      timeoutMs: timeout,
      outputBound: OUTPUT_BOUND,
      ...(line ? { line } : {}),
    });
    if (r.timedOut) throw new CommandTimedOut('Lifecycle command timed out; effects remain uncertain.');
    if (r.outputExceeded)
      throw new CommandUnfinished(`Lifecycle command output exceeded its bound: ${[program, ...args].join(' ')}.`);
    if (r.spawnError !== undefined) throw Error('Lifecycle command could not start.');
    return { status: r.status, out: r.out, err: r.err };
  }
  return new Promise((done, fail) => {
    const child = spawn(program, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '',
      err = '',
      partial = '',
      bytes = 0;
    const timer = setTimeout(() => {
      child.kill();
      fail(new CommandTimedOut('Lifecycle command timed out; effects remain uncertain.'));
    }, timeout);
    /** False once the output passed its bound: the command is stopped and named (B-362). */
    const within = (more: number) => {
      bytes += more;
      if (bytes + Buffer.byteLength(partial) <= OUTPUT_BOUND) return true;
      child.kill();
      clearTimeout(timer);
      fail(new CommandUnfinished(`Lifecycle command output exceeded its bound: ${[program, ...args].join(' ')}.`));
      return false;
    };
    // B-586-T03: first of all: with no file number left the child has no streams, and this error comes a moment later.
    child.on('error', () => {
      clearTimeout(timer);
      fail(Error('Lifecycle command could not start.'));
    });
    if (line) child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (b: Buffer | string) => {
      if (!line) {
        if (within(b.length)) out += b;
        return;
      }
      const lines = (partial + b).split('\n');
      partial = lines.pop()!;
      const kept = lines.map((l) => line(l) + '\n').join('');
      if (within(Buffer.byteLength(kept))) out += kept;
    });
    child.stderr?.on('data', (b: Buffer) => {
      if (within(b.length)) err += b;
    });
    child.once('close', (status) => {
      clearTimeout(timer);
      if (line && partial) out += line(partial);
      done({ status, out, err });
    });
  });
}
const ROW = /^\s*(\d+)\s+(\d+)(?:\s+(\S+)\s+(.*))?$/;
const foregroundEntry = (comm: string | undefined, args: string | undefined) =>
  !!comm && (comm === 'node' || comm.endsWith('/node')) && FOREGROUND_ENTRY.test(args ?? '');
/**
 * The service's processes: NERV's own entries run by node, the manager's pid, and all their descendants. Every other
 * process keeps only its pid and parent as the list is read, so the read stays inside the command's bound whatever the
 * number of processes and the length of their arguments (B-362: 768 leaked test processes passed 1 MB).
 * B-289-T01: while the manager reports a pid, a NERV root outside its tree (a `node src/cli.ts serve` in another
 * folder) is not the service's: it is listed apart, with its folder, and the stop never waits for it.
 */
export async function serviceProcesses(
  run: typeof command,
  managerPid: number,
): Promise<{ pids: number[]; foreground: ForegroundRoot[] }> {
  const ps = await run('ps', ['-axo', 'pid=,ppid=,comm=,args='], undefined, undefined, undefined, (line) => {
    const m = ROW.exec(line);
    return !m ? '' : foregroundEntry(m[3], m[4]) ? line : m[1] + ' ' + m[2];
  });
  if (ps.status !== 0) throw Error('Process ownership could not be inspected.');
  const rows = ps.out.split('\n').flatMap((line) => {
    const m = ROW.exec(line);
    return m ? [{ pid: Number(m[1]), parent: Number(m[2]), root: foregroundEntry(m[3], m[4]) }] : [];
  });
  const tree = (roots: Iterable<number>) => {
    const ids = new Set(roots);
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of rows)
        if (ids.has(r.parent) && !ids.has(r.pid)) {
          ids.add(r.pid);
          changed = true;
        }
    }
    return ids;
  };
  const roots = rows.filter((r) => r.root).map((r) => r.pid);
  if (!managerPid) return { pids: [...tree(roots)].sort((a, b) => a - b), foreground: [] };
  const service = tree([managerPid]);
  const outside = roots.filter((pid) => !service.has(pid) && !roots.some((o) => o !== pid && tree([o]).has(pid)));
  const foreground: ForegroundRoot[] = [];
  for (const pid of outside) foreground.push({ pid, folder: await processFolder(run, pid) });
  return { pids: [...service].sort((a, b) => a - b), foreground };
}
/**
 * F-117-T03: dist/web was built for another commit than the checkout's HEAD: the stamp the build writes
 * (dist/web/build-commit, tools/build-stamp.mjs) names another commit. No stamp, or a HEAD that cannot be read, is
 * unknown, not stale (a missing build has its own blocker).
 */
export async function staleBuild(source: string, git: (args: string[]) => Promise<string>): Promise<boolean> {
  try {
    const built = readFileSync(join(source, 'dist/web/build-commit'), 'utf8').trim();
    const head = (await git(['rev-parse', 'HEAD'])).trim();
    return /^[a-f0-9]{40}$/.test(built) && /^[a-f0-9]{40}$/.test(head) && built !== head;
  } catch {
    return false;
  }
}
export interface ForegroundRoot {
  pid: number;
  folder: string;
}
/** A process's working folder: lsof, or /proc on Linux; 'an unknown folder' when neither answers. */
async function processFolder(run: typeof command, pid: number): Promise<string> {
  try {
    const r = await run('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn']);
    const folder =
      r.status === 0
        ? r.out
            .split('\n')
            .find((l) => l.startsWith('n'))
            ?.slice(1)
        : undefined;
    if (folder) return folder;
  } catch {
    /* try /proc */
  }
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return 'an unknown folder';
  }
}
/** Public keys follow baseKey's mode644 convention; private credentials and matching key identity remain mandatory. */
export function serviceProfileIdentity(c: ServiceContext): string {
  for (const name of ['config.json', 'token', 'base-key']) safe(join(c.home, name), c.uid, true);
  safe(join(c.home, 'base.pub'), c.uid);
  const token = readFileSync(join(c.home, 'token'), 'utf8').trim();
  if (readToken(c.home) !== token || process.env.NERV_PORT !== undefined || process.env.NODO_PORT !== undefined)
    throw Error('Service lifecycle requires persistent configuration and token, without runtime overrides.');
  const pub = readFileSync(join(c.home, 'base.pub'), 'utf8').trim(),
    key = createPrivateKey(readFileSync(join(c.home, 'base-key'), 'utf8'));
  if (createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64') !== keyIdentity(pub))
    throw Error('Base private/public identity mismatch.');
  readConfig(c.home);
  return hash(
    canonical({
      config: hash(readFileSync(join(c.home, 'config.json'))),
      token: hash(token),
      privateKey: hash(readFileSync(join(c.home, 'base-key'))),
      publicKey: hash(readFileSync(join(c.home, 'base.pub'))),
    }),
  );
}
/**
 * B-539: the binary to check for a Node path. Homebrew's opt/<formula> is a link on purpose: it must belong to this user
 * or root and lead into the same Homebrew's Cellar. Every other path is checked as it is, so a link is refused.
 */
function nodeBinary(node: string, uid: number): string {
  const [, prefix, formula] = /^(.+)\/opt\/([^/]+)\/bin\/node$/.exec(node) ?? [];
  if (!prefix || !formula) return node;
  const link = lstatSync(join(prefix, 'opt', formula));
  if (!link.isSymbolicLink()) return node;
  const actual = realpathSync(node);
  if ((link.uid !== uid && link.uid !== 0) || !actual.startsWith(join(prefix, 'Cellar') + '/'))
    throw Error('The Homebrew link to Node requires review.');
  return actual;
}
/**
 * Checks Node version, Node/CLI executable readiness, and non-interactive service environment
 * before install, start, or update.
 */
export async function checkServicePrerequisites(
  c: ServiceContext,
  run: typeof command = command,
  options: { session?: boolean } = {},
): Promise<ServicePrerequisites> {
  const issues: string[] = [];
  let requiredNode = '>=24.0.0';
  try {
    const pkg = JSON.parse(readFileSync(join(c.source, 'package.json'), 'utf8')) as {
      engines?: { node?: unknown };
    };
    if (typeof pkg.engines?.node === 'string' && pkg.engines.node.trim()) {
      requiredNode = pkg.engines.node.trim();
    } else {
      issues.push('Source package.json must declare a valid engines.node range.');
    }
  } catch {
    issues.push('Source package.json could not be read for Node prerequisite check.');
  }

  let executableOk = true;
  let nodeVersion: string | null = null;
  try {
    const binary = nodeBinary(c.node, c.uid);
    safe(binary, c.uid);
    const stat = lstatSync(binary);
    if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o111) === 0)) {
      executableOk = false;
      issues.push('Configured Node binary is not a regular executable file.');
    }
  } catch {
    executableOk = false;
    issues.push('Configured Node executable failed ownership, permission or canonical path checks.');
  }
  if (!existsSync(join(c.source, 'src/cli.ts'))) {
    executableOk = false;
    issues.push('NERV CLI entrypoint src/cli.ts is missing from the selected source.');
  }

  const versionResult = await run(c.node, [...NODE_FLAGS, '--version']).catch(() => ({
    status: -1,
    out: '',
    err: '',
  }));
  if (versionResult.status !== 0) {
    executableOk = false;
    issues.push('Configured Node executable failed non-interactive startup.');
  } else {
    nodeVersion = versionResult.out.trim() || null;
    if (!nodeVersion || !engineSatisfied(requiredNode, nodeVersion)) {
      issues.push(`Node ${nodeVersion ?? 'unknown'} does not satisfy required ${requiredNode}.`);
    }
  }

  const pathsCanonical =
    isAbsolute(c.node) &&
    isAbsolute(c.source) &&
    isAbsolute(c.home) &&
    !/[\r\n\0]/.test(c.node) &&
    !/[\r\n\0]/.test(c.source) &&
    !/[\r\n\0]/.test(c.home);
  const sessionOk =
    options.session !== undefined
      ? options.session
      : (await run('launchctl', ['print', 'gui/' + c.uid]).catch(() => ({ status: -1, out: '', err: '' }))).status ===
        0;
  const nonInteractiveOk = pathsCanonical && sessionOk && versionResult.status === 0;
  if (!pathsCanonical || !sessionOk) {
    issues.push('Non-interactive service environment is unavailable (canonical paths or user service session failed).');
  }

  return {
    ok: issues.length === 0,
    nodeVersion,
    requiredNode,
    executableOk,
    nonInteractiveOk,
    issues,
  };
}
/** The Node range a candidate declares must be the plain `>=X.Y.Z` form and be met by the service's own runtime. */
function engineSatisfied(range: unknown, version: string): boolean {
  const need = typeof range === 'string' ? /^>=(\d+)\.(\d+)\.(\d+)$/.exec(range.trim()) : null,
    have = /^v(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!need || !have) return false;
  for (let i = 1; i <= 3; i++) if (Number(have[i]) !== Number(need[i])) return Number(have[i]) > Number(need[i]);
  return true;
}
/**
 * Admission of an update, before any effect. The pin must be a commit that descends from the installed revision
 * (never a downgrade or another line). One that changes only documentation needs nothing more. Any other must carry
 * the reader entry the rehearsal runs and declare a Node range this runtime meets. This admits the attempt, not the data: the journaled rehearsal then
 * runs the candidate's reader on the operation's backup and can still refuse it.
 */
export async function compatibleServiceRevision(
  c: ServiceContext,
  revision: string,
  run: typeof command = command,
): Promise<boolean> {
  if (!/^[a-f0-9]{40}$/.test(revision)) return false;
  const db = liveDatabase(databasePath(c.home));
  let schema: number;
  try {
    schema = Number(db.prepare('PRAGMA user_version').get()!.user_version);
  } finally {
    db.close();
  }
  if (schema < UPGRADE_CONTRACT.minimumServiceSchema || schema > SERVICE_READER_SCHEMA) return false;
  const git = (args: string[]) => run('git', ['-C', c.source, ...args]);
  // The pin must be a commit (a tag object would check out as another id) that contains the installed revision.
  const kind = await git(['cat-file', '-t', revision]);
  if (kind.status !== 0 || kind.out.trim() !== 'commit') return false;
  if ((await git(['merge-base', '--is-ancestor', 'HEAD', revision])).status !== 0) return false;
  const diff = await git(['diff', '--no-renames', '--name-only', '-z', 'HEAD', revision, '--']);
  if (diff.status !== 0) return false;
  if (
    diff.out
      .split('\0')
      .filter(Boolean)
      .every((path) => path.startsWith('docs/') || path === 'README.md')
  )
    return true;
  if ((await git(['cat-file', '-e', revision + ':' + READER_ENTRY])).status !== 0) return false;
  const manifest = await git(['show', revision + ':package.json']),
    runtime = await run(c.node, ['--version']);
  if (manifest.status !== 0 || runtime.status !== 0) return false;
  try {
    return engineSatisfied((JSON.parse(manifest.out) as { engines?: { node?: unknown } }).engines?.node, runtime.out);
  } catch {
    return false;
  }
}

/** The files a lifecycle operation reads, and the command that creates each (B-084: a raw ENOENT before). */
const SERVICE_HOME_FILES: [string, string][] = [
  ['config.json', 'nerv init'],
  ['token', 'nerv init'],
  ['base-key', 'nerv base pubkey'],
  ['base.pub', 'nerv base pubkey'],
  ['nerv.sqlite', 'nerv doctor'],
];
export function requireServiceHome(home: string): void {
  if (!present(home)) {
    throw Error(
      `NERV data home ${home} does not exist yet; nothing was changed. Initialize it first (for example: nerv setup or nerv doctor).`,
    );
  }
}
/** The files a lifecycle plan reads (B-084), checked when planning only: the startup guard builds a host for every
 * command, so a host must not demand the key `nerv base pubkey` is about to create (B-092). */
export function requireServiceFiles(home: string): void {
  requireServiceHome(home);
  const missing = SERVICE_HOME_FILES.filter(([name]) => !present(join(home, name)));
  if (missing.length)
    throw Error(
      `NERV data home ${home} is not fully initialized (missing ${missing.map(([n]) => n).join(', ')}); nothing was changed. ` +
        `Create them first: ${[...new Set(missing.map(([, c]) => c))].join(', then ')}.`,
    );
}

export { applyService, releaseService, releaseObservedService, recoverServiceUpdate } from './node-lifecycle-apply.ts';
export { macRegistrationMatches, macServiceHost, macServiceAdapter } from './node-lifecycle-mac.ts';
export { linuxServiceHost, linuxServiceAdapter } from './node-lifecycle-linux.ts';
export { windowsRegistrationMatches, windowsServiceHost, windowsServiceAdapter } from './node-lifecycle-windows.ts';
