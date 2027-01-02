#!/usr/bin/env node
// F-173-T68: the look after a whole test run. `node tools/nothing-left.mjs <project> [folder…]` names what the run left: each
// folder it made that is still there, and each process (a server, a browser) whose folder is the project, one of these
// folders or inside them. A process elsewhere is another run's: it is not named, for what is named gets stopped. It exits 1
// when there is any, 0 with "Nothing left.". A test run that makes its folders in one that goes away (a temp-folder
// preload, as this repository's tools/temp-folder.mjs) lists that one. Needs lsof.
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leftProcesses, lsof, parseLsof } from './left-processes.mjs';

/** One line for each folder and process the run left; empty when nothing is left. */
export function whatIsLeft({ tree, folders = [], processes = [], exists = existsSync, self = process.pid }) {
  const left = new Set([tree, ...folders].flatMap((f) => leftProcesses(f, processes, self)));
  return [
    ...folders.filter((f) => exists(f)).map((f) => `folder ${f}`),
    ...[...left].map((p) => `process ${p.pid} ${p.command} (${p.cwd})`),
  ];
}

const isMain = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};
// a folder that is gone has no real path, and a process may still name it
const whole = (f) => (existsSync(f) ? realpathSync(f) : resolve(f));
if (isMain()) {
  const [project, ...folders] = process.argv.slice(2);
  const tree = realpathSync(resolve(project ?? process.cwd()));
  const left = whatIsLeft({ tree, folders: folders.map(whole), processes: parseLsof(lsof()) });
  for (const line of left) console.log(line);
  console.log(
    left.length
      ? `${left.length} thing(s) left by the run: stop each process by PID, remove each folder.`
      : 'Nothing left.',
  );
  process.exitCode = left.length ? 1 : 0;
}
