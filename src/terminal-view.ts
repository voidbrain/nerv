/** F-174-T02: what `GET /api/terminals` tells the page, with no server code behind it so the web build can read it. */

/** Why no terminal opens on this base: nothing guards the protected folders yet, or node-pty is not installed. */
export type TerminalsOff = 'no-guard' | 'no-package';

export interface TerminalView {
  id: string;
  folder: string;
  label: string;
  started: string;
}

export interface TerminalList {
  /** null when terminals can be opened. */
  off: TerminalsOff | null;
  terminals: TerminalView[];
  /** `readOnly`: a protected folder (F-174-T29); the page never picks one by itself. */
  folders: { id: string; label: string; readOnly?: true }[];
  /** Primary checkouts whose `main` moved during a terminal since NERV started. */
  mainMoved: string[];
  max: number;
}
