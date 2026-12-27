import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import type { RunProgram } from '../../src/apps-state.ts';

/** launchctl's three words that the terminal host needs, for one job, with a real process behind it (F-174-T72). */
export function fakeLaunchd() {
  let job: { child: ChildProcess; path: string } | undefined;
  const asked: string[] = [];
  const running = () => job && job.child.exitCode === null && job.child.signalCode === null;
  const run: RunProgram = async (_program, args) => {
    const [verb, , path] = args as [string, string, string | undefined];
    if (verb !== 'print') asked.push(verb);
    if (verb === 'bootstrap') {
      if (job || !path || !existsSync(path)) return { status: 5, out: '' };
      const block = /<array>([\s\S]*)<\/array>/.exec(readFileSync(path, 'utf8'))![1]!;
      const [program, ...rest] = [...block.matchAll(/<string>(.*)<\/string>/g)].map((m) => m[1]!);
      // Of its own group, as launchd starts it: nothing that ends the service ends it.
      job = { path, child: spawn(program!, rest, { stdio: 'ignore', detached: true }) };
      return { status: 0, out: '' };
    }
    if (!job) return { status: 113, out: '' };
    if (verb === 'print')
      return { status: 0, out: `\tpath = ${job.path}\n${running() ? `\tpid = ${job.child.pid}\n` : ''}` };
    const { child } = job;
    if (running()) {
      const end = once(child, 'exit');
      child.kill('SIGTERM');
      await end;
    }
    job = undefined;
    return { status: 0, out: '' };
  };
  return { run, asked, pid: () => (running() ? job!.child.pid : undefined), stop: () => job?.child.kill('SIGKILL') };
}
