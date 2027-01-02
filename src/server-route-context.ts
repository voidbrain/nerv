import type { PrintChoices } from './model-view.ts';
import type { PhoneBase, QrEncoder } from './pairing-qr.ts';
import type { AppsApi } from './apps-api.ts';
import type { NativeAuth } from './native-auth.ts';
import type { Terminals } from './terminals.ts';
import type { HostNames } from './host-check.ts';
import type { UpdateAvailability } from './update-availability.ts';
import type { ManualUpdateDeps, ManualUpdateResult } from './manual-update.ts';
import type { AutoUpdatePolicy, AutoUpdateSchemaCheck } from './update-policy.ts';
import type { UpdateControl } from './server-update.ts';
import type { ServiceHost } from './node-lifecycle-execution.ts';
import type { DatabaseConnections } from './database-connections.ts';
import type { Databases } from './database.ts';
import type { FileSave } from './files-view.ts';
import type { FileRoots } from './files.ts';
import type { GitApi } from './git-routes.ts';
import type { Recorder } from './joined-record.ts';
import type { IncomingMessage, RequestListener } from 'node:http';
import type { StoreApi } from './runtime.ts';
import type { SessionBook } from './session-book.ts';
import type { DeviceBook, PairingCodes } from './device-book.ts';
import type { DashboardFeed } from './dashboard-feed.ts';
import type { LastLines } from './last-lines.ts';
import type { buildInfo } from './build.ts';
import type { createUpdateHandlers } from './server-update.ts';

/** What `makeServer` is given. */
export type ServerOptions = {
  webRoot?: string;
  language?: string;
  timeZone?: string;
  base?: { id: string; name: string };
  tls?: { key: Buffer; cert: Buffer };
  native?: { auth: NativeAuth; fingerprint: string; port: number; webPort: number; panelPort?: number };
  loginCodeTtlMs?: number;
  sessionTtlMs?: number;
  onStop?: () => void;
  updateCheck?: (options: { channel: string; refresh: boolean }) => Promise<UpdateAvailability>;
  lifecycleHost?: () => ServiceHost;
  startUpdater?: ManualUpdateDeps['startUpdater'];
  /** B-123: where the outside updater leaves its status for `GET /api/update/status`. */
  updaterHome?: string;
  /** F-121-T12: the data home whose print library takes a model dropped on the page. */
  printHome?: string;
  /** F-121-T13: what its Print window offers; it asks the printer. */
  printChoices?: () => Promise<PrintChoices>;
  manualUpdate?: (input: { channel?: string; revision?: string }) => Promise<ManualUpdateResult>;
  updatePolicy?: AutoUpdatePolicy;
  saveUpdatePolicy?: (policy: AutoUpdatePolicy) => AutoUpdatePolicy | Promise<AutoUpdatePolicy>;
  checkSchemaSafety?: (revision?: string) => Promise<AutoUpdateSchemaCheck> | AutoUpdateSchemaCheck;
  readUpdatePolicy?: () => AutoUpdatePolicy;
  exposeUpdateControl?: (control: UpdateControl) => void;
  /** B-113: where dashboard sessions are kept (hashed) across restarts; memory only when absent. */
  sessionFile?: string;
  /** F-118: where paired devices are kept (hashed); memory only when absent. */
  deviceFile?: string;
  /** F-130-T59: the signed-in browsers; without it they last as long as the service runs. */
  browserFile?: string;
  /** F-118: the clock for paired devices and pairing codes; tests move it. */
  clock?: () => number;
  /** F-118-T05: the QR encoder for pairing links; the vendored one by default (tests pass a double). */
  qrEncoder?: QrEncoder;
  /**
   * B-128: the address a phone opens (config phone.url, else this machine's tailnet name), used when Settings asks from
   * a loopback page; none by default (tests inject one; Tailscale never runs in tests).
   */
  phoneBase?: PhoneBase;
  /** Health sampling interval (F-103-T01 default 60 s); tests shorten it. */
  healthSampleIntervalMs?: number;
  /** F-170-T06: the harness work-usage store whose allowance snapshots feed the header's usage rings. */
  usageStore?: string;
  /** B-287: the names this base serves besides loopback and IP literals; none by default (tests inject them). */
  hostNames?: HostNames;
  /** F-172-T03: a refused cross-site request (a browser page's shape, not a stale session) is an attack signal. */
  onAttack?: (detail: string) => void;
  /** F-130-T59: an outdated half of a browser's sign-in came back and the sign-in was ended: the browser's name. */
  onOldSignIn?: (name: string) => void;
  /** F-174-T24: the owner's SSH config, read only when a host is added; none by default, so no test reads it. */
  sshConfig?: string;
  /** F-256-T14: the live index's clones of the projects, read for the rules map; none by default, so no test reads them. */
  indexClones?: string;
  /** F-174-T13: what the Coding page's Files window may show; without it there is none. */
  files?: () => FileRoots;
  /** B-655: selects a path in Finder on this Mac; none by default, so no test opens the real one. */
  finder?: (path: string) => Promise<void>;
  /** F-174-T15: the ledger of what is saved there; without it nothing is. */
  fileSaves?: Recorder<FileSave>;
  /** F-174-T18: the SQLite databases the Coding page may read. */
  databases?: Databases;
  /** F-174-T79: the saved connections of the Database window; none by default, so no test reaches the owner's Keychain. */
  connections?: () => DatabaseConnections;
  /** F-174-T16: the projects of the Coding page's Git window, and the ledger of what it does there. */
  git?: GitApi;
  /** F-174-T02: the terminals of the Coding page; none by default. The listener that takes them ends them. */
  terminals?: Terminals;
  /** F-265-T03: the Apps page's list; the owner's listener only, never the native companion's. */
  apps?: AppsApi;
};

/** What one request carries into a route module: the request, who is asking and the server's shared state. */
export interface RouteContext {
  store: StoreApi;
  options: ServerOptions;
  req: IncomingMessage;
  res: Parameters<RequestListener>[1];
  url: URL;
  path: string;
  host: string | undefined;
  reply: (status: number, value: unknown) => void;
  body: (req: IncomingMessage, limit?: number) => Promise<Record<string, unknown>>;
  /** This sign-in may open the Files window now: it is on, and the owner's own page or phone asks. */
  filesReady: () => boolean;
  /** The admin token itself, not a session or a device. */
  root: boolean;
  admin: boolean;
  bearer: string;
  sessions: SessionBook;
  devices: DeviceBook;
  /** F-130-T59: the browsers that stay signed in (src/browser-sign-in.ts). */
  browsers: DeviceBook;
  pairing: PairingCodes;
  loginCodes: Map<string, number>;
  /** The owner's own sign-in, the dashboard or a paired device; none for the admin token that programs hold. */
  ownSignIn: () => { bearer: string; device: string; deviceId: string } | undefined;
  dropExpired: () => void;
  codeTtl: number;
  sessionTtl: number;
  fromIndex: <T>(route: string, key: string, read: () => Promise<T>) => Promise<T>;
  waitsForIndex: () => string | null;
  usageStore: () => string;
  lastLines: LastLines;
  feed: DashboardFeed | undefined;
  statusUpdate: ReturnType<typeof createUpdateHandlers>['statusUpdate'];
  build: ReturnType<typeof buildInfo>;
  /** Open job output streams and polls of /api/status, shared by every request. */
  counters: { outputStreams: number; statusPollCount: number };
}
