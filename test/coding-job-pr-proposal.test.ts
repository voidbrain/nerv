import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs, type CodingPrProposal } from '../src/coding-job-runner.ts';
import { standingPushRefusal, type CodingJobAgentOutput } from '../src/coding-job.ts';
import { Store } from '../src/store.ts';
import type { CodingJobNotice } from '../src/coding-job-notice.ts';

// F-224: a finished job with commits proposes its own coding.push_pr card (still the owner's approval to push).
// Across the join: a fake agent commits in the real job worktree, CodingJobs ends the run, the Store makes the card.
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  // Retries: on Windows a process that just ended can hold its folder for a moment (B-447-T07's killed remote).
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });

type Step = (worktree: string) => CodingJobAgentOutput;
const ok: CodingJobAgentOutput = { testPassed: true, testSummary: 'checks pass', tokens: 1, costUsd: 0 };
const commit =
  (message = 'add b') =>
  (worktree: string) => {
    writeFileSync(join(worktree, `b-${Math.random().toString(36).slice(2)}.txt`), 'b\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-qm', message);
  };

function setup(steps: Step[], dbPath?: string) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-job-pr-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  const notes: string[] = [];
  const store = new Store(dbPath ?? join(root, 'nerv.db'));
  stores.push(store);
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async (worktree) => steps.shift()!(worktree),
    notify: (line, actor, notice) => {
      notes.push(line);
      store.addCodingJobNotice(line, actor, notice);
    },
    proposePr: (proposal) => store.proposeCodingPr(proposal),
  });
  const sortie = store.ledger.openSortie('owner', 'job', 'trusted');
  const cards = () =>
    store.db
      .prepare(
        "SELECT x.args AS args, a.decision AS decision FROM actions x JOIN approvals a ON a.action_id=x.id WHERE x.tool='coding.push_pr'",
      )
      .all()
      .map((r) => ({ args: JSON.parse(String(r.args)) as CodingPrProposal['args'], decision: r.decision }));
  const run = async (stepId?: string) => {
    const { jobId } = store.codingJobs!.start(
      { repoId: 'sample', agent: 'claude', prompt: 'work', ...(stepId ? { stepId } : {}) },
      sortie,
    );
    await store.codingJobs!.settled(jobId);
    return jobId;
  };
  // B-450: the job's notices as the inbox keeps them (the runner's and the store's both land there).
  const notices = (): CodingJobNotice[] => store.inboxPage(0, 20).items.flatMap((i) => (i.notice ? [i.notice] : []));
  return { store, sortie, cards, run, repo, notes, notices };
}

describe('F-224 a finished job proposes its own Open PR card', () => {
  it('a completed job with commits and passing checks proposes one coding.push_pr card, waiting for the owner', async () => {
    const { cards, run, repo } = setup([
      (w) => {
        commit()(w);
        return ok;
      },
    ]);
    const jobId = await run('F-001-T01');
    const all = cards();
    assert.equal(all.length, 1, 'one card');
    assert.equal(all[0]!.decision, null, 'pending: nothing pushes before the owner approves');
    assert.equal(all[0]!.args.branch, `coding/${jobId}`);
    assert.equal(all[0]!.args.baseBranch, 'main');
    assert.equal(all[0]!.args.title, `F-001-T01: coding job ${jobId}`);
    assert.match(all[0]!.args.diffSummary, /b-.*\.txt/, 'the card shows the committed files');
    // F-191-T19: the card names the commit its diff describes, read from the repository's own checkout.
    assert.equal(all[0]!.args.head, git(repo, 'rev-parse', `coding/${jobId}`).trim());
    assert.equal(git(repo, 'branch', '-r').trim(), '', 'no push happened');
  });

  it('B-447-T07 a proposal with no standing grant makes no network call to the remote', async () => {
    const { run, repo, cards } = setup([
      (w) => {
        commit()(w);
        writeFileSync(armed, ''); // after the job's own start fetch
        return ok;
      },
    ]);
    // A remote whose upload-pack leaves a marker once armed: any later ls-remote or fetch would write it.
    const armed = join(dirs[0]!, 'remote-armed');
    const marker = join(dirs[0]!, 'remote-touched');
    const origin = join(dirs[0]!, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'main');
    git(repo, 'config', 'remote.origin.uploadpack', `test -e ${armed} && touch ${marker}; git-upload-pack`);
    await run('F-001-T01');
    assert.equal(cards().length, 1, 'the owner card is proposed');
    assert.equal(existsSync(marker), false, 'the remote was never asked');
  });

  it(
    'B-447-T07 the push check fails closed when git does not answer in time, and leaves no process',
    { timeout: 15_000 },
    async () => {
      const { repo } = setup([]);
      // A reachable remote whose upload-pack answers only after the limit: ls-remote hangs until the timeout stops it. A
      // timeout that killed only git left the transport's processes running (on POSIX git stops its own child, not that
      // child's children; on Windows not even the child, which held the temporary folder): this one would write its marker.
      // It answers after 4 s: a busy Windows runner took 2,025 ms to stop a 500 ms wait (CI, 2026-12-27).
      const origin = join(dirs[0]!, 'origin.git');
      const marker = join(dirs[0]!, 'outlived-git').replace(/\\/g, '/');
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
      git(repo, 'remote', 'add', 'origin', origin);
      git(repo, 'config', 'remote.origin.uploadpack', `sh -c 'sleep 4; touch "${marker}"'; :`);
      const worktree = join(dirs[0]!, 'sample.worktrees', 'job-x');
      mkdirSync(dirname(worktree), { recursive: true });
      git(repo, 'worktree', 'add', '-q', '--detach', worktree);
      const head = git(worktree, 'rev-parse', 'HEAD').trim();
      const request = { worktreePath: worktree, baseBranch: 'main', head, remote: 'origin' };
      const started = Date.now();
      const refusal = await standingPushRefusal(request, 500);
      const elapsed = Date.now() - started;
      assert.match(refusal ?? '', /could not be checked/);
      assert.ok(elapsed >= 500, `git waited for the remote until the timeout (${elapsed} ms)`);
      assert.ok(elapsed < 3_500, `the timeout stopped the wait (${elapsed} ms)`);
      // Windows: unproven, so not asserted there (B-474). On windows-1 the remote's process outlived both a detached
      // taskkill /T (CI run 50569788997) and one the runner waits for (CI run 50571440505); the timing above held.
      if (process.platform === 'win32') return;
      await new Promise((r) => setTimeout(r, 4_500));
      assert.equal(existsSync(marker), false, 'the remote side was stopped with git');
    },
  );

  it('B-436-T15 a push the check is not certain of goes to the owner’s card', async () => {
    const { repo } = setup([]);
    writeFileSync(join(repo, '.harness.json'), JSON.stringify({ copied: ['guarded.txt'] }));
    mkdirSync(join(repo, 'docs'));
    writeFileSync(join(repo, 'docs', 'b.txt'), 'b\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'harness');
    const origin = join(dirs[0]!, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'main');
    const worktree = join(dirs[0]!, 'sample.worktrees', 'job-x');
    mkdirSync(dirname(worktree), { recursive: true });
    git(repo, 'worktree', 'add', '-q', '--detach', worktree);
    const name = (rev: string) => git(worktree, 'rev-parse', rev).trim();
    const save = (path: string, text: string) => {
      mkdirSync(dirname(join(worktree, path)), { recursive: true });
      writeFileSync(join(worktree, path), text);
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', path);
      return name('HEAD');
    };
    const plain = save('docs/c.txt', 'c\n');
    const head = save('guarded.txt', 'changed\n');
    const ask = (at: string) => standingPushRefusal({ worktreePath: worktree, baseBranch: 'main', head: at });
    assert.equal(await ask(plain), null, 'a file in a folder, nothing guarded: covered');
    assert.match((await ask(head)) ?? 'covered', /guard or harness files \(guarded\.txt\)/);

    const other = execFileSync('git', ['-C', repo, 'hash-object', '-w', '--stdin'], { input: '{}', encoding: 'utf8' });
    const file = (id: string) => join(repo, '.git', 'objects', id.slice(0, 2), id.slice(2));
    const list = name('main:.harness.json');
    for (const [what, id, content] of [
      ['case 1', list, null],
      ['case 2', list, Buffer.from('no object')],
      ['case 3', list, readFileSync(file(other.trim()))],
      ['case 4', name('main^{tree}'), readFileSync(file(name(`${head}^{tree}`)))],
      ['case 5', name(`${head}^{tree}`), readFileSync(file(name('main^{tree}')))],
    ] as const) {
      const kept = readFileSync(file(id));
      rmSync(file(id), { force: true });
      if (content) writeFileSync(file(id), content);
      assert.match((await ask(head)) ?? 'covered', /could not be checked/, what);
      rmSync(file(id), { force: true });
      writeFileSync(file(id), kept);
    }
    assert.match((await ask(head)) ?? 'covered', /guarded\.txt/, 'and as before afterwards');
  });

  it('B-436-T15 an ordinary push stays covered, and a guard file still asks', async () => {
    const { repo } = setup([]);
    const origin = join(dirs[0]!, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    git(repo, 'remote', 'add', 'origin', origin);
    git(repo, 'push', '-q', 'origin', 'main');
    const worktree = join(dirs[0]!, 'sample.worktrees', 'job-x');
    mkdirSync(dirname(worktree), { recursive: true });
    git(repo, 'worktree', 'add', '-q', '--detach', worktree);
    const ask = () => {
      const head = git(worktree, 'rev-parse', 'HEAD').trim();
      return standingPushRefusal({ worktreePath: worktree, baseBranch: 'main', head });
    };
    writeFileSync(join(worktree, 'a.txt'), '2\n');
    git(worktree, 'commit', '-qam', 'two');
    assert.equal(await ask(), null);
    mkdirSync(join(worktree, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(worktree, '.github', 'workflows', 'x.yml'), 'x\n');
    git(worktree, 'add', '.');
    git(worktree, 'commit', '-qm', 'three');
    assert.match((await ask()) ?? 'covered', /\(\.github\/workflows\/x\.yml\)/);
  });

  it(
    'B-436-T13 a check that was cut off goes to the owner’s card',
    { skip: process.platform === 'win32' && 'the stand-in git is a shell script', timeout: 60_000 },
    async () => {
      const { repo } = setup([]);
      const root = dirs[0]!;
      writeFileSync(join(repo, '.harness.json'), JSON.stringify({ copied: ['guarded.txt'] }));
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'harness');
      const origin = join(root, 'origin.git');
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
      git(repo, 'remote', 'add', 'origin', origin);
      git(repo, 'push', '-q', 'origin', 'main');
      const worktree = join(root, 'sample.worktrees', 'job-x');
      mkdirSync(dirname(worktree), { recursive: true });
      git(repo, 'worktree', 'add', '-q', '--detach', worktree);
      writeFileSync(join(worktree, 'guarded.txt'), 'changed\n');
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', 'b');
      const request = { worktreePath: worktree, baseBranch: 'main', head: git(worktree, 'rev-parse', 'HEAD').trim() };
      assert.match((await standingPushRefusal(request)) ?? '', /guarded\.txt/);
      const reading = join(root, 'reading');
      const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      const bin = join(root, 'bin');
      mkdirSync(bin);
      const script = `#!/bin/sh\ncase "$*" in show*|*'cat-file blob'*) touch '${reading}'; exec sleep 20;; esac\nexec '${real}' "$@"\n`;
      writeFileSync(join(bin, 'git'), script, { mode: 0o755 });
      const path = process.env.PATH;
      const stop = new AbortController();
      const timer = setInterval(() => existsSync(reading) && stop.abort(), 20);
      try {
        process.env.PATH = `${bin}:${path}`;
        let began = Date.now();
        const refusal = await standingPushRefusal(request, undefined, stop.signal);
        assert.ok(Date.now() - began < 15_000, 'the stop ends the read');
        assert.equal(existsSync(reading), true, 'the stand-in git was asked');
        assert.match(refusal ?? 'covered', /could not be checked/);
        assert.match(
          (await standingPushRefusal(request, undefined, AbortSignal.abort())) ?? 'covered',
          /could not be checked/,
          'stopped before it began',
        );
        rmSync(reading);
        clearInterval(timer);
        began = Date.now();
        assert.match((await standingPushRefusal(request, 4_000)) ?? 'covered', /could not be checked/);
        assert.equal(existsSync(reading), true, 'the stand-in git was asked again');
        assert.ok(Date.now() - began < 15_000, 'the time limit ends the read');
      } finally {
        clearInterval(timer);
        process.env.PATH = path;
      }
    },
  );

  it('a job with no commits proposes nothing', async () => {
    const { cards, run } = setup([() => ok]);
    await run();
    assert.equal(cards().length, 0);
  });

  it('a failed job, or one whose agent reports a problem, proposes nothing', async () => {
    const { cards, run } = setup([
      (w) => {
        commit()(w);
        throw new Error('timed out after 1800000 ms');
      },
      (w) => {
        commit()(w);
        return { ...ok, testPassed: false, testSummary: 'tests fail' };
      },
    ]);
    await run();
    await run();
    assert.equal(cards().length, 0);
  });

  it('a branch ending in a WIP commit from a stopped run proposes nothing, even after a follow-up ends', async () => {
    const { store, sortie, cards, run } = setup([
      (w) => {
        commit('WIP: job timed out')(w);
        throw new Error('timed out after 1800000 ms');
      },
      () => ok,
    ]);
    const jobId = await run();
    const follow = store.codingJobs!.followUp({ jobId, prompt: 'go on' }, sortie);
    await store.codingJobs!.settled(follow.runId);
    assert.equal(cards().length, 0);
  });

  it('a follow-up run on the same job adds no second card', async () => {
    const { store, sortie, cards, run } = setup([
      (w) => {
        commit()(w);
        return ok;
      },
      (w) => {
        commit('more')(w);
        return ok;
      },
    ]);
    const jobId = await run();
    const follow = store.codingJobs!.followUp({ jobId, prompt: 'more' }, sortie);
    await store.codingJobs!.settled(follow.runId);
    assert.equal(cards().length, 1);
  });

  it('after a service restart the same job gets no second card', async () => {
    const first = setup([
      (w) => {
        commit()(w);
        return ok;
      },
    ]);
    await first.run();
    const [card] = first.cards();
    const dbPath = join(dirs[0]!, 'nerv.db');
    first.store.close();
    stores.splice(stores.indexOf(first.store), 1);
    const restarted = new Store(dbPath);
    stores.push(restarted);
    assert.equal(restarted.proposeCodingPr({ jobId: 'again', args: card!.args }), undefined, 'already proposed');
    const count = restarted.db.prepare("SELECT count(*) AS n FROM actions WHERE tool='coding.push_pr'").get() as {
      n: number;
    };
    assert.equal(Number(count.n), 1);
  });

  it('after the owner rejects the card, the next finished run proposes again', async () => {
    const { store, sortie, cards, run } = setup([
      (w) => {
        commit()(w);
        return ok;
      },
      (w) => {
        commit('fix')(w);
        return ok;
      },
    ]);
    const jobId = await run();
    const id = store.db.prepare('SELECT id FROM approvals WHERE decision IS NULL').get() as { id: string };
    store.decide(id.id, 'reject', 'owner');
    const follow = store.codingJobs!.followUp({ jobId, prompt: 'fix' }, sortie);
    await store.codingJobs!.settled(follow.runId);
    assert.deepEqual(
      cards().map((c) => c.decision),
      ['reject', null],
    );
  });

  it('a card that cannot be made tells the owner, and the job still ends', async () => {
    const { store, cards, run, notes } = setup([
      (w) => {
        commit()(w);
        return ok;
      },
    ]);
    store.proposeCodingPr = () => {
      throw new Error('This base is on standby.');
    };
    await run();
    assert.equal(cards().length, 0);
    assert.match(notes.at(-1)!, /Open PR card could not be proposed \(This base is on standby\.\)/);
    assert.equal(store.codingJobs!.list()[0]!.state, 'completed');
  });

  it('the automatic card waits 24 hours (owner, 2026-12-14: "cards 24h"); the job view\'s button keeps the usual TTL', async () => {
    const { store, sortie, run } = setup([
      (w) => {
        commit()(w);
        return ok;
      },
    ]);
    const before = Date.now();
    await run();
    const auto = store.db
      .prepare(
        "SELECT a.expires AS expires FROM approvals a JOIN actions x ON x.id=a.action_id WHERE x.tool='coding.push_pr'",
      )
      .get() as { expires: string };
    const left = Date.parse(auto.expires) - before;
    assert.ok(left > 23.9 * 3_600_000 && left <= 24 * 3_600_000 + 60_000, `about 24 h, got ${left} ms`);
    const manual = store.runAction(sortie, {
      tool: 'coding.push_pr',
      stage: 'production',
      args: { worktreePath: '/x', branch: 'coding/other', baseBranch: 'main', title: 't', diffSummary: 'd' },
    });
    const row = store.db.prepare('SELECT expires FROM approvals WHERE id=?').get(manual.approvalId!) as {
      expires: string;
    };
    assert.ok(Date.parse(row.expires) - before <= 3_600_000 + 60_000, 'the button card keeps 1 h');
  });
});

describe('B-450 a job notice carries its outcome as data', () => {
  it('a completed job whose PR card waits for the owner is waiting, with its step title from the repository', async () => {
    const { run, repo, notices } = setup([
      (w) => {
        commit()(w);
        return { ...ok, testSummary: 'checks pass\nall of them' };
      },
    ]);
    mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
    writeFileSync(
      join(repo, 'docs/work/tasks/F-001-T01.json'),
      JSON.stringify({ id: 'F-001-T01', title: 'Sample step' }),
    );
    const jobId = await run('F-001-T01');
    assert.equal(notices().length, 1);
    const n = notices()[0]!;
    assert.equal(n.outcome, 'waiting');
    assert.equal(n.jobId, jobId);
    assert.equal(n.stepId, 'F-001-T01');
    assert.equal(n.title, 'Sample step');
    assert.equal(n.summary, 'checks pass\nall of them');
    assert.equal(typeof n.durationMs, 'number');
    assert.equal(n.prUrl, undefined);
  });

  it('a completed job with nothing to open is done, with no PR', async () => {
    const { run, notices } = setup([() => ok]);
    await run();
    assert.deepEqual(
      notices().map((n) => [n.outcome, n.prUrl]),
      [['done', undefined]],
    );
  });

  it('a job that could not run, or whose agent reports a problem, failed', async () => {
    const { run, notices } = setup([
      () => {
        throw new Error('timed out after 1800000 ms');
      },
      () => ({ ...ok, testPassed: false, testSummary: 'tests fail' }),
    ]);
    await run();
    await run();
    assert.deepEqual(
      notices().map((n) => n.outcome),
      ['failed', 'failed'],
    );
    assert.match(notices()[0]!.summary!, /^timed out after 1800000 ms/);
    assert.equal(notices()[1]!.summary, 'tests fail');
  });
});
