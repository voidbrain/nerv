// B-219-T02: preloaded into every test file's process by `npm run test:coverage`
// (`--import ./test/fixtures/coverage-guard.ts`). Every process a coverage run starts, a test file's children included,
// writes its V8 coverage into the folder NODE_V8_COVERAGE names when it exits, and the runner reads that folder once all
// files have ended. A process killed (SIGKILL) between opening its coverage file and writing it leaves the file empty,
// and the runner then fails the whole run with no test failing ("coverage file is empty"). Tests stop children with
// SIGKILL (a Runtime's after its grace, a hung probe's process group). When the file's process exits, the guard removes
// each empty coverage file whose process is gone: it holds no coverage, as a process killed a moment earlier leaves
// no file. A file whose process still runs may be in the middle of its write and is kept.
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const coverageFile = /^coverage-(\d+)-\d{13}-\d+\.json$/;

function gone(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

process.on('exit', () => {
  const folder = process.env.NODE_V8_COVERAGE;
  if (!folder) return;
  const file = relative(process.cwd(), process.argv[1] ?? 'unknown file').replaceAll('\\', '/');
  for (const name of readdirSync(folder)) {
    const pid = Number(coverageFile.exec(name)?.[1]);
    const path = join(folder, name);
    if (!pid || statSync(path, { throwIfNoEntry: false })?.size !== 0 || !gone(pid)) continue;
    rmSync(path, { force: true });
    process.stderr.write(`B-219: removed ${path}, empty, left by process ${pid} that is gone (seen by ${file}).\n`);
  }
});
