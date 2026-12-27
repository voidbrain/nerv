// @ts-check
// B-369-T06: the `nerv queue …` commands that build a fixture's batches, run by the real src/cli.ts in one process
// instead of a start of Node for each (about 0.8 s of processor time each, five or more a test). The process loads
// src/cli.ts anew for each command, with that command's arguments, so each goes through the entry file as if it were
// started for it; only the modules below it stay loaded. test/queue-commands.test.mjs starts the CLI once per command
// and compares.
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CLI = new URL('../../src/cli.ts', import.meta.url).href;

/**
 * Runs the commands in order on the NERV home; throws with what the CLI said at the first that fails.
 * @param {{ home: string, commands: string[][], clock?: string }} run `clock`: pinClock's script, for the CLI's dates
 */
export function queueCommands({ home, commands, clock }) {
  const r = spawnSync(
    process.execPath,
    [
      ...(clock ? ['--import', 'data:text/javascript,' + encodeURIComponent(clock)] : []),
      fileURLToPath(import.meta.url),
      JSON.stringify(commands),
    ],
    { env: { ...process.env, HOME: home, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
  );
  if (r.status !== 0) throw Error(`the queue commands failed: ${r.stderr || r.error?.message || r.signal}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [node = '', , list = '[]'] = process.argv;
  for (const [i, command] of /** @type {string[][]} */ (JSON.parse(list)).entries()) {
    process.argv = [node, fileURLToPath(CLI), 'queue', ...command];
    await import(`${CLI}?command=${i}`);
    if (process.exitCode) {
      console.error(`at: queue ${command.join(' ')}`);
      break;
    }
  }
}
