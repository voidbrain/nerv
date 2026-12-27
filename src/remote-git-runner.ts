// B-447-T07, B-474: started by src/remote-git.ts. Runs git in its own process group on POSIX (or stops its tree with
// `taskkill /T /F` on Windows) so a timeout stops transport children (ssh, upload-pack) too. Output passes through this
// program so the caller waits for it alone, never for inherited pipes held by git's children. A failing or missing
// `taskkill` falls back to killing git directly. The tree also goes on SIGTERM/SIGINT, or when stdin closes (the parent
// died inside the limit).
import { spawn, spawnSync } from 'node:child_process';
import { SPAWN_ERROR_EXIT, TIMEOUT_EXIT } from './remote-git-exits.ts';

const [limit, watchStdin, win, taskkill, ...args] = JSON.parse(process.argv[2]!) as [
  number,
  boolean,
  boolean,
  string,
  ...string[],
];
process.stdout.on('error', () => undefined);
process.stderr.on('error', () => undefined);
const child = spawn('git', args, { stdio: ['ignore', 'pipe', 'pipe'], detached: !win });
let done = false;

function killTree(): void {
  if (child.pid === undefined) return;
  if (win) {
    const r = spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
    if (r.error || r.status !== 0) child.kill('SIGKILL');
    return;
  }
  // More than once: a child that git was just starting is not in the group yet when the first signal goes out. The group
  // keeps its number while git itself is not collected, which this program does only after this loop.
  for (let round = 0, gone = 0; round < 25 && gone < 2; round++) {
    try {
      process.kill(-child.pid, 'SIGKILL');
      gone = 0;
    } catch {
      gone++;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  child.kill('SIGKILL');
}

function stop(code: number): void {
  if (done) return;
  done = true;
  clearTimeout(timer);
  killTree();
  process.exit(code);
}

const timer = setTimeout(() => stop(TIMEOUT_EXIT), limit);
process.on('SIGTERM', () => stop(143));
process.on('SIGINT', () => stop(130));
if (watchStdin) {
  process.stdin.on('end', () => stop(143));
  process.stdin.on('error', () => stop(143));
  process.stdin.resume();
}

function finish(code: number): void {
  if (done) return;
  done = true;
  clearTimeout(timer);
  if (watchStdin) process.stdin.destroy();
  process.exitCode = code;
}

child.on('error', (e) => {
  if (!done) process.stderr.write(e.message);
  finish(SPAWN_ERROR_EXIT);
});
// With no file number left the child has no streams (B-586-T03).
child.stdout?.pipe(process.stdout);
child.stderr?.pipe(process.stderr);
child.on('close', (code) => finish(code ?? 1));
