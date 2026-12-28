/**
 * F-174-T12: the agents a terminal can start with, each on the subscription or account it is signed in with. The
 * commands are fixed here and set only this session's flags, no saved setting. Without their flags Codex, agy and
 * OpenCode may hand the work to a server outside the guard (docs/decisions/web-terminals.md, section 2).
 */
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import { toolDirs } from './coding-job.ts';
import { CODEX } from './terminal-guard.ts';

export interface TerminalAgent {
  id: string;
  name: string;
  program: string;
  /** What is typed into the shell. */
  line: string;
  install: string;
}

export const TERMINAL_AGENTS: readonly TerminalAgent[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    program: 'claude',
    // A sandbox of its own, switched on later, would stop its commands inside this one.
    line: `claude --settings '{"sandbox":{"enabled":false}}'`,
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
  },
  {
    id: 'codex',
    name: 'Codex',
    program: 'codex',
    line: CODEX.join(' '),
    install: 'npm install -g @openai/codex',
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    program: 'qwen',
    line: 'qwen',
    install: 'npm install -g @qwen-code/qwen-code',
  },
  {
    id: 'agy',
    name: 'agy',
    program: 'agy',
    line: 'agy --no-server',
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    program: 'opencode',
    line: 'opencode --standalone',
    install: 'brew install opencode',
  },
];

/** Where a program is on the service's PATH or in one of the usual tool folders. */
export function findProgram(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return [...(env.PATH ?? '').split(delimiter).filter(Boolean), ...toolDirs(env.HOME)]
    .map((folder) => join(folder, name))
    .find((path) => {
      try {
        accessSync(path, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

/** Whether a program is on the service's PATH or in one of the usual tool folders. */
export function hasProgram(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return findProgram(name, env) !== undefined;
}
