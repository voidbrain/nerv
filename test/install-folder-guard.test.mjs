// @ts-check
// The live install folder (~/.nerv-app) moves only by its own update: the guard before each agent command refuses the
// rest. Nothing is run here: the guard only reads the command.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const live = join(homedir(), '.nerv-app');
// Git Bash on Windows takes the path with forward slashes
const inBash = live.replaceAll('\\', '/');
const env = { ...process.env };
delete env.HARNESS_GUARD_ALLOW;
const guard = (tool_name, tool_input) =>
  spawnSync(process.execPath, [join(root, 'tools/guard.mjs'), 'claude'], {
    cwd: root,
    env,
    input: JSON.stringify({ tool_name, tool_input, cwd: root }),
    encoding: 'utf8',
  }).status;

test('the guard refuses to edit, switch or pull the install folder, and lets the update run', () => {
  assert.deepEqual(JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8')).guard.fixedFolders, ['~/.nerv-app']);
  assert.equal(guard('Edit', { file_path: join(live, 'src/cli.ts') }), 2);
  for (const command of ['git pull', 'git switch main', 'git reset --hard'])
    assert.equal(guard('Bash', { command: `cd "${inBash}" && ${command}` }), 2, command);
  assert.equal(guard('Bash', { command: `cd "${inBash}" && node src/cli.ts update` }), 0);
});
