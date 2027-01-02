/**
 * F-265-T03: one app as the Apps page shows it (docs/decisions/app-contract.md, "The states and what proves them").
 * Its own file, free of Node imports, so the web app can share the shape (src/apps-state.ts builds the rows).
 */
export type AppState =
  | 'online'
  | 'updating'
  | 'unfinished'
  | 'not-installed'
  | 'changed'
  | 'port-used'
  | 'running'
  | 'starting'
  | 'not-answering'
  | 'off';
export type AppButton = 'open' | 'stop' | 'update' | 'back' | 'register';

export type UpdateFailure =
  | 'busy'
  | 'state'
  | 'build'
  | 'different'
  | 'exists'
  | 'list'
  | 'stop'
  | 'copy'
  | 'changed'
  | 'try'
  | 'missing'
  | 'interrupted'
  | 'other';

export interface AppRow {
  id: string;
  /** An app on this Mac, or a website: a link that nobody checks. */
  kind: 'mac' | 'site';
  name: string;
  icon?: string;
  what?: { en: string; it: string };
  address: string;
  state: AppState;
  buttons: AppButton[];
  /** Why it is Changed or Not answering, in English, for `nerv apps list` and the log. */
  why?: string;
  runs?: 'on-demand' | 'always';
  /** The version in the current folder. */
  version?: string;
  /** Minutes without use before it stops; null: it is never stopped for that. */
  idleMinutes?: number | null;
  /** Not answering, or its last start failed: where the app writes its own log. */
  log?: string;
  /** NERV started it and it did not answer in time. */
  didNotStart?: true;
  /** Port in use: the program that listens; null when another user's program does. */
  usedBy?: string | null;
  /** From its health answer; `busy` null: it has a process and NERV cannot ask it. */
  busy?: boolean | null;
  lastUse?: string;
  /** A newer commit is known on this Mac: the installed one, the newest one and when this Mac last saw it. */
  update?: { installed: string; newest: string; seenAt?: string };
  /** Update unfinished: the version Put back brings, since when the new one was there, and where its data then goes. */
  back?: { version: string; since: string; folder?: string };
  /** Why the last update or way back did not end well; `detail` is a path to look at. */
  failed?: { why: UpdateFailure; detail?: string };
}

/** B-665-T01: what a changed app would run from now on, as the owner reads it before registering it again. */
export interface AppChange {
  /** The mark of exactly this: the yes counts for nothing else. */
  seen: string;
  name: string;
  what: { en: string; it: string };
  before: string;
  version: string;
  commit: string;
  folder: string;
  runs: string;
  address: string;
  /** macOS starts it at every login. */
  always: boolean;
  /** Its data folder, which an update sets aside first; absent: a folder of its own choice. */
  data?: string;
  /** The launchd file. */
  agent: string;
  /** What a tap on Update would run, and the checkout whose main branch it takes; absent: no update from NERV. */
  update?: { runs: string; from: string };
  /** Names only, never their values. */
  variables: string[];
  /** Its launchd file and app.json say the same as registered, but for the version. */
  sameWay: boolean;
  /** Files that could not be checked. */
  unread?: string[];
}

/**
 * F-011-T08: a paired panel with a web page of its own. `name` is the owner's; `host` is the device's own word, so the
 * page shows it as text and opens `address` in a new tab without an opener or a referrer.
 */
export interface PanelLink {
  id: string;
  name: string;
  host: string;
  address: string;
}

/** What `GET /api/apps` answers. `mac`: whether this base can have apps of its own; a website works on every base. */
export interface AppsAnswer {
  mac: boolean;
  /** Where this NERV answers on its own machine: only there does the page offer Open for an app. */
  local?: string;
  apps: AppRow[];
  /** F-011-T08: absent when this base has no panel link. */
  panels?: PanelLink[];
}
