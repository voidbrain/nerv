// B-628: a worktree sweep that failed said only "failed", so nobody could tell why. Across the join: the real
// `sweepRepo` on an invented repository whose sweep ends badly, the log line and the queues' disk notice.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, type TestContext } from 'node:test';
import { sweepRepo } from '../src/disk-guard.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';

/** A repository named `relay`, whose sweep is `body`. */
function relay(t: TestContext, body: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv sweep-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'relay');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  writeFileSync(join(repo, 'tools', 'worktree-sweep.mjs'), body);
  return repo;
}
const why = (repo: string): Promise<string> =>
  sweepRepo(repo).then(
    () => '',
    (e: unknown) => (e as Error).message,
  );

describe('B-628 sweepRepo says why a sweep failed', () => {
  it('names the exit code and the error itself, not the last line of its trace', async (t) => {
    const repo = relay(
      t,
      `import { statSync } from 'node:fs';\nstatSync(process.cwd() + '.worktrees/b/node_modules');`,
    );
    const said = await why(repo);
    assert.match(said, /^exit code 1: Error: ENOENT: no such file or directory, stat '/);
    assert.ok(said.replaceAll('\\\\', '/').endsWith(`stat 'relay.worktrees/b/node_modules'`), said);
  });

  it('takes the last line of what a tool writes itself', async (t) => {
    const repo = relay(t, `console.error('one\\nworktree-sweep: unknown option');\nprocess.exitCode = 2;`);
    assert.equal(await why(repo), 'exit code 2: worktree-sweep: unknown option');
  });

  it('names the exit code alone when nothing was written', async (t) => {
    assert.equal(await why(relay(t, `process.exitCode = 3;`)), 'exit code 3');
  });

  it('names the signal', { skip: process.platform === 'win32' }, async (t) => {
    assert.equal(await why(relay(t, `process.kill(process.pid, 'SIGKILL');`)), 'ended by SIGKILL');
  });

  it('names no path outside the project folders, and no secret', { skip: process.platform === 'win32' }, async (t) => {
    const lines = [
      `cannot read '/Users/someone else/private/notes.txt' now`,
      `cannot read /Users/someone else/private/notes.txt now`,
      `cannot read file:///Users/someone/private/notes.txt`,
      `cannot reach https://someone:hunter2hunter2@example.invalid/x token=abcdefghijklmnop123456`,
    ];
    for (const line of lines) {
      const said = await why(relay(t, `console.error(${JSON.stringify(line)});\nprocess.exitCode = 1;`));
      assert.match(said, /^exit code 1: cannot re/);
      assert.ok(!/someone|private|hunter2|abcdefghijklmnop/.test(said), said);
    }
  });

  it('keeps the word before a path', { skip: process.platform === 'win32' }, async (t) => {
    const said = await why(relay(t, `console.error('cannot read:/Users/someone/notes');\nprocess.exitCode = 1;`));
    assert.match(said, /cannot read:another folder or address$/);
  });

  it('names no path however it is written, nor a host', { skip: process.platform === 'win32' }, async (t) => {
    const lines = [
      'cannot read:/Users/someone/private/notes.txt',
      'cannot read file:/Users/someone/private/notes.txt',
      'cannot run git -C/Users/someone/private status',
      'cannot read one\\r/Users/someone/private/notes.txt',
      "cannot read '/Users/someone's/private/notes.txt' here",
      'cannot read ${process.cwd()}/../../someone/private/notes.txt',
      'cannot read ${process.cwd()}.worktrees/../someone/private',
      'cannot read /srv/one\\u2028/Users/someone/private',
      'cannot reach git@someone.example.invalid:private.git',
      'cannot reach host someone.example.invalid',
      'cannot reach 192.0.2.17: getaddrinfo ENOTFOUND someone.example.invalid',
    ];
    for (const line of lines) {
      const said = await why(relay(t, `console.error(\`${line}\`);\nprocess.exitCode = 1;`));
      assert.match(said, /^exit code 1/, line);
      assert.ok(!/someone|private|192\.0/.test(said), said);
    }
  });

  it('still says how it ended when the repository went away meanwhile', async (t) => {
    const repo = relay(
      t,
      `import { rmSync } from 'node:fs';\nconst at = process.cwd();\nprocess.chdir('/');\nrmSync(at, { recursive: true });\nconsole.error('cannot read ' + at + '/x');\nprocess.exitCode = 1;`,
    );
    assert.equal(await why(repo), 'exit code 1: cannot read relay/x');
  });

  it('says that a sweep that wrote too much was stopped', async (t) => {
    const repo = relay(t, `process.stdout.write('x'.repeat(17 * 1024 * 1024));\nsetInterval(() => {}, 1000);`);
    assert.match(await why(repo), /^stopped: it wrote more than 16 MB/);
  });

  it('is short', async (t) => {
    const said = await why(relay(t, `console.error('x'.repeat(5000));\nprocess.exitCode = 1;`));
    assert.ok(said.length <= 240, String(said.length));
  });

  it('says nothing for a sweep that ends well', async (t) => {
    assert.equal(await why(relay(t, `console.error('a warning');`)), '');
  });
});

describe('B-628 the log and the queues say why', () => {
  for (const language of ['en', 'it'] as const)
    it(`${language}: the log line, the queue's wait and the disk notice; a later sweep that ends well takes it back`, async (t) => {
      const errors: string[] = [];
      t.mock.method(console, 'error', (...a: unknown[]) => void errors.push(a.join(' ')));
      t.mock.method(console, 'log', () => {});
      const db = new DatabaseSync(':memory:');
      const q = new QueueStore(db);
      let clock = new Date('2030-01-08T10:00:00Z');
      let broken = true;
      const notes: string[] = [];
      const supervisor = new QueueSupervisor({
        db,
        settings: () => ({ queues: 1 }),
        nodes: async () => [],
        repos: () => ['alpha', 'beta'],
        queueRunner: () => DEFAULT_QUEUE_RUNNER,
        localModel: () => undefined,
        language: () => language,
        note: () => undefined,
        approval: () => null,
        act: async () => ({ approvalId: 'ap-1', outcome: 'approval', reason: 'invented' }),
        startStep: async () => ({ state: 'failed', reason: 'not in this test' }),
        notify: (message) => notes.push(message),
        timeZone: () => 'UTC',
        freeGB: () => 12,
        sweep: async (repo) => {
          if (broken && repo === 'alpha') throw new Error('exit code 1: invented reason');
        },
        now: () => clock,
      });
      q.freeze(1, ['alpha:F-001-T01'], new Date('2030-01-08T09:00:00Z'));
      const pass = async () => {
        await supervisor.tick();
        await new Promise((r) => setImmediate(r));
      };
      await pass();
      await pass();
      assert.deepEqual(errors, ['Worktree sweep of alpha failed: exit code 1: invented reason']);
      const wait = () => supervisor.status()[0]!.wait!;
      assert.match(wait(), /alpha.*exit code 1: invented reason/);
      assert.doesNotMatch(wait(), /beta/);
      assert.match(notes.at(-1)!, /alpha.*exit code 1: invented reason/);
      assert.equal(wait().includes('failed'), language === 'en');
      broken = false;
      clock = new Date('2030-01-09T03:05:00Z');
      await pass();
      await pass();
      assert.doesNotMatch(wait(), /alpha/);
    });
});
