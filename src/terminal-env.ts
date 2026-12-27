import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { scrubAgentEnv } from './coding-agents.ts';
import { GUARDED_GIT } from './terminal-guard.ts';

/** The agents' own folders, beside what a coding job gets; NERV's secrets and variables never pass. */
const AGENT_CONFIG = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME'];
/** agy's shared server may run outside the guard; it listens on a changing port, so the profile cannot name it. */
const NO_AGY_SERVER = { AGY_ENABLE_SHARED_SERVER: '0' };
export function terminalEnv(env: NodeJS.ProcessEnv, unguarded = false): Record<string, string> {
  const out = scrubAgentEnv(env);
  for (const key of AGENT_CONFIG) if (typeof env[key] === 'string') out[key] = env[key];
  return { ...out, ...(!unguarded && { ...GUARDED_GIT, ...NO_AGY_SERVER }), TERM: 'xterm-256color' };
}

export const loginShell = (env: Record<string, string>): string =>
  env.SHELL && isAbsolute(env.SHELL) && existsSync(env.SHELL)
    ? env.SHELL
    : process.platform === 'darwin'
      ? '/bin/zsh'
      : '/bin/sh';
