/** F-174-T02: what `GET /api/terminals` tells the page, with no server code behind it so the web build can read it. */

import type { FreshAdvice } from './session-fresh.ts';

/** Why no terminal opens on this base: nothing guards the protected folders yet, or node-pty is not installed. */
export type TerminalsOff = 'no-guard' | 'no-package';

/** F-174-T05: what an agent's terminal says about itself (src/terminal-status.ts); `line` is redacted. */
export interface AgentSays {
  /** `quiet`: it writes nothing, which does not say why; `waiting`: it gave a sign that it asks its owner; `ended`: the shell is back. */
  state: 'working' | 'quiet' | 'waiting' | 'ended';
  /** Quiet since when, in milliseconds since 1970. */
  since?: number;
  line?: string;
  /** F-174-T38: selected code stands at its prompt, pasted by the owner's press and not sent yet. */
  pasted?: true;
}

/** F-174-T38: what a version of a text is called; `disk`: as it is on disk now; `unsaved`: as in the editor. */
export interface CodeVersion {
  name?: string;
  commit?: string;
  state?: 'disk' | 'unsaved';
}
/** F-174-T38: selected lines, whole, on their way to an agent window. */
export interface SelectedCode {
  file: string;
  firstLine: number;
  lastLine: number;
  /** Missing when it is more than an agent gets (`selectionFits`). */
  text?: string;
  version: CodeVersion;
  /** In a comparison: which side they are on, and the other one. */
  compare?: { side: 'left' | 'right'; against: CodeVersion };
  /** Where they were selected. */
  from: 'file' | 'changes' | 'compare';
}
export const SELECTION_LINES = 400;
export const SELECTION_KB = 32;
/** Whether selected lines go with their text. */
export const selectionFits = (text: string): boolean =>
  text.split('\n').length <= SELECTION_LINES && new TextEncoder().encode(text).length <= SELECTION_KB * 1024;

/** F-174-T43: what an agent window is connected with, by the owner's press; empty while it is not. */
export interface TalkView {
  with?: { id: string; at: string; messages: number; limit: number };
  /** Its agent asks for a connection. */
  wish?: true;
}

export interface TerminalView {
  id: string;
  folder: string;
  /** F-174-T66: the way from `folder` to the one it was opened in from the Files window; none is `folder` itself. */
  within?: string;
  label: string;
  started: string;
  /** The agent it was opened for (src/terminal-agents.ts); none is a plain shell. */
  agent?: string;
  /** F-174-T51: the ID of its agent's conversation, which NERV chose; Reopen continues that one. */
  conversation?: string;
  /** F-174-T51: it was asked to continue a conversation that its program no longer finds. */
  gone?: true;
  /** F-174-T25: the label of the saved SSH host it runs on; none runs on this Mac. */
  host?: string;
  /** F-174-T25: `ssh` runs, and the other side has not answered yet. */
  connecting?: true;
  says?: AgentSays;
  /** F-256-T49: whether its Claude conversation should start fresh, with the reasons in words; counts only, no text. */
  fresh?: FreshAdvice;
  /** F-174-T38: why selected code cannot be pasted there: it is not running, or it asks its owner a question. */
  shut?: 'starting' | 'asks';
  /** F-174-T41: an agent window that can be connected with another one. */
  talk?: TalkView;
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
  /** F-174-T66: as in `TerminalView`. */
  within?: string;
  agent?: string;
  /** F-174-T51: the ID of its agent's conversation, never its text. */
  conversation?: string;
  /** F-174-T25: the label of the saved SSH host its terminal ran on, for the header and for Reopen. */
  host?: string;
  /**
   * A window that is no terminal: the tree of files or one file (F-174-T13), or a database (F-174-T18), whose `path` is
   * missing while none is picked. `path` starts from the place `folder` names; for a tree they are the folder that was
   * opened last (F-174-T31), and `folder` is `files` while there is none. The Git window (F-174-T16) has no `path`.
   */
  show?: 'files' | 'file' | 'database' | 'git';
  path?: string;
  /** F-174-T31: missing for a window at its place, which it keeps in the other two. */
  state?: 'minimized' | 'maximized';
  /** F-174-T46: it was open in its own browser window, which the page offers again. */
  own?: true;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** F-174-T25: `ssh` refused the key of a saved host, so terminal `id` ended before it connected. NERV accepts none. */
export interface HostKeyTrouble {
  id: string;
  label: string;
  /** Its `Host` name in `~/.ssh/config`, for the owner's own `ssh`. */
  alias: string;
  /** `changed`: another key than the known one, or one that was revoked. */
  state: 'unknown' | 'changed';
  /** The unknown key; missing when it could not be read. */
  type?: string;
  fingerprint?: string;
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
  /** B-642: one of them is a folder for which macOS asks the owner, and it holds the read until the answer. */
  asks?: true;
  /** A match has a name that cannot be written safely at a prompt; it is left out. */
  unsafe: boolean;
  /** B-654: another folder with that name may be the one that was dropped, so the owner is asked. */
  unsure?: true;
}

export interface TerminalList {
  /** null when terminals can be opened. */
  off: TerminalsOff | null;
  terminals: TerminalView[];
  /**
   * `readOnly`: a protected folder (F-174-T29); the page never picks one by itself. `worktree`: Codex opens here. `done`:
   * its work is in main and nothing in it waits (F-174-T92), as far as the base has looked.
   */
  folders: { id: string; label: string; readOnly?: true; worktree?: true; done?: true }[];
  /**
   * F-174-T12: `install` is the command that installs a missing one. F-174-T51: `continues` for one that can continue a
   * conversation: it `says` when it no longer finds it, or is `silent` and opens an empty one.
   */
  agents: {
    id: string;
    name: string;
    install: string | null;
    worktreeOnly?: true;
    continues?: 'says' | 'silent';
    /** F-174-T64: names the guard knows that the installed program no longer holds; the other terminals go on. */
    gone?: string[];
  }[];
  /** F-174-T25: the labels of the saved SSH hosts a terminal can open on, besides this Mac. */
  hosts: string[];
  /** F-174-T25: the terminals that ended on a host's key since NERV started, the last ones only. */
  hostKeys?: HostKeyTrouble[];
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

/** Text frames the base sends over `/terminal` besides raw output bytes. */
export type TerminalSocketMessage =
  | { live: true }
  | { drawn: { readonly cols: number; readonly rows: number } | null }
  | { watch: { readonly cols: number; readonly rows: number } }
  | { typing: true }
  | { rejoining: boolean }
  | { inputLost: true }
  | { says: AgentSays }
  | { typed: false; line?: string }
  | { connected: true }
  | { gone: true }
  | { talk: true }
  | { exit: number | null };
