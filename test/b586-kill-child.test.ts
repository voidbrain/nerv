// B-586-T02: on Node 24 `kill()` on a child that never started, before its `error` event, signals the process group of
// whoever calls it: NERV would end itself. Each case runs in a process group of its own, never in the test's.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, it } from 'node:test';

const at = (file: string) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);

describe('B-586-T02: ending a child that never started', { skip: process.platform === 'win32' }, () => {
  for (const [what, script] of [
    [
      'killChild',
      `const { spawn } = await import('node:child_process');
const { killChild } = await import(${at('kill-child.ts')});
const child = spawn('/nowhere/program');
child.on('error', () => {});
killChild(child);`,
    ],
    [
      'an MCP client closed at once',
      `const { McpClient } = await import(${at('mcp.ts')});
const client = new McpClient({ name: 'x', command: '/nowhere/server', args: [] }, 1000);
client.close();`,
    ],
  ] as const)
    it(`${what} signals nobody else`, async () => {
      const run = spawn(process.execPath, ['--input-type=module', '-e', `${script}\nsetTimeout(() => {}, 300);`], {
        detached: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let said = '';
      run.stderr.on('data', (d: Buffer) => (said += d.toString()));
      assert.deepEqual(await once(run, 'close'), [0, null], said);
    });
});
