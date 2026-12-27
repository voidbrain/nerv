import type { ChildProcess } from 'node:child_process';

/**
 * B-586-T02: ends a child, if it ever started. Node 24 and older signal the caller's own process group when `kill()` is
 * called on a child that could not start, before its `error` event.
 */
export function killChild(child: ChildProcess, signal?: NodeJS.Signals): void {
  if (child.pid !== undefined) child.kill(signal);
}
