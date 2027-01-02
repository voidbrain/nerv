// F-276-T01: runs an agent outside NERV's queues and says so to NERV: its start, a beat while it works, its end and how it
// ended. The words before `--` go to `nerv agent start` as they are:
//   node tools/outside-agent.mjs --name NAME --what WORDS [--step REPO:ID] [--pr N] -- COMMAND [ARG…]
// The command's input, output and exit code are its own. It never waits for NERV to begin, and calls that fail cost one
// line on stderr. NERV_COMMAND names the nerv command when it is not on PATH.
import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:os';

const args = process.argv.slice(2);
const cut = args.indexOf('--');
const about = args.slice(0, Math.max(cut, 0));
const [command, ...rest] = cut < 0 ? [] : args.slice(cut + 1);
if (!command) {
  console.error(
    'Usage: node tools/outside-agent.mjs --name NAME --what WORDS [--step REPO:ID] [--pr N] -- COMMAND [ARG…]',
  );
  process.exit(2);
}
const who = ['--name', '--step'].flatMap((f) => (about.includes(f) ? [f, about[about.indexOf(f) + 1] ?? ''] : []));

/** A call that takes longer is ended for good: nerv may not listen to a polite stop. */
const CALL_MS = Number(process.env.NERV_AGENT_CALL_MS) || 20_000;
/** False once NERV refused the start: there is nothing to beat or end. */
let recorded = true;
let told = false;
/** One call to NERV. The first that fails says so; the end is still tried after a beat that failed. */
async function nerv(sub, more) {
  if (!recorded) return;
  const bin = process.env.NERV_COMMAND || 'nerv';
  const call = [...(/\.m?[jt]s$/.test(bin) ? [process.execPath, bin] : [bin]), 'agent', sub, ...more];
  await new Promise((done) => {
    execFile(call[0], call.slice(1), { timeout: CALL_MS, killSignal: 'SIGKILL' }, (error, _out, stderr) => {
      if (error) {
        // A call ended by a signal (its time limit, or Ctrl-C, which reaches it too) is no refusal: NERV may have the start.
        if (sub === 'start' && !error.signal) recorded = false;
        if (told) return done();
        told = true;
        const why = String(stderr).trim().split('\n').at(-1) || error.message.split('\n')[0];
        console.error(`NERV did not record this agent (${sub}): ${why.slice(0, 200)}`);
      }
      done();
    });
  });
}

// One call after the other: a short run's end never overtakes its start.
let calls = nerv('start', about);
const say = (sub, more) => (calls = calls.then(() => nerv(sub, more)));
const beat = setInterval(() => void say('beat', who), Number(process.env.NERV_AGENT_BEAT_MS) || 10 * 60_000);

let stopped = false;
/** In a terminal Ctrl-C goes to every program in front, so the agent has it already. */
const own = (signal) => signal !== 'SIGINT' || !process.stdin.isTTY;
let over = false;
const child = spawn(command, rest, { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, () => {
    stopped = true;
    if (own(signal)) child.kill(signal);
  });
const finish = async (code, signal) => {
  if (over) return;
  over = true;
  clearInterval(beat);
  await say('end', [...who, '--result', stopped || signal ? 'stopped' : code ? 'failed' : 'finished']);
  process.exit(signal ? 128 + constants.signals[signal] : code);
};
child.on('error', (error) => {
  console.error(error.message);
  void finish(127, null);
});
child.on('close', (code, signal) => void finish(code, signal));
