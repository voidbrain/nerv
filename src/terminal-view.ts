/** F-174-T02: what `GET /api/terminals` tells the page, with no server code behind it so the web build can read it. */

/** Why no terminal opens on this base: nothing guards the protected folders yet, or node-pty is not installed. */
export type TerminalsOff = 'no-guard' | 'no-package';

/** F-174-T05: what an agent's terminal says about itself (src/terminal-status.ts); `line` is redacted. */
export interface AgentSays {
  /** `quiet`: it writes nothing, which does not say why; `waiting`: it gave a sign that it asks its owner; `ended`: the shell is back. */
  state: 'working' | 'quiet' | 'waiting' | 'ended';
  /** Quiet since when, in milliseconds since 1970. */
  since?: number;
  line?: string;
}

export interface TerminalView {
  id: string;
  folder: string;
  label: string;
  started: string;
  /** The agent it was opened for (src/terminal-agents.ts); none is a plain shell. */
  agent?: string;
  says?: AgentSays;
  /** F-174-T72: held by the host without a record in this base; named with Close only and never shown. */
  unknown?: true;
  /** F-174-T72: held by a host of another protocol number; listed and closable only, never shown. */
  otherProtocol?: true;
  /** F-174-T73: opened without the guard: nothing is protected there. */
  unguarded?: true;
  /** F-174-T73: without the guard, and asked from elsewhere than its own Mac: listed and closable only, never shown. */
  elsewhere?: true;
}

/** F-174-T03: a window's place on one device, as fractions of the windows' area; its terminal may have ended since. */
export interface SavedWindow {
  id: string;
  folder: string;
  agent?: string;
  /** F-174-T13: a window that is no terminal: the tree of files, or one file, `path` from the place `folder` names. */
  show?: 'files' | 'file';
  path?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** F-174-T04: where a dropped file may lie. */
export interface DropAnswer {
  /** `text` is what to paste: the path as one word of the terminal's shell. */
  found: { label: string; text: string }[];
  /** The search stopped before it saw everything. */
  partial: boolean;
  /** Folders that could not be read, at most three: macOS protects Desktop, Downloads and Documents until the owner allows it. */
  unread: string[];
  /** Folders that did not answer, at most five; every other one was searched. */
  silent: string[];
  /** A match has a name that cannot be written safely at a prompt; it is left out. */
  unsafe: boolean;
}

export interface TerminalList {
  /** null when terminals can be opened. */
  off: TerminalsOff | null;
  terminals: TerminalView[];
  /** `readOnly`: a protected folder (F-174-T29); the page never picks one by itself. `worktree`: Codex opens here. */
  folders: { id: string; label: string; readOnly?: true; worktree?: true }[];
  /** F-174-T12: `install` is the command that installs a missing one. */
  agents: { id: string; name: string; install: string | null; worktreeOnly?: true }[];
  /** Primary checkouts whose `main` moved during a terminal since NERV started. */
  mainMoved: string[];
  /** F-174-T73: this page may open a terminal without the guard: it is on the base's own Mac, with the owner signed in. */
  mayUnguard?: true;
  max: number;
  /** F-174-T72: the host link dropped while the host may still live; entries stay while rejoining. */
  rejoining?: true;
  /** F-174-T72: a host of another protocol number still holds terminals; new openings are refused until it ends. */
  protocolMismatch?: true;
}
