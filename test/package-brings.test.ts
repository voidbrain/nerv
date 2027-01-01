import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, before, describe, it } from 'node:test';
import { CodingJobs } from '../src/coding-job-runner.ts';
import { broughtBy, broughtOnCard, type Brought } from '../src/package-brings.ts';
import { installApprovedPackage, lookBeforeCard, type InstallInput } from '../src/package-install.ts';
import { gatePackage, knownPackages } from '../src/package-request.ts';
import { Store } from '../src/store.ts';
import { card } from '../src/telegram.ts';
import {
  addPackage,
  entry,
  git,
  integrity,
  jobRepo,
  lockOf,
  noMarkers,
  otherRepo,
  own,
  registry,
  skip,
  worktree,
} from './package-install-fixture.ts';

// B-651-T06: the card names every package that comes along or moves with the one a job asks for, the install takes that
// list and nothing else, and a change that belongs to another package is refused as before.
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

/** The project uses tiny-date 1.2.3, which needs tiny-util 1.0.0; `util`: what its lockfile holds of that one. */
const using = (util = entry('tiny-util', '1.0.0'), more: Record<string, string> = {}) => {
  const dependencies = { 'tiny-date': '^1.2.3', ...more };
  const [[at, date]] = Object.entries(entry('tiny-date', '1.2.3')) as [[string, object]];
  const [[path, unit]] = Object.entries(util) as [[string, object]];
  const locked = {
    [at]: { ...date, hasInstallScript: true, dependencies: { 'tiny-util': '1.0.0' } },
    [path]: { ...unit, hasInstallScript: true },
  };
  return jobRepo({ dependencies }, lockOf('sample', locked, { hasInstallScript: true, dependencies }));
};

describe('B-651-T06 the card names what a package brings', { skip }, () => {
  before(() => {
    addPackage('half', '1.0.0', {}, { 'not-there': '1.0.0' });
    addPackage('mover', '1.0.0', { 'tiny-util': '2.0.0' });
  });

  const job = (repo: { root: string; repo: string }, name: string, version: string, used: Record<string, object>) => {
    const other = otherRepo(repo.root, lockOf('other', used));
    const store = new Store(join(repo.root, 'nerv.db'));
    stores.push(store);
    const inbox: string[] = [];
    const mine = own();
    let runs = 0;
    const jobs = new CodingJobs({
      db: store.db,
      allowlist: () => [
        { id: 'sample', localPath: repo.repo, defaultBranch: 'main' },
        { id: 'other', localPath: other, defaultBranch: 'main' },
      ],
      runnerFor: () => async () => ({
        testPassed: true,
        testSummary:
          ++runs === 1
            ? `NERV-PACKAGE-REQUEST ${JSON.stringify({ name, version, dev: false, why: 'new parts' })}`
            : 'ok',
        tokens: 1,
        costUsd: 0,
      }),
      notify: (m) => inbox.push(m),
      packageAllowlist: () => [],
      requestPackageApproval: (c) => store.proposePackageCard(c),
      installPackage: (o) => installApprovedPackage({ ...o, ...mine, registry }),
    });
    store.codingJobs = jobs;
    const run = async () => {
      const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
      const { jobId } = jobs.start({ repoId: 'sample', agent: 'claude', prompt: 'Update' }, sortie);
      await jobs.settled(jobId);
      return jobId;
    };
    const asked = () =>
      store.ledger.pendingApprovals(new Date(), 20).find((a) => a.card.tool === 'coding.install_package');
    const yes = async (jobId: string) => {
      const out = await store.decide(asked()!.id, 'approve', 'telegram').pending;
      const again = jobs.list().find((j) => j.jobId !== jobId);
      assert.ok(again, JSON.stringify(out));
      await jobs.settled(again.jobId);
      return JSON.parse(git(repo.repo, 'show', `coding/${jobId}:package-lock.json`)).packages;
    };
    return { run, asked, yes, inbox, jobs, store };
  };

  it('names the own dependency that a new version moves, and one yes covers both', async () => {
    const r = using();
    const h = job(r, 'tiny-date', '2.0.0', {});
    const jobId = await h.run();
    const asked = h.asked();
    assert.ok(asked, h.inbox.join('\n'));
    assert.deepEqual(asked.card.args.brings, ['tiny-util 1.0.0 → 2.0.0']);
    assert.match(card(asked).text, /It also changes: tiny-util 1\.0\.0 → 2\.0\.0\./);
    assert.equal(git(r.repo, 'rev-list', '--count', `main..coding/${jobId}`), '0', 'nothing before the yes');
    const packages = await h.yes(jobId);
    assert.equal(packages['node_modules/tiny-date'].version, '2.0.0');
    assert.equal(packages['node_modules/tiny-util'].integrity, integrity.get('tiny-util@2.0.0'));
    noMarkers();
  });

  it('names those that come along, the ones already in use elsewhere apart', async () => {
    const h = job(jobRepo(), 'newcomer', '1.0.0', entry('tiny-util', '1.0.0'));
    const jobId = await h.run();
    const asked = h.asked();
    assert.ok(asked, h.inbox.join('\n'));
    assert.deepEqual(asked.card.args.brings, ['stranger@1.0.0']);
    assert.deepEqual(asked.card.args.bringsKnown, ['tiny-util@1.0.0']);
    assert.match(card(asked).text, /It also brings: stranger@1\.0\.0\. Known already: tiny-util@1\.0\.0\./);
    const packages = await h.yes(jobId);
    assert.deepEqual(Object.keys(packages).sort(), [
      '',
      'node_modules/newcomer',
      'node_modules/stranger',
      'node_modules/tiny-util',
    ]);
    noMarkers();
  });

  it('asks for a package that is in use elsewhere when what it brings is not, or moves one in use here', async () => {
    const bringing = job(jobRepo(), 'newcomer', '1.0.0', entry('newcomer', '1.0.0'));
    await bringing.run();
    assert.deepEqual(bringing.asked()?.card.args.brings, ['stranger@1.0.0', 'tiny-util@1.0.0']);

    const all = { ...entry('mover', '1.0.0'), ...entry('tiny-util', '2.0.0') };
    const plain = jobRepo(
      { dependencies: { 'tiny-util': '>=1.0.0' } },
      lockOf(
        'sample',
        {
          'node_modules/tiny-util': {
            ...entry('tiny-util', '1.0.0')['node_modules/tiny-util'],
            hasInstallScript: true,
          },
        },
        { hasInstallScript: true, dependencies: { 'tiny-util': '>=1.0.0' } },
      ),
    );
    const moving = job(plain, 'mover', '1.0.0', all);
    const jobId = await moving.run();
    const list = moving.asked()?.card.args.brings as string[] | undefined;
    const main = git(plain.repo, 'rev-list', '--count', `main..coding/${jobId}`);
    // npm may put the other version beside the one in use, or move it: a move is never done without a card.
    if (list) assert.deepEqual(list, ['tiny-util 1.0.0 → 2.0.0']);
    else assert.equal(main, '1', moving.inbox.join('\n'));
  });

  const direct = (r: { root: string; repo: string }, over: Partial<InstallInput> & Pick<InstallInput, 'request'>) => {
    const w = worktree(r.repo, r.root);
    const at = {
      repoPath: r.repo,
      worktreePath: w.wt,
      branch: w.branch,
      baseBranch: 'main',
      gate: (p: Parameters<InstallInput['gate']>[0]) => gatePackage(p, knownPackages([]), []),
      registry,
      ...own(),
      ...over,
    };
    return { at, untouched: () => git(r.repo, 'rev-list', '--count', `main..${w.branch}`) === '0' };
  };
  const ask = (name: string, version: string) => ({ name, version, dev: false, why: 'new parts' });

  it('refuses a change of the lockfile that belongs to no named package', async () => {
    const stale = { 'node_modules/tiny-util': { ...entry('tiny-util', '1.0.0')['node_modules/tiny-util']! } };
    stale['node_modules/tiny-util'].version = '0.9.0';
    stale['node_modules/tiny-util'].resolved = `${registry}/tiny-util/-/tiny-util-0.9.0.tgz`;
    addPackage('alone', '1.0.0');
    const { at, untouched } = direct(using(stale), { request: ask('alone', '1.0.0'), dryRun: true });
    const out = await installApprovedPackage(at);
    assert.equal(out.ok, false);
    assert.match(JSON.stringify(out), /beyond the named package: node_modules\/tiny-util/);
    assert.ok(untouched());
  });

  it('a version in use never moves without a card, also when the job took it out of its lockfile or changed it there', async () => {
    addPackage('wants', '1.0.0', { 'tiny-util': '2.0.0' });
    const at = 'node_modules/tiny-util';
    const edits: Record<string, (packages: Record<string, unknown>) => void> = {
      deleted: (p) => delete p['node_modules/tiny-util'],
      rewritten: (p) => Object.assign(p, entry('tiny-util', '2.0.0')),
    };
    for (const [how, edit] of Object.entries(edits)) {
      const r = jobRepo(
        { dependencies: { 'tiny-util': '>=1.0.0' } },
        lockOf(
          'sample',
          { [at]: { ...entry('tiny-util', '1.0.0')[at], hasInstallScript: true } },
          { hasInstallScript: true, dependencies: { 'tiny-util': '>=1.0.0' } },
        ),
      );
      const gate: InstallInput['gate'] = () => ({ decision: 'pre-approved', why: 'all in use elsewhere' });
      const w = worktree(r.repo, r.root);
      const lock = JSON.parse(readFileSync(join(w.wt, 'package-lock.json'), 'utf8'));
      edit(lock.packages);
      writeFileSync(join(w.wt, 'package-lock.json'), JSON.stringify(lock, null, 2));
      git(w.wt, 'commit', '-qam', 'the job edits its lockfile');
      git(w.wt, 'branch', '-f', w.branch, 'HEAD');
      const input = {
        repoPath: r.repo,
        worktreePath: w.wt,
        branch: w.branch,
        baseBranch: 'main',
        gate,
        registry,
        ...own(),
      };
      const out = await installApprovedPackage({ ...input, request: ask('wants', '1.0.0') });
      assert.match(JSON.stringify(out), /needs your approval: it changes tiny-util@2\.0\.0/, how);
      assert.equal(git(r.repo, 'rev-list', '--count', `main..${w.branch}`), '1', `${how}: only the job's own commit`);
    }
  });

  const lock = (packages: Record<string, object>) =>
    JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });
  const said = (was: Record<string, object>, now: Record<string, object>) => {
    const out = broughtBy('top', { start: lock(was), branch: lock(was), now: lock(now) }, () => false);
    return 'why' in out ? out : broughtOnCard(out as Brought[]);
  };
  const top = { 'node_modules/top': { version: '1.0.0', dependencies: { colour: '^1.0.0' } } };
  const colour = { version: '1.0.0', integrity: 'sha512-a', resolved: 'x' };

  it('says which package gives way when another takes its place, and the name it is used under', () => {
    const other = { ...colour, name: 'paint', version: '3.0.0', integrity: 'sha512-b' };
    assert.deepEqual(said({ ...top, 'node_modules/colour': colour }, { ...top, 'node_modules/colour': other }), {
      brings: ['colour@1.0.0 → paint@3.0.0 (as colour)'],
    });
    assert.deepEqual(said({}, { ...top, 'node_modules/colour': other }), { brings: ['paint@3.0.0 (as colour)'] });
  });

  it('refuses other content at the same version, and names no package that only serves one more use', () => {
    const at = (e: object) => said({ ...top, 'node_modules/colour': colour }, { ...top, 'node_modules/colour': e });
    assert.match(JSON.stringify(at({ ...colour, integrity: 'sha512-b' })), /colour@1\.0\.0 .*another checksum/);
    assert.deepEqual(at({ ...colour, dev: true }), {});
  });

  it('stops when what comes along is no longer what the card said', async () => {
    const request = ask('newcomer', '1.0.0');
    const gate: InstallInput['gate'] = (p) =>
      p.name === 'newcomer' ? { decision: 'pre-approved', why: '' } : { decision: 'owner', why: '' };
    const looked = await installApprovedPackage(direct(jobRepo(), { request, gate, dryRun: true }).at);
    assert.ok(looked.ok && looked.brings?.length === 2, JSON.stringify(looked));
    const [first, second] = looked.brings;
    const other = [
      [first!],
      [first!, { ...second!, version: '1.0.1' }],
      [first!, { ...second!, integrity: `sha512-${'c'.repeat(86)}==` }],
      [first!, second!, { ...second!, path: 'node_modules/more', name: 'more' }],
    ];
    for (const brings of other) {
      const { at, untouched } = direct(jobRepo(), { request, gate, brings });
      assert.match(JSON.stringify(await installApprovedPackage(at)), /no longer what the card said/);
      assert.ok(untouched());
    }
    const { at } = direct(jobRepo(), { request, gate, brings: looked.brings });
    assert.equal((await installApprovedPackage(at)).ok, true);
    noMarkers();
  });

  it('makes no card when one that comes along has another checksum than elsewhere', async () => {
    const forged = entry('stranger', '1.0.0', `sha512-${'c'.repeat(86)}==`);
    const h = job(jobRepo(), 'newcomer', '1.0.0', forged);
    await h.run();
    assert.equal(h.asked(), undefined);
    assert.match(h.inbox.join('\n'), /integrity differs/);
  });

  it('makes no card when npm leaves out a package that the asked one names', async () => {
    const r = jobRepo();
    const w = worktree(r.repo, r.root);
    const out = await lookBeforeCard((o) => installApprovedPackage({ ...o, registry, cache: own().cache }), {
      repo: { localPath: r.repo, defaultBranch: 'main' },
      res: { worktreePath: w.wt, branch: w.branch },
      pkg: ask('half', '1.0.0'),
      replaces: undefined,
      signal: new AbortController().signal,
      gate: (p) => gatePackage(p, knownPackages([]), []),
      integrity: undefined,
      dataDir: own().dataDir,
    });
    assert.equal(out.ok, false, JSON.stringify(out));
    assert.match(JSON.stringify(out), /leaves out not-there, which half names/);
  });
});
