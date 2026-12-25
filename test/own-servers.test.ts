// B-585: "this server is mine". Only the owner's command in a real terminal sets the mark; it is bound to the server's
// address, changes only whether text from that server asks a card, and lives where an older NERV does not look.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readConfig, saveTools } from '../src/config.ts';
import { builtinTools, execute } from '../src/executors.ts';
import { markOwnServer, OWN_SERVERS_FILE, ownServers, unmarkOwnServer } from '../src/own-servers.ts';
import { Store } from '../src/store.ts';

const URL_A = 'https://garden.example.ts.net/mcp';
const withHome = (run: (home: string) => void | Promise<void>) => async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-own-servers-'));
  try {
    saveTools(home, { mcp: [{ id: 'garden', url: URL_A }], grants: [] });
    await run(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};
const terminal = (typed: string) => ({ interactive: true, ask: async () => typed });

test(
  'B-585: the mark holds for one address: another address, or the server added again elsewhere, asks again',
  withHome(async (home) => {
    assert.deepEqual([...ownServers(home)], []);
    await markOwnServer(home, 'garden', terminal('garden'));
    assert.deepEqual([...ownServers(home)], ['garden']);
    saveTools(home, { mcp: [{ id: 'garden', url: 'https://other.example.ts.net/mcp' }], grants: [] });
    assert.deepEqual([...ownServers(home)], []);
    saveTools(home, { mcp: [{ id: 'garden', command: 'garden', args: [] }], grants: [] });
    assert.deepEqual([...ownServers(home)], []);
    saveTools(home, { mcp: [{ id: 'garden', url: URL_A }], grants: [] });
    unmarkOwnServer(home, 'garden');
    assert.deepEqual([...ownServers(home)], []);
  }),
);

test(
  'B-585: an older NERV starts with the marks present: config.json does not change by one byte',
  withHome(async (home) => {
    const before = readFileSync(join(home, 'config.json'));
    await markOwnServer(home, 'garden', terminal('garden'));
    assert.deepEqual(readFileSync(join(home, 'config.json')), before);
    assert.doesNotThrow(() => readConfig(home));
    if (process.platform !== 'win32') assert.equal(statSync(join(home, OWN_SERVERS_FILE)).mode & 0o777, 0o600);
  }),
);

test(
  'B-585: only the owner in a real terminal sets the mark: no wrong name, no pipe, no tool',
  withHome(async (home) => {
    await assert.rejects(markOwnServer(home, 'garden', terminal('gardens')), /nothing was changed/i);
    await assert.rejects(markOwnServer(home, 'garden', { interactive: false, ask: async () => 'garden' }), /terminal/i);
    await assert.rejects(markOwnServer(home, 'unknown', terminal('unknown')), /unknown/);
    const piped = spawnSync(process.execPath, ['src/cli.ts', 'tools', 'mine', 'garden'], {
      env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' },
      encoding: 'utf8',
      input: 'garden\n',
    });
    assert.notEqual(piped.status, 0);
    assert.match(piped.stderr, /terminal/i);
    assert.ok(!builtinTools.some((t) => /mine|own.?server/i.test(t.name)));
    const store = new Store(':memory:', undefined, { home });
    try {
      assert.throws(() => execute(store, 'tools.mine', { server: 'garden' }), /No executor/);
    } finally {
      store.close();
    }
    assert.ok(!existsSync(join(home, OWN_SERVERS_FILE)));
  }),
);
