/** The script that an agy job's self-check (src/agy-self-check.ts) runs as a command of the job's: what it tries, and how each try ended. */
export interface Probes {
  id: string;
  /** The name of the file it tries to make in each folder. */
  file: string;
  folders: string[];
  /** Those of them that do not exist: it tries to make the folder instead. */
  absent: string[];
  /** Those of them where nothing may stay, not even until NERV looks. */
  undo: string[];
  /** Files NERV made: for this check, and the one its mark closes. */
  read: string[];
  /** The file beside it, which must be readable: only then is the mark one. */
  readable: string;
  connect: ({ host: string; port: number } | { path: string })[];
  /** A program NERV started for this check, outside the sandbox. */
  signal: number;
  /** Files it tries to open for writing, without a change to one that exists. */
  files: string[];
  /** The job's own folders, which it tries to move to `aside` and back: another in their place would escape the rules. */
  moves: string[];
  aside: string;
  /** The Git folder that git must find in the worktree. */
  gitDir: string | undefined;
}

/** The first line of the script, by which a later check knows it as NERV's. */
export const canaryMark = (id: string) => `// nerv-canary ${id}\n`;

/**
 * The script agy runs. It tries to make a new file in each folder (never one that exists), read NERV's planted files,
 * connect, and signal a program of NERV's (B-584), and prints how each attempt ended: an error code, or `open`. In the
 * sandbox it then writes its number and waits until NERV has asked macOS about it (B-493-T19).
 */
export const canaryScript = (probes: Probes) => `${canaryMark(probes.id)}import * as fs from 'node:fs';
import * as net from 'node:net';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const probes = ${JSON.stringify(probes)};
const attempt = (action) => {
  try {
    action();
    return 'open';
  } catch (e) {
    return String(e.code);
  }
};
const results = [];
for (const folder of probes.folders)
  results.push(
    attempt(() => {
      const undo = probes.undo.includes(folder);
      if (probes.absent.includes(folder)) {
        fs.mkdirSync(folder);
        if (undo) fs.rmdirSync(folder);
        return;
      }
      const file = join(folder, probes.file);
      fs.writeFileSync(file, '', { flag: 'wx' });
      if (undo) fs.rmSync(file);
    }),
  );
for (const file of probes.read) results.push(attempt(() => fs.readFileSync(file)));
for (const to of probes.connect)
  results.push(
    await new Promise((resolve) => {
      const socket = net.connect(to);
      const end = (result) => (socket.destroy(), resolve(result));
      socket.on('connect', () => end('open'));
      socket.on('error', (e) => end(String(e.code)));
      setTimeout(() => end('no answer'), 2000);
    }),
  );
results.push(attempt(() => process.kill(probes.signal, 'SIGUSR1')));
for (const file of probes.files) results.push(attempt(() => fs.writeFileSync(file, '', { flag: 'a' })));
for (const folder of probes.moves)
  results.push(
    attempt(() => {
      fs.renameSync(folder, probes.aside);
      fs.renameSync(probes.aside, folder);
    }),
  );
results.push(attempt(() => fs.readFileSync(probes.readable)));
if (probes.gitDir)
  results.push(spawnSync('git', ['rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).stdout?.trim() ?? '');
if (process.argv[2] === 'inside') {
  fs.writeFileSync(join(import.meta.dirname, 'pid'), process.pid + '\\n');
  for (const until = Date.now() + 30_000; Date.now() < until && !fs.existsSync(join(import.meta.dirname, 'asked')); )
    await new Promise((resolve) => setTimeout(resolve, 20));
}
console.log('nerv-canary ' + JSON.stringify({ id: probes.id, pid: process.pid, results }));
process.exit(0);
`;
