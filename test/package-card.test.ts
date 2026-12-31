import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import type { CodingJobNotice } from '../src/coding-job-notice.ts';
import type { InstallInput } from '../src/package-install.ts';
import { card } from '../src/telegram.ts';
import { Store } from '../src/store.ts';

// F-228-T05: an unknown package a job asks for becomes the owner's card; approve installs and restarts, refuse ends the
// request, no answer installs nothing. Across the join: CodingJobs asks, the Store makes the card and decides it.
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const REQUEST = 'I need a package.\nNERV-PACKAGE-REQUEST {"name":"tiny-date","version":"1.2.3","why":"parse dates"}';

function setup(request = REQUEST, more: { allow?: string[]; brings?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-package-card-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  const commit = execFileSync('git', ['-C', repo, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  const inbox: string[] = [];
  const notices: CodingJobNotice[] = [];
  const installs: InstallInput[] = [];
  let runs = 0;
  let looks = 0;
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async () =>
      ++runs === 1
        ? { testPassed: false, testSummary: request, tokens: 1, costUsd: 0 }
        : { testPassed: true, testSummary: 'ok', tokens: 1, costUsd: 0 },
    installPackage: async (input) => {
      // B-651-T01: the look before the card is a dry run, which installs nothing.
      if (!input.dryRun) installs.push(input);
      else looks++;
      const { brings } = more;
      if (brings) return { ok: false, why: `needs your approval: ${brings}`, owner: [brings] };
      return { ok: true, commit, integrity: 'sha512-invented' };
    },
    packageAllowlist: () => more.allow ?? [],
    hider: (sortieId) => store.ledger.hider(sortieId),
    requestPackageApproval: (c) => store.proposePackageCard(c),
    notify: (line, _actor, notice) => {
      inbox.push(line);
      if (notice) notices.push(notice);
    },
  });
  const sortie = store.ledger.openSortie('owner', 'job', 'trusted');
  const cards = () =>
    store.db
      .prepare(
        "SELECT a.id AS id, x.args AS args, a.decision AS decision FROM actions x JOIN approvals a ON a.action_id=x.id WHERE x.tool='coding.install_package'",
      )
      .all()
      .map((r) => ({
        id: String(r.id),
        args: JSON.parse(String(r.args)) as Record<string, unknown>,
        decision: r.decision,
      }));
  const run = async () => {
    const { jobId } = store.codingJobs!.start({ repoId: 'sample', agent: 'claude', prompt: 'Add dates' }, sortie);
    await store.codingJobs!.settled(jobId);
    return jobId;
  };
  return { store, cards, run, inbox, notices, installs, looks: () => looks };
}

describe('F-228-T05 the owner card for an unknown package', () => {
  it('shows the package, exact version, why, repository and job on a pending card; nothing installs without a tap', async () => {
    const { store, cards, run, inbox, installs } = setup();
    const jobId = await run();
    const all = cards();
    assert.equal(all.length, 1, 'one card');
    assert.equal(all[0]!.decision, null, 'no answer yet');
    assert.deepEqual(
      { ...all[0]!.args, branch: undefined },
      {
        runId: jobId,
        jobId,
        repoId: 'sample',
        branch: undefined,
        name: 'tiny-date',
        version: '1.2.3',
        dev: false,
        why: 'parse dates',
      },
    );
    assert.deepEqual(installs, [], 'no approval, no install');
    assert.equal(store.codingJobs!.list().length, 1, 'no restart');
    assert.match(inbox.join('\n'), /tiny-date@1\.2\.3 .*approval card is waiting/);
    // The card is in the approvals view the owner and Telegram read.
    const pending = store.ledger.pendingApprovals(new Date(), 20).find((a) => a.card.tool === 'coding.install_package');
    assert.ok(pending, 'listed with the pending approvals');
    assert.match(card(pending).text, /npm package tiny-date@1\.2\.3 for sample, job .* Why: parse dates/);
  });

  it('B-651-T01: no card for a package that brings one nobody approved, also when the named one is known', async () => {
    for (const allow of [[], ['tiny-date@1.2.3']]) {
      const { cards, run, inbox } = setup(REQUEST, { allow, brings: 'stranger@1.0.0' });
      await run();
      assert.deepEqual(cards(), [], 'a yes to tiny-date would not cover stranger');
      assert.match(inbox.join('\n'), /the install stopped: .*stranger@1\.0\.0/);
    }
  });

  it('B-651-T01: no look and no card for a job that was restarted for packages as often as it may', async () => {
    const { store, cards, run, inbox, looks } = setup();
    (store.codingJobs as unknown as { packageRestarts: Pick<Map<string, number>, 'get'> }).packageRestarts.get = () =>
      3;
    await run();
    assert.deepEqual([cards(), looks()], [[], 0]);
    assert.match(inbox.join('\n'), /already restarted 3 times for packages/);
  });

  it('B-598-T03: a secret in the why is hidden, whole or cut, and the request is still read', async () => {
    for (const [why, shown] of [
      ['it opens with pwd=Gufo5521', 'it opens with pwd=[redacted]'],
      // The why is kept to 200 characters, which end within this one.
      [`${'x'.repeat(188)} ghp_${'inventedINVENTED0123456789ABCD'}`, `${'x'.repeat(188)} [redacted]`],
    ] as const) {
      const request = `NERV-PACKAGE-REQUEST ${JSON.stringify({ name: 'tiny-date', version: '1.2.3', why })}`;
      const { cards, run, inbox } = setup(request);
      await run();
      assert.equal(cards()[0]?.args.why, shown, inbox.join('\n'));
      assert.doesNotMatch(inbox.join('\n'), /Gufo|ghp_/);
    }
  });

  it('approve installs exactly that package and restarts the job', async () => {
    const { store, cards, run, installs } = setup();
    const jobId = await run();
    const out = store.decide(cards()[0]!.id, 'approve', 'telegram');
    if (out.pending) await out.pending;
    assert.equal(installs.length, 1, 'installed once');
    const install = installs[0]!;
    assert.deepEqual([install.request.name, install.request.version], ['tiny-date', '1.2.3']);
    assert.equal(install.integrity, 'sha512-invented', 'B-651-T01: the checksum that the look found');
    assert.equal(install.gate({ name: 'tiny-date', version: '1.2.3' }).decision, 'pre-approved');
    assert.equal(
      install.gate({ name: 'tiny-date', version: '1.2.4' }).decision,
      'owner',
      'a changed version asks again',
    );
    assert.equal(install.gate({ name: 'other-lib', version: '1.2.3' }).decision, 'owner', 'another package asks again');
    const restarted = store.codingJobs!.list().find((j) => j.jobId !== jobId);
    assert.ok(restarted, 'the job restarted');
    await store.codingJobs!.settled(restarted.jobId);
    assert.equal(cards()[0]!.decision, 'approve');
  });

  it('refuse ends the request: nothing installs, the job does not restart, and the job and the owner are told', async () => {
    const { store, cards, run, inbox, notices, installs } = setup();
    const jobId = await run();
    store.decide(cards()[0]!.id, 'reject', 'telegram');
    const told = notices.at(-1)!;
    assert.deepEqual([told.outcome, told.jobId, told.repoId], ['stopped', jobId, 'sample'], "the job's own line");
    assert.match(told.summary!, /you refused tiny-date@1\.2\.3/);
    assert.deepEqual(installs, []);
    assert.equal(store.codingJobs!.list().length, 1, 'no restart');
    assert.match(inbox.join('\n'), /you refused tiny-date@1\.2\.3\. Nothing was installed and the request ended/);
    assert.equal(cards()[0]!.decision, 'reject');
  });

  it('an unanswered card installs nothing, and an expired one cannot be approved later', async () => {
    const { store, cards, run, installs } = setup();
    await run();
    store.db.prepare("UPDATE approvals SET expires = '2000-01-01T00:00:00.000Z'").run();
    // A tap after the card expired settles it as expired (the ledger's ttl), never as approved.
    const out = store.decide(cards()[0]!.id, 'approve', 'telegram');
    if (out.pending) await out.pending;
    assert.equal(cards()[0]!.decision, 'expired');
    assert.deepEqual(installs, [], 'no answer, no install');
    assert.equal(store.codingJobs!.list().length, 1, 'no restart');
  });

  it('a card answered after the request is gone installs nothing', async () => {
    const { store, cards, run, installs } = setup();
    await run();
    // The service restarted: the waiting request lived in memory only.
    (store.codingJobs as unknown as { waitingPackages: Map<string, unknown> }).waitingPackages.clear();
    const out = store.decide(cards()[0]!.id, 'approve', 'telegram');
    const settled = out.pending ? await out.pending : out;
    assert.match(String('error' in settled ? settled.error : out.error), /Nothing is waiting for tiny-date@1\.2\.3/);
    assert.deepEqual(installs, []);
  });
});
