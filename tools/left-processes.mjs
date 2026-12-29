#!/usr/bin/env node
// F-173-T11: what a session leaves running. `node tools/left-processes.mjs [worktree]` names the processes whose folder is
// the worktree (default: the current one) or inside it, one "<pid> <command> (<folder>)" per line, to stop by PID, never
// by pattern. It exits 1 when there are any, so a script can wait for none. Needs lsof (macOS, Linux).
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Processes from `lsof -d cwd -FpRcn` output: one { pid, parent, cwd, command } per process. */
export function parseLsof(text) {
  const found = [];
  for (const line of text.split('\n')) {
    const value = line.slice(1);
    if (line.startsWith('p')) found.push({ pid: Number(value), parent: 0, cwd: '', command: '' });
    else if (line.startsWith('R') && found.length) found.at(-1).parent = Number(value);
    else if (line.startsWith('c') && found.length) found.at(-1).command = value;
    else if (line.startsWith('n') && found.length) found.at(-1).cwd = value;
  }
  return found;
}

/** The processes whose folder is the worktree or inside it; never `self` nor what started it: the shell, the agent and
 * its terminal are the session, not something it left. */
export function leftProcesses(worktree, processes, self = process.pid) {
  const base = worktree.replace(/\/+$/, '');
  const parents = new Map(processes.map((p) => [p.pid, p.parent]));
  const session = new Set();
  for (let pid = self; pid > 0 && !session.has(pid); pid = parents.get(pid) ?? 0) session.add(pid);
  return processes.filter((p) => !session.has(p.pid) && (p.cwd === base || p.cwd.startsWith(`${base}/`)));
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
if (isMain()) {
  const tree = realpathSync(resolve(process.argv[2] ?? process.cwd()));
  const listed = execFileSync('lsof', ['-d', 'cwd', '-FpRcn'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const left = leftProcesses(tree, parseLsof(listed));
  for (const p of left) console.log(`${p.pid} ${p.command} (${p.cwd})`);
  console.log(left.length ? `${left.length} process(es) left in ${tree}: stop each by PID.` : 'No process left.');
  process.exitCode = left.length ? 1 : 0;
}
