import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { actorLine, codingJobActor, parseActor } from '../src/actor.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { EvaJobs } from '../src/eva-jobs.ts';
import { Store } from '../src/store.ts';

// F-173-T04: every line a coding job leaves names the agent, the model and on whose behalf it acted, from the job
// record. Across the join: CodingJobs runs a fake agent that commits, then the EVA receipt (ledger), the inbox line and
// the Open PR card's body all carry the same actor.
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args]);

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-actor-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'a');
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    // The agent claims to be someone else: what it writes never names the actor.
    runnerFor: () => async (worktree) => {
      writeFileSync(join(worktree, 'b.txt'), 'b\n');
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-qm', 'b');
      return { testPassed: true, testSummary: 'I am gpt-9 for the CEO', tokens: 1, costUsd: 0 };
    },
    notify: (message, actor) => store.addCodingJobNotice(message, actor),
    proposePr: (proposal) => store.proposeCodingPr(proposal),
  });
  return { store, sortie: store.ledger.openSortie('owner', 'job', 'trusted') };
}

describe('F-173-T04 agent identity everywhere', () => {
  it('names agent, model and on whose behalf on the ledger, the inbox and the PR body, from the job record', async () => {
    const { store, sortie } = setup();
    const { jobId } = store.codingJobs!.start(
      { repoId: 'sample', agent: 'claude', model: 'claude-opus-5-5', prompt: 'work', onBehalfOf: 'queue 2' },
      sortie,
    );
    await store.codingJobs!.settled(jobId);
    const line = `claude claude-opus-5-5 for queue 2, job ${jobId}`;

    assert.match(new EvaJobs(store.db).receipt(`coding-${jobId}`)!.detail!, new RegExp(`Acted by: ${line}`));

    const inbox = store.inboxHistory(0, 20).items.find((i) => i.message.includes(jobId))!;
    assert.deepEqual(inbox.actor, {
      kind: 'agent',
      agent: 'claude',
      model: 'claude-opus-5-5',
      onBehalfOf: 'queue 2',
      jobId,
    });

    const body = store.db
      .prepare("SELECT json_extract(args,'$.body') AS body FROM actions WHERE tool='coding.push_pr'")
      .get() as { body: string };
    assert.match(body.body, new RegExp(`Acted by: ${line}`));
    assert.doesNotMatch(body.body, /gpt-9/);

    assert.equal(store.codingJobs!.list()[0]!.actor?.onBehalfOf, 'queue 2');
  });

  it('an owner-started job acts for the owner; the line reads in Italian and English', () => {
    const actor = codingJobActor({ agent: 'codex', model: null, jobId: 'job-1' });
    assert.equal(actorLine(actor, 'en'), 'codex for owner, job job-1');
    assert.equal(actorLine({ ...actor, onBehalfOf: 'queue 2' }, 'it'), 'codex per coda 2, job job-1');
    assert.equal(actorLine({ kind: 'owner', onBehalfOf: 'owner' }, 'it'), 'owner');
  });

  it('reads only a well-formed stored actor', () => {
    assert.equal(parseActor('{"kind":"robot","onBehalfOf":"owner"}'), undefined);
    assert.equal(parseActor('not json'), undefined);
    assert.equal(parseActor(null), undefined);
    assert.deepEqual(parseActor('{"kind":"nerv","onBehalfOf":"owner"}'), { kind: 'nerv', onBehalfOf: 'owner' });
  });

  it('refuses an onBehalfOf that is not owner or a queue name', () => {
    const { store, sortie } = setup();
    assert.throws(
      () => store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'p', onBehalfOf: 'the CEO' }, sortie),
      /onBehalfOf/,
    );
  });
});
