// B-449-T03: whether a queue runner's process runs, read from a process table. Invented data only.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agentAlive } from '../src/agent-process.ts';

const table =
  (...lines: string[]) =>
  () =>
    [...lines, ''].join('\n');

describe('B-449-T03 agentAlive', () => {
  it('a process table line naming the runner means alive', () => {
    assert.equal(agentAlive('codex', table('/sbin/launchd', '/usr/local/bin/codex exec --json')), true);
  });

  it('no line naming the runner, or only the empty last line, means not alive', () => {
    assert.equal(agentAlive('codex', table('/sbin/launchd', '/usr/bin/vim notes.txt')), false);
    assert.equal(agentAlive('codex', table()), false);
  });

  it('a runner whose process name is not known is always alive, so its claim never times out', () => {
    for (const runner of ['antigravity', 'claude-sdk', 'opencode-local', 'my-agent'])
      assert.equal(agentAlive(runner, table()), true, runner);
  });
});
