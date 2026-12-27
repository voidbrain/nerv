// @ts-check
// F-174-T72: a stand-in for launchctl with one job, NERV's terminal host, behind which a real process runs. Its folder
// (the first argument) holds the job's state; `launchctl-broken` there makes it fail as launchd that does not answer, and
// `host-broken` starts a host that ends at once. It never reaches the real launchd.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir = '', verb = '', target = '', plist = ''] = process.argv.slice(2);
const state = join(dir, 'job.json');
if (verb === 'stand-in') {
  console.log('stand-in');
  process.exit(0);
}
if (existsSync(join(dir, 'launchctl-broken'))) process.exit(1);
if (!target.endsWith('/com.voidbrain.nerv-terminals') && !plist.endsWith('/terminals/agent.plist')) process.exit(113);
/** @type {{ pid: number, path: string } | undefined} */
const job = existsSync(state) ? JSON.parse(readFileSync(state, 'utf8')) : undefined;
const runs = () => {
  try {
    return Boolean(job && process.kill(job.pid, 0));
  } catch {
    return false;
  }
};
if (verb === 'bootstrap') {
  if (job || !existsSync(plist)) process.exit(5);
  const list = /<array>([\s\S]*)<\/array>/.exec(readFileSync(plist, 'utf8'))?.[1] ?? '';
  const [program = '', ...args] = [...list.matchAll(/<string>(.*)<\/string>/g)].map((m) => m[1] ?? '');
  if (existsSync(join(dir, 'host-broken'))) args[0] = join(dir, 'missing.ts');
  const child = spawn(program, args, { detached: true, stdio: 'ignore', env: { PATH: '/usr/bin:/bin', HOME: dir } });
  child.unref();
  writeFileSync(state, JSON.stringify({ pid: child.pid, path: plist }));
  process.exit(0);
}
if (!job) process.exit(113);
if (verb === 'print') {
  console.log(`{\n\tpath = ${job.path}\n${runs() ? `\tpid = ${job.pid}\n` : ''}}`);
  process.exit(0);
}
if (verb !== 'bootout') process.exit(64);
if (runs()) process.kill(job.pid, 'SIGTERM');
for (let i = 0; i < 60 && runs(); i++) await new Promise((done) => setTimeout(done, 100));
rmSync(state);
