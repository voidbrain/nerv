// B-447-T07, B-474: started by src/remote-git.ts. Runs git in its own process group on POSIX (or stops its tree with
// `taskkill /T /F` on Windows) so a timeout stops transport children (ssh, upload-pack) too. Output passes through this
// program so the caller waits for it alone, never for inherited pipes held by git's children. A failing or missing
// `taskkill` falls back to killing git directly. The tree also goes on SIGTERM/SIGINT, or when stdin closes (the parent
// died inside the limit). With `graceMs` git is first asked to end, so that it takes its lock files away.
// Plain JavaScript, no types and no import of NERV's own: a computer that has no NERV yet runs this same text
// (REMOTE_GIT_PROGRAM, src/node-bootstrap-execution.ts).
import { spawn, spawnSync } from 'node:child_process';

const { limitMs, graceMs, watchStdin, win, taskkill, timeoutExit, spawnErrorExit, args } = JSON.parse(
  process.argv.at(-1) ?? '',
);
process.stdout.on('error', () => undefined);
process.stderr.on('error', () => undefined);
const child = spawn('git', args, { stdio: ['ignore', 'pipe', 'pipe'], detached: !win, windowsHide: true });
let done = false;

function killTree() {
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

function stop(code = 1) {
  if (done) return;
  done = true;
  clearTimeout(timer);
  const end = () => {
    killTree();
    process.exit(code);
  };
  if (win || !graceMs || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return end();
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // It has ended meanwhile.
  }
  child.once('exit', end);
  setTimeout(end, graceMs);
}

const timer = setTimeout(() => stop(timeoutExit), limitMs);
process.on('SIGTERM', () => stop(143));
process.on('SIGINT', () => stop(130));
if (watchStdin) {
  process.stdin.on('end', () => stop(143));
  process.stdin.on('error', () => stop(143));
  process.stdin.resume();
}

function finish(code = 1) {
  if (done) return;
  done = true;
  clearTimeout(timer);
  if (watchStdin) process.stdin.destroy();
  process.exitCode = code;
}

child.on('error', (e) => {
  if (!done) process.stderr.write(e.message);
  finish(spawnErrorExit);
});
// With no file number left the child has no streams (B-586-T03).
child.stdout?.pipe(process.stdout);
child.stderr?.pipe(process.stderr);
child.on('close', (code) => finish(code ?? 1));
