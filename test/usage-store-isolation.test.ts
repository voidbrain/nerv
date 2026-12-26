import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { Store } from '../src/store.ts';
import { workUsageStore } from '../src/usage-allowance.ts';

// B-583: a test that ran a coding job through a real Store wrote the job into this machine's own work-usage store,
// also when the file was run alone, without the preloads of `npm test`. HOME is a throwaway folder here, so a failure
// of this test writes nothing real either.
const VARS = ['HOME', 'USERPROFILE', 'NERV_WORK_USAGE_STORE'] as const;

describe('B-583 a test never touches the machine’s own work-usage store', () => {
  let root = '';
  let before: (string | undefined)[] = [];
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-usage-isolation-')));
    before = VARS.map((name) => process.env[name]);
    process.env.HOME = process.env.USERPROFILE = join(root, 'user');
    delete process.env.NERV_WORK_USAGE_STORE;
  });
  afterEach(() => {
    VARS.forEach((name, i) => {
      if (before[i] === undefined) delete process.env[name];
      else process.env[name] = before[i];
    });
    rmSync(root, { recursive: true, force: true });
  });

  async function runJob(): Promise<void> {
    const [repo, home] = [join(root, 'sample'), join(root, 'home')];
    mkdirSync(home);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    const as = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t'];
    execFileSync('git', ['-C', repo, ...as, 'commit', '-q', '--allow-empty', '-m', 'a']);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        port: 4317,
        language: 'en',
        timeZone: 'Europe/Rome',
        models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'm' } },
        base: { id: 'NERV-01', name: 'NERV-01' },
        codingRepos: [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
      }),
    );
    const store = new Store(databasePath(home), undefined, { home });
    try {
      store.codingAgentRunner = () => async () => ({ testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 });
      const { jobId } = store.codingJobs!.start(
        { repoId: 'sample', agent: 'claude', prompt: 'work', stepId: 'F-001-T01', byOwner: true },
        store.ledger.openSortie('owner', 'job', 'trusted'),
      );
      assert.equal((await store.codingJobs!.settled(jobId))?.status, 'completed');
    } finally {
      store.close();
    }
  }

  it('a job run by a real Store writes no usage, and reads find no store', async () => {
    await runJob();
    assert.equal(existsSync(join(root, 'user', '.local')), false, 'nothing under the home folder');
    assert.equal(existsSync(workUsageStore()), false, 'nor a store of its own left behind');
  });

  describe('a test file run on its own is still a test run', () => {
    // The runner's own marker is gone here: the file is run by `node`, not by `node --test`.
    const probe = (file: string, flags: string[]): string => {
      const dir = join(root, 'probe');
      mkdirSync(dir, { recursive: true });
      const path = join(dir, file);
      const slicer = new URL('../src/slicer.ts', import.meta.url).href;
      writeFileSync(path, `import { underTestRunner } from '${slicer}';\nconsole.log(underTestRunner());\n`);
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      delete env.NERV_TEST_RUNNER;
      return execFileSync(process.execPath, [...flags, path], { env, encoding: 'utf8' }).trim();
    };

    it('node test/x.test.ts, without --test', () => {
      assert.equal(probe('x.test.ts', []), 'true');
    });

    it('a run with --test-isolation=none', () => {
      assert.equal(probe('probe.ts', ['--test-isolation=none']), 'true');
    });

    it('an ordinary script is not a test run', () => {
      assert.equal(probe('probe.ts', []), 'false');
    });
  });

  it('a test that names a store still gets its job written there', { skip: process.platform === 'win32' }, async () => {
    const own = join(root, 'usage');
    process.env.NERV_WORK_USAGE_STORE = own;
    await runJob();
    assert.equal(workUsageStore(), own);
    assert.equal(readdirSync(join(own, 'jobs')).filter((f) => !f.endsWith('.finished.json')).length, 1);
  });
});
