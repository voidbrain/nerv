import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** B-436-T12: one gh call beside the event loop. gh can end well after its limit cut it off: that is no answer either. */
export async function ghCall(args: string[], options: { cwd?: string; env: NodeJS.ProcessEnv; timeout: number }) {
  const run = promisify(execFile)('gh', args, { ...options, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  run.child.stdin?.end();
  const { stdout } = await run;
  if (run.child.killed) throw Object.assign(new Error('gh was cut off at its limit.'), { killed: true });
  return stdout;
}
