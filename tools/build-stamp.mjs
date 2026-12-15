// F-117-T03: records the commit a build was made from (dist/web/build-commit), so the lifecycle can tell a build made
// for another checkout from a current one. Outside dist/web/browser, so it is never served. No commit, no stamp.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const target = resolve(process.argv[2] ?? 'dist/web/build-commit');
const head = (() => {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
})();
if (/^[a-f0-9]{40}$/.test(head)) {
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, head + '\n');
} else rmSync(target, { force: true });
