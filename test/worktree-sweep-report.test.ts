// B-559-T02: what a worktree sweep said about leftovers was thrown away when it ended well, so nobody saw what a night
// removed or could not remove. Across the join: the real `sweepRepo` on an invented repository, whose tool is a stand-in
// that prints what the test gives it, the service log and the owner's notice. The real temporary folder is never read.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, type TestContext } from 'node:test';
import { SweepFailed, sweepRepo } from '../src/disk-guard.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';

const TOP = [
  '/invented/relay  [main]  0 KB  primary checkout: kept',
  '1 worktree(s), 0 KB of installs and build output.',
];
const PHOTOS = 'app-photos-* (made by src/photos.ts): 512 removed, 0 KB; 3 stay: 2 too new, 1 in use';
const REFUSED =
  "app-photos-* (made by src/photos.ts): 1 removed, 0 KB; 2 refused: /private/var/folders/zz/someone/T/app-photos-aB3dE6 (EACCES: permission denied, rmdir '/private/var/folders/zz/someone/T/app-photos-aB3dE6')";
const nights = (n: number) =>
  `app-photos-* (made by src/photos.ts): not reached, ${n} night${n === 1 ? '' : 's'} in a row; 9 left for the next night`;
const print = (...lines: string[]) => `console.log(${JSON.stringify([...TOP, ...lines].join('\n'))});\n`;

/** A repository at `root` whose sweep is `body`. */
function repoAt(root: string, body: string): void {
  mkdirSync(join(root, 'tools'), { recursive: true });
  writeFileSync(join(root, 'tools', 'worktree-sweep.mjs'), body);
}

function world(t: TestContext, language: 'en' | 'it' = 'en') {
  const root = mkdtempSync(join(tmpdir(), 'nerv-sweep-report-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log: string[] = [];
  const errors: string[] = [];
  t.mock.method(console, 'log', (...a: unknown[]) => void log.push(a.join(' ')));
  t.mock.method(console, 'error', (...a: unknown[]) => void errors.push(a.join(' ')));
  const db = new DatabaseSync(':memory:');
  new QueueStore(db);
  const notes: { message: string; level: string | undefined }[] = [];
  const state = { quiet: false, refuse: false, freeGB: 50, day: 8 };
  let clock = new Date('2030-01-08T10:00:00Z');
  let running: Promise<unknown>[] = [];
  const start = () =>
    new QueueSupervisor({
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
      notify: (message, level) => {
        if (state.refuse) throw new Error('the inbox is closed (invented)');
        notes.push({ message, level });
      },
      timeZone: () => 'UTC',
      quiet: () => state.quiet,
      freeGB: () => state.freeGB,
      sweep: (repo) => {
        const run = sweepRepo(join(root, repo));
        running.push(run.catch(() => undefined));
        return run;
      },
      now: () => clock,
    });
  let supervisor = start();
  const pass = async () => {
    await supervisor.tick();
    await Promise.all(running);
    running = [];
    await new Promise((r) => setImmediate(r));
  };
  return {
    root,
    log,
    errors,
    notes,
    state,
    pass,
    tool: (repo: string, body: string) => repoAt(join(root, repo), body),
    restart: () => (supervisor = start()),
    /** The next night's sweep, and the pass after it. */
    night: async () => {
      const at = (hour: string) => new Date(`2030-01-${String(state.day).padStart(2, '0')}T${hour}:05:00Z`);
      clock = at('10');
      await pass(); // a service that has just started only notes the day
      state.day++;
      clock = at('03');
      await pass();
      await pass();
    },
  };
}

describe('B-559-T02 the report of the worktree sweep', () => {
  it('a good night is one line in the log, with what went and what stays and why, and no notice', async (t) => {
    const w = world(t);
    w.tool('alpha', print('app-photos-*: 500 removed', 'app-photos-*: 12 removed', PHOTOS));
    w.tool('beta', print());
    await w.night();
    assert.deepEqual(w.log, [`Worktree sweep done. alpha: ${PHOTOS} | beta`]);
    assert.deepEqual([w.errors, w.notes], [[], []]);
  });

  it('a repository without the tool is not named', async (t) => {
    const w = world(t);
    w.tool('beta', print());
    await w.night();
    assert.deepEqual(w.log, ['Worktree sweep done. beta']);
  });

  it('a line it does not know goes to the log as it is and is no error', async (t) => {
    const w = world(t);
    const lines = [
      'code_sign_clone.* (invented): 0 removed, 0 KB; 2 kept: Chrome is running from the same file',
      'Leftovers: only on a Mac; none looked at.',
      nights(1),
      nights(2),
    ];
    w.tool('alpha', print(...lines));
    await w.night();
    assert.deepEqual(w.log, [`Worktree sweep done. alpha: ${lines.join(' | ')}`]);
    assert.deepEqual([w.errors, w.notes], [[], []]);
  });

  it('refused removals: in the log without the folder they are in, and one notice while it lasts', async (t) => {
    const w = world(t);
    w.tool('alpha', print(REFUSED));
    w.tool('beta', print());
    await w.night();
    assert.deepEqual(w.errors, [
      "Worktree sweep of alpha: app-photos-* (made by src/photos.ts): 1 removed, 0 KB; 2 refused: app-photos-aB3dE6 (EACCES: permission denied, rmdir 'app-photos-aB3dE6')",
    ]);
    assert.deepEqual(w.log, ['Worktree sweep done. beta']);
    assert.equal(w.notes.length, 1);
    assert.equal(w.notes[0]!.level, 'info');
    assert.match(w.notes[0]!.message, /alpha.*app-photos-\*.*2/);
    assert.doesNotMatch(w.notes[0]!.message, /someone|private/);
    await w.night();
    assert.equal(w.notes.length, 1, 'said once');
    w.restart();
    await w.night();
    assert.equal(w.notes.length, 1, 'a restart repeats nothing');
    w.tool('alpha', print(PHOTOS));
    await w.night();
    w.tool('alpha', print(REFUSED));
    await w.night();
    assert.equal(w.notes.length, 2, 'a new time is said again');
  });

  it('an entry not reached: said from the third night in a row', async (t) => {
    const w = world(t, 'it');
    for (const n of [1, 2]) {
      w.tool('alpha', print(nights(n)));
      await w.night();
    }
    assert.equal(w.notes.length, 0);
    for (const n of [3, 4]) {
      w.tool('alpha', print(nights(n)));
      await w.night();
    }
    assert.equal(w.notes.length, 1);
    assert.match(w.notes[0]!.message, /alpha.*app-photos-\*.*3 notti/);
  });

  it('an entry not looked at is said, with why', async (t) => {
    const w = world(t);
    w.tool('alpha', print('app-photos-* (made by src/photos.ts): not looked at: /private/var/someone/T is a link'));
    await w.night();
    assert.equal(w.notes.length, 1);
    assert.match(w.notes[0]!.message, /alpha.*app-photos-\*.*T is a link/);
    assert.doesNotMatch(w.notes[0]!.message, /someone/);
  });

  it('a sweep that fails keeps what it had printed, says why, and is said to the owner once', async (t) => {
    const w = world(t);
    w.tool(
      'alpha',
      `${print('app-photos-*: 500 removed', 'app-photos-*: 12 removed')}console.error('worktree-sweep: invented');\nprocess.exitCode = 2;`,
    );
    await w.night();
    assert.deepEqual(w.errors, [
      'Worktree sweep of alpha failed: exit code 2: worktree-sweep: invented',
      'Worktree sweep of alpha: app-photos-*: 512 removed',
    ]);
    assert.equal(w.notes.length, 1);
    assert.match(w.notes[0]!.message, /alpha failed \(exit code 2: worktree-sweep: invented\)/);
    await w.night();
    assert.equal(w.notes.length, 1);
  });

  it('a sweep stopped at its time keeps what it had printed', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-sweep-stop-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    repoAt(root, `${print('app-photos-*: 500 removed')}setInterval(() => {}, 1000);`);
    await assert.rejects(sweepRepo(root, 3000), (e: unknown) => {
      assert.ok(e instanceof SweepFailed);
      assert.match(e.message, /^stopped after /);
      assert.deepEqual(e.lines, ['app-photos-*: 500 removed']);
      return true;
    });
  });

  it('in quiet hours it waits for the morning, and one the inbox refused is said again', async (t) => {
    const w = world(t);
    w.tool('alpha', print(REFUSED));
    w.state.quiet = true;
    await w.night();
    assert.deepEqual(w.notes, []);
    w.state.quiet = false;
    w.state.refuse = true;
    await w.pass();
    w.state.refuse = false;
    await w.pass();
    await w.pass();
    assert.equal(w.notes.length, 1);
  });

  it('what a night found is said in the morning though NERV restarted meanwhile', async (t) => {
    const w = world(t);
    w.tool('alpha', print(REFUSED));
    w.tool('beta', `process.exitCode = 3;`);
    w.state.quiet = true;
    await w.night();
    w.restart();
    w.state.quiet = false;
    await w.pass();
    await w.pass();
    assert.equal(w.notes.length, 1);
    assert.match(w.notes[0]!.message, /app-photos-\*/);
    assert.match(w.notes[0]!.message, /beta failed \(exit code 3\)/);
  });

  it('a failure the low-disk notice already names is not said apart', async (t) => {
    const w = world(t);
    w.tool('alpha', `console.error('invented');\nprocess.exitCode = 1;`);
    w.state.freeGB = 12;
    await w.pass();
    await w.pass();
    await w.pass();
    const about = w.notes.filter((n) => /alpha/.test(n.message));
    assert.equal(about.length, 1, JSON.stringify(w.notes));
    assert.match(about[0]!.message, /still/);
  });

  /** A repository whose origin/main, as last fetched, has the tool `on`; its folder runs `body`. */
  function fetched(w: ReturnType<typeof world>, repo: string, body: string, on = body) {
    const cwd = join(w.root, repo);
    w.tool(repo, on);
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'invented');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    w.tool(repo, body);
    return git;
  }
  const OTHER = 'its tools/worktree-sweep.mjs is not the one on origin/main';

  it('a copy of the tool that is not the one on origin/main is said in the log, and is no notice alone', async (t) => {
    const w = world(t);
    const git = fetched(w, 'alpha', print(PHOTOS), print(PHOTOS, 'newer'));
    fetched(w, 'beta', print());
    const state = () => [
      git('status', '--porcelain'),
      git('count-objects'),
      readdirSync(join(w.root, 'alpha', '.git')),
    ];
    const before = state();
    await w.night();
    assert.deepEqual(w.log, [`Worktree sweep done. alpha: ${OTHER} | ${PHOTOS} | beta`]);
    assert.deepEqual([w.errors, w.notes], [[], []]);
    assert.deepEqual(state(), before, 'nothing is fetched or written');
  });

  for (const [language, words] of [
    ['en', /alpha failed \(exit code 1\), with a copy of its tool that is not the one on origin\/main/],
    ['it', /alpha non è riuscita \(exit code 1\), con una copia dello strumento diversa da quella su origin\/main/],
  ] as const)
    it(`a sweep that failed with another copy says so to the owner (${language})`, async (t) => {
      const w = world(t, language);
      fetched(w, 'alpha', 'process.exitCode = 1;', print());
      await w.night();
      assert.deepEqual(w.errors, ['Worktree sweep of alpha failed: exit code 1', `Worktree sweep of alpha: ${OTHER}`]);
      assert.equal(w.notes.length, 1);
      assert.match(w.notes[0]!.message, words);
      await w.night();
      assert.equal(w.notes.length, 1);
    });

  /** What the tool prints when it cannot read `shut`: `n` worktrees stay for it. */
  const unread = (shut: string, n: number) =>
    `console.log(${JSON.stringify(
      [
        TOP[0],
        ...Array.from(
          { length: n },
          (_, i) =>
            `/invented/relay.worktrees/f-${i}  [f-${i}]  2 KB (node_modules)  whether ${shut} links to it cannot be read (EACCES: permission denied, scandir '${shut}'): kept`,
        ),
        '/invented/relay.worktrees/g  [detached]  0 KB  uncommitted changes: kept',
        `${n + 2} worktree(s), 0 KB of installs and build output.`,
      ].join('\n'),
    )});`;

  it('worktrees that cannot be judged: in the log each night, and a notice from the third in a row', async (t) => {
    const w = world(t);
    const shut = join(w.root, 'alpha.worktrees', 'shut');
    w.tool('alpha', unread(shut, 2));
    await w.night();
    /** Windows writes the path with its own separator. */
    const said = (text: string) => text.replaceAll('\\', '/');
    const why =
      "whether alpha.worktrees/shut links to it cannot be read (EACCES: permission denied, scandir 'alpha.worktrees/shut')";
    assert.deepEqual(w.log.map(said), [`Worktree sweep done. alpha: 2 worktrees kept, not judged: ${why}`]);
    await w.night();
    assert.equal(w.notes.length, 0);
    // One night that judges them all starts the count again; a restart does not.
    w.tool('alpha', print());
    await w.night();
    w.tool('alpha', unread(shut, 1));
    await w.night();
    w.restart();
    await w.night();
    assert.equal(w.notes.length, 0);
    await w.night();
    assert.equal(w.notes.length, 1);
    assert.match(
      said(w.notes[0]!.message),
      /alpha: for 3 nights in a row .*could not be judged.*alpha\.worktrees\/shut/,
    );
    await w.night();
    assert.equal(w.notes.length, 1, 'said once');
  });

  it('a folder of somebody else in the reason is not named', async (t) => {
    const w = world(t);
    w.tool('alpha', unread('/private/var/someone/shut', 1));
    await w.night();
    assert.match(w.log[0]!, /1 worktree kept, not judged: /);
    assert.doesNotMatch(w.log[0]!, /someone/);
  });

  it('each form of "cannot be judged" the tool has is known', () => {
    const tool = readFileSync('tools/worktree-sweep.mjs', 'utf8');
    for (const form of [
      'cannot be judged: ',
      'links to it cannot be read (',
      'processes cannot be checked',
      '`the job database ${db} cannot be read`',
    ])
      assert.ok(tool.includes(form), form);
  });
});
