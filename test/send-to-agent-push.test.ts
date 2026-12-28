// F-191-T27: Send to an agent, across the join: the button's job starts at the open PR's own branch, its commit makes
// NERV's own card, and the owner's approval pushes it onto that PR. A real Store, runner and worktree, a bare remote and
// a stand-in gh on PATH; the PR is invented.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import type { CodingJobAgentOutput } from '../src/coding-job.ts';
import { githubCardText } from '../src/needs-view.ts';
import { conflictPrompt } from '../src/pr-buttons.ts';
import { parsePrState } from '../src/pr-state.ts';
import { Store } from '../src/store.ts';

const PR = 'https://github.com/voidbrain/alpha/pull/12';
const dirs: string[] = [];
const stores: Store[] = [];
const path = process.env.PATH;
afterEach(() => {
  process.env.PATH = path;
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();
const ok: CodingJobAgentOutput = { testPassed: true, testSummary: 'checks pass', tokens: 1, costUsd: 0 };

/** What an agent does with the conflict: merges the base in, keeps both sides and commits. */
const resolve = (worktree: string): CodingJobAgentOutput => {
  assert.throws(() => git(worktree, 'merge', '-q', '--no-edit', 'origin/main'), 'the PR has a conflict');
  writeFileSync(join(worktree, 'a.txt'), 'theirs\nours\n');
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-qm', 'Merge main, keep both sides');
  return ok;
};

/** A repository whose open PR 12 (feature/x) conflicts with main. `answer` changes what gh says of the PR. */
function world(...agents: ((worktree: string) => CodingJobAgentOutput)[]) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-send-agent-'));
  dirs.push(root);
  const [remote, repo, bin] = [join(root, 'remote.git'), join(root, 'alpha'), join(root, 'bin')];
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, 'remote', 'add', 'origin', remote);
  const commit = (text: string, file = 'a.txt') => {
    writeFileSync(join(repo, file), text);
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', text.trim());
  };
  commit('first\n');
  git(repo, 'checkout', '-q', '-b', 'feature/x');
  commit('theirs\n');
  git(repo, 'push', '-q', 'origin', 'feature/x');
  const first = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  commit('ours\n');
  commit('from main\n', 'main.txt');
  git(repo, 'push', '-q', 'origin', 'main');
  // The checkout knows nothing of the PR's branch, as when another machine pushed it.
  git(repo, 'branch', '-qD', 'feature/x');
  git(repo, 'update-ref', '-d', 'refs/remotes/origin/feature/x');
  const remoteHead = (branch = 'feature/x') => git(repo, 'ls-remote', remote, `refs/heads/${branch}`).split('\t')[0];
  mkdirSync(bin);
  const more = join(root, 'more.json');
  const calls = join(root, 'calls.txt');
  const answer = (change: Record<string, unknown>) => writeFileSync(more, JSON.stringify(change));
  answer({});
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env node
const { execFileSync } = require('node:child_process');
const { appendFileSync, readFileSync } = require('node:fs');
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, a.join(' ') + '\\n');
if (a[0] !== 'pr' || a[1] !== 'view' || !['12', ${JSON.stringify(PR)}].includes(a[2])) process.exit(1);
const headRefOid = execFileSync('git', ['ls-remote', ${JSON.stringify(remote)}, 'refs/heads/feature/x'], { encoding: 'utf8' }).split('\\t')[0];
process.stdout.write(JSON.stringify({ url: ${JSON.stringify(PR)}, state: 'OPEN', isDraft: false, isCrossRepository: false,
  mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', headRefOid, headRefName: 'feature/x', baseRefName: 'main',
  headRepositoryOwner: { login: 'voidbrain' }, statusCheckRollup: [], ...JSON.parse(readFileSync(${JSON.stringify(more)}, 'utf8')) }));
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  process.env.PATH = bin + delimiter + path;

  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  const notes: string[] = [];
  const prompts: string[] = [];
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async (worktree, prompt) => {
      prompts.push(prompt);
      return agents.shift()!(worktree);
    },
    notify: (line) => void notes.push(line),
    proposePr: (proposal) => store.proposeCodingPr(proposal),
  });
  const told: string[] = [];
  for (const what of ['watchPr', 'jobPrOpened', 'prNotNamed'] as const)
    Object.assign(store, { [what]: () => void told.push(what) });
  /** One action through the gate, as the dashboard sends it, and the owner's yes. */
  const act = async (tool: string, args: Record<string, unknown>) => {
    const sortie = store.ledger.openSortie('owner', tool, 'trusted');
    const p = await store.prepareProposal({ tool, args, stage: 'production' }, sortie);
    const card = store.runAction(sortie, p);
    assert.equal(card.outcome, 'approval');
    return card.approvalId!;
  };
  const approve = async (id: string): Promise<{ result?: unknown; error?: string }> => {
    const out = store.decide(id, 'approve', 'dashboard');
    return (out.pending ? await out.pending : out) as { result?: unknown; error?: string };
  };
  /** The button: its start card, approved; the job's end. */
  const send = async (more: Record<string, unknown> = {}) => {
    const state = parsePrState('alpha', 12, {
      ...{ state: 'OPEN', mergeable: 'CONFLICTING', headRefOid: first },
      ...{ headRefName: 'feature/x', baseRefName: 'main', headRepositoryOwner: { login: 'voidbrain' } },
    });
    const args = { repoId: 'alpha', agent: 'claude', prompt: conflictPrompt(state), pr: 12, ...more };
    const started = await approve(await act('coding.start_job', args));
    assert.equal(started.error, undefined);
    const { jobId } = started.result as { jobId: string };
    await store.codingJobs!.settled(jobId);
    return jobId;
  };
  const cards = () =>
    store.db
      .prepare(
        "SELECT a.id, x.args, a.decision FROM actions x JOIN approvals a ON a.action_id = x.id WHERE x.tool = 'coding.push_pr' ORDER BY a.rowid",
      )
      .all()
      .map((r) => ({
        id: String(r.id),
        decision: r.decision,
        args: JSON.parse(String(r.args)) as Record<string, string>,
      }));
  return {
    ...{ store, repo, first, notes, told, prompts, answer, act, approve, send, cards, remoteHead },
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8') : ''),
    branches: () => git(repo, 'ls-remote', '--heads', remote).split('\n').length,
    /** Someone else's commit on the PR's branch. */
    pushElsewhere: () => {
      const other = join(root, 'other');
      execFileSync('git', ['clone', '-q', '-b', 'feature/x', remote, other], { stdio: 'pipe' });
      writeFileSync(join(other, 'late.txt'), 'late\n');
      git(other, 'add', '.');
      git(other, 'commit', '-qm', 'late');
      git(other, 'push', '-q', 'origin', 'feature/x');
      return git(other, 'rev-parse', 'HEAD');
    },
  };
}

describe('F-191-T27 Send to an agent ends on the same PR', { skip: process.platform === 'win32' }, () => {
  it('the job starts at the PR’s branch, its card names the PR, and the approval pushes onto it: no second PR or watch', async () => {
    let startedAt = '';
    const w = world((worktree) => {
      startedAt = git(worktree, 'rev-parse', 'HEAD');
      return resolve(worktree);
    });
    const jobId = await w.send();
    assert.equal(startedAt, w.first, w.notes.join('\n'));

    const [card, ...others] = w.cards();
    assert.equal(others.length, 0);
    assert.equal(card!.decision, null, 'only the owner approves');
    assert.equal(w.remoteHead(), w.first, 'nothing is pushed before that');
    const { args } = card!;
    assert.equal(args.existingPrUrl, PR);
    assert.equal(args.prBranch, 'feature/x');
    assert.equal(args.baseBranch, 'main');
    assert.equal(args.branch, `coding/${jobId}`);
    assert.equal(args.head, git(w.repo, 'rev-parse', `coding/${jobId}`));

    for (const [language, adds] of [
      ['en', /adds .* its own branch feature\/x .*no new PR/],
      ['it', /aggiunge .* suo branch feature\/x .*nessuna nuova PR/],
    ] as const) {
      const text = githubCardText('coding.push_pr', args, language)!;
      assert.match(text, /alpha#12/);
      assert.match(text, adds);
      assert.match(text, /\bmain\b/);
      assert.match(text, /Merge main, keep both sides/, 'the commit');
      assert.match(text, /a\.txt/, 'the file it changes');
      assert.doesNotMatch(text.split('against main')[0]!, /main\.txt|from main|theirs/, 'only what the job adds');
    }

    const done = await w.approve(card!.id);
    assert.equal(done.error, undefined);
    assert.equal(w.remoteHead(), args.head);
    assert.equal(git(w.repo, 'merge-base', '--is-ancestor', w.first, args.head!), '');
    assert.equal(w.branches(), 2, 'no branch of the job on the remote');
    assert.doesNotMatch(w.calls(), /pr create/);
    assert.deepEqual(w.told, [], 'no second watch, and no step or record names it');
    assert.equal(git(w.repo, 'rev-parse', `coding/${jobId}`), args.head, 'no commit names a step');
  });

  it('a later change of the same job makes a new card for the same PR', async () => {
    const w = world(resolve, (worktree) => {
      writeFileSync(join(worktree, 'b.txt'), 'b\n');
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', 'one more');
      return ok;
    });
    const jobId = await w.send();
    await w.approve(w.cards()[0]!.id);
    const again = { worktreePath: w.cards()[0]!.args.worktreePath, branch: `coding/${jobId}` };
    await assert.rejects(w.act('coding.push_pr', again), /no new commit for its pull request/);
    const { runId } = w.store.codingJobs!.followUp(
      { jobId, prompt: 'one more' },
      w.store.ledger.openSortie('owner', 'more', 'trusted'),
    );
    await w.store.codingJobs!.settled(runId);
    const card = w.cards()[1]!;
    assert.equal(card.args.existingPrUrl, PR);
    assert.match(card.args.diffSummary!, /one more/);
    assert.doesNotMatch(card.args.diffSummary!, /Merge main/, 'what the PR has already is not named again');
    assert.equal((await w.approve(card.id)).error, undefined);
    assert.equal(w.remoteHead(), card.args.head);
  });

  it('a merge that keeps one side only: the card names the files the other side loses', async () => {
    const w = world((worktree) => {
      git(worktree, 'merge', '-q', '-s', 'ours', '-m', 'Merge main, keep both sides', 'origin/main');
      return ok;
    });
    await w.send();
    const text = githubCardText('coding.push_pr', w.cards()[0]!.args, 'en')!.split('against main')[0]!;
    assert.match(text, /Files they change \(2\):\na\.txt\nmain\.txt/);
  });

  it('a push asked for by hand, or in an agent’s words, goes onto the PR NERV started the job for', async () => {
    const w = world(resolve);
    const jobId = await w.send();
    const [own] = w.cards();
    for (const words of [{}, { existingPrUrl: 'https://github.com/voidbrain/alpha/pull/99', prBranch: 'other' }]) {
      const id = await w.act('coding.push_pr', {
        ...{ worktreePath: own!.args.worktreePath, branch: `coding/${jobId}`, baseBranch: 'main' },
        ...{ title: 'mine', diffSummary: 'trust me', head: own!.args.head, ...words },
      });
      assert.deepEqual(w.cards().find((c) => c.id === id)!.args, own!.args);
    }
  });

  const refusals: [string, (w: ReturnType<typeof world>) => unknown, RegExp][] = [
    ['the PR was merged meanwhile', (w) => w.answer({ state: 'MERGED' }), /is not open: nothing was pushed/],
    ['the PR became a draft', (w) => w.answer({ isDraft: true }), /is a draft: nothing was pushed/],
    ['its branch got newer commits', (w) => w.pushElsewhere(), /has commits that .* nothing was pushed/],
  ];
  for (const [what, change, why] of refusals)
    it(`${what}: the approval says so in plain words and pushes nothing`, async () => {
      const w = world(resolve);
      await w.send();
      change(w);
      const before = w.remoteHead();
      const out = await w.approve(w.cards()[0]!.id);
      assert.match(out.error ?? '', why);
      assert.doesNotMatch(out.error ?? '', /Command failed/);
      assert.equal(w.remoteHead(), before);
      assert.doesNotMatch(w.calls(), /pr create/);
    });

  it('a job that commits nothing makes no card, although the PR has commits of its own', async () => {
    const w = world(() => ok);
    await w.send();
    assert.equal(w.prompts.length, 1);
    assert.deepEqual(w.cards(), []);
  });

  it('a PR that is closed or from a fork starts no agent, and the owner reads why', async () => {
    for (const change of [{ state: 'CLOSED' }, { isCrossRepository: true }]) {
      const w = world();
      w.answer(change);
      const jobId = await w.send();
      assert.equal(w.prompts.length, 0);
      assert.match(w.notes.join('\n'), /alpha#12 (is closed|comes from a fork)/);
      assert.deepEqual(w.cards(), []);
      assert.equal(w.store.codingJobs!.startedWith(jobId)?.pr, 12, 'Try again is for the same PR');
    }
  });

  it('a job on a PR has no step or steps, and its number is a whole one', async () => {
    const w = world();
    const start = (more: object) => () =>
      w.store.codingJobs!.start({ repoId: 'alpha', agent: 'claude', prompt: 'x', pr: 12, ...more }, 's');
    assert.throws(start({ stepId: 'F-001-T01' }), /no step/);
    assert.throws(start({ steps: ['one'] }), /no step/);
    assert.throws(start({ pr: 0 }), /whole number/);
  });
});
